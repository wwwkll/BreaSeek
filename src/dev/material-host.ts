/**
 * Host-backed reader for explicit file materials.
 *
 * Uses only the host's public, policy-checked tool path (`tools.resolve` /
 * `tools.schemas` / `tools.execute`) and correlates results by callId, mirroring
 * `recoverResearch`. It never calls a tool definition directly and never reads
 * the file itself. The real `read` schema is inspected at runtime; if it is
 * absent, denied or returns no text, the material is reported unread.
 *
 * Verified against the installed `dsh-tool-fs` read contract: `file_path` plus
 * optional 1-based `offset` / `limit`, structured result meta with
 * `{lines:[{number,text}], totalLines}` and a renderer that caps large files.
 * A capped page is never treated as a complete document: the reader asks for a
 * few following pages and, if the cap remains, returns `truncated: true`.
 */
import { textFromReadResult } from './material-runtime.ts'
import type { ReadMaterialResult } from './material-runtime.ts'

const PATH_ARGS = ['file_path', 'path', 'file', 'target_file']
const MAX_PAGES = 4
const MAX_CHARS = 60000
const PAGE_CAP_MARKER = /\((?:Output capped\. Showing lines \d+-\d+|Showing lines \d+-\d+ of \d+\. Use offset=\d+ to continue\.)\)/u

interface ReadPage {
  text?: string
  truncated?: boolean
}

export async function readWorkspaceFileViaHost(
  tools: any, agent: any, relpath: string, signal?: AbortSignal,
): Promise<ReadMaterialResult> {
  let toolSet: any
  try {
    if (typeof tools?.execute !== 'function' || typeof tools?.schemas !== 'function') {
      return { ok: false, reason: 'host public tool execution or schema API unavailable' }
    }
    signal?.throwIfAborted()
    if (typeof tools.resolve === 'function') {
      const current = agent?.model?.current?.()
      const modelSelection = current !== null && typeof current === 'object' && (current.provider || current.model)
        ? current
        : (agent?.options ?? current)
      toolSet = await tools.resolve({ agent, modelSelection, signal })
    }
    const schemas = tools.schemas(agent, toolSet)
    const schema = (schemas ?? []).find((item: any) => item?.name === 'read')
    if (schema === undefined) return { ok: false, reason: 'read is not admitted in this M1 scope' }
    const properties = schema.parameters?.properties ?? {}
    const argName = PATH_ARGS.find(name => properties[name]?.type === 'string')
    if (argName === undefined) return { ok: false, reason: 'installed read tool has no supported path argument' }
    const required: string[] = schema.parameters?.required ?? []
    if (required.some((key: string) => key !== argName && key !== 'offset' && key !== 'limit')) {
      return { ok: false, reason: 'installed read tool requires unsupported arguments' }
    }
    const supportsOffset = properties.offset?.type === 'number' || properties.offset?.type === 'integer'
    const supportsLimit = properties.limit?.type === 'number' || properties.limit?.type === 'integer'
    // Two host facades exist: a batch executor (resolve/schemas/execute with
    // `calls`) and the core ToolRuntime (`execute({callId,name,arguments,...})`
    // returning one ToolExecutionResult). Pick the batch path only when the
    // facade exposes `resolve`; otherwise call the core API directly.
    const batchCapable = typeof tools.resolve === 'function'
    const abort = signal ?? new AbortController().signal
    const calls = async (offset: number): Promise<{ result: any } | { reason: string }> => {
      const args: Record<string, unknown> = { [argName]: relpath }
      if (supportsOffset || required.includes('offset')) args.offset = offset
      if (required.includes('limit')) args.limit = 2000
      const callId = `cog1-material-${globalThis.crypto.randomUUID()}`
      signal?.throwIfAborted()
      let result: any
      if (batchCapable) {
        const batch = await tools.execute({
          agent, signal, toolSet,
          calls: [{ type: 'tool-call', id: callId, name: 'read', arguments: JSON.stringify(args) }],
        })
        result = batch?.results?.find((entry: any) => entry?.callId === callId)?.result
      } else {
        result = await tools.execute({ callId, name: 'read', arguments: args, agent, signal: abort })
      }
      if (result === undefined) return { reason: 'executor returned no correlated read result' }
      if (result?.isError === true) return { reason: 'read tool rejected the request' }
      return { result }
    }

    const chunks: string[] = []
    let truncated = false
    let offset = 1
    let pageCount = 0
    let complete = false
    while (pageCount < MAX_PAGES) {
      pageCount += 1
      const page = await calls(offset)
      if ('reason' in page) {
        if (chunks.length === 0) return { ok: false, reason: page.reason }
        truncated = true
        break
      }
      const parsed = parseReadPage(page.result)
      if (parsed.text === undefined || parsed.text === '') {
        if (chunks.length === 0) return { ok: false, reason: 'read tool returned no text' }
        truncated = true
        break
      }
      chunks.push(parsed.text)
      if (chunks.reduce((sum, chunk) => sum + chunk.length, 0) > MAX_CHARS) { truncated = true; break }
      if (parsed.truncated === true) {
        // The host page was capped; advance when the page exposes its last line.
        const meta = page.result?.meta
        const lastLine = Array.isArray(meta?.lines) ? Number(meta.lines.at(-1)?.number) : NaN
        const totalLines = Number(meta?.totalLines)
        if (Number.isFinite(lastLine) && Number.isFinite(totalLines) && lastLine < totalLines && supportsOffset) {
          offset = lastLine + 1
          continue
        }
        truncated = true
        break
      }
      complete = true
      break
    }
    if (!complete) truncated = true
    const text = chunks.join('\n')
    if (text.trim() === '') return { ok: false, reason: 'read tool returned no text' }
    return { ok: true, text, ...(truncated ? { truncated: true } : {}) }
  } catch (error) {
    return { ok: false, reason: signal?.aborted === true ? 'read cancelled' : `host read failed: ${String((error as Error)?.message ?? error)}` }
  } finally {
    try { toolSet?.dispose?.() } catch { /* best effort */ }
  }
}

/** Parse one read tool result, preferring structured meta lines over rendered text. */
function parseReadPage(result: any): ReadPage {
  const meta = result?.meta
  if (meta !== null && typeof meta === 'object' && Array.isArray(meta.lines) && Number.isFinite(Number(meta.totalLines))) {
    const lines = meta.lines
      .filter((line: any) => line !== null && typeof line === 'object' && typeof line.text === 'string')
      .map((line: any) => line.text as string)
    if (lines.length === 0) {
      // Empty file: a complete zero-line document.
      return { text: '', truncated: false }
    }
    const last = Number(meta.lines.at(-1)?.number)
    const total = Number(meta.totalLines)
    return { text: lines.join('\n'), truncated: Number.isFinite(last) && Number.isFinite(total) && last < total }
  }
  const text = textFromReadResult(result)
  if (typeof text !== 'string') return {}
  return { text, truncated: PAGE_CAP_MARKER.test(text) }
}
