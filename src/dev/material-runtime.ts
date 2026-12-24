/**
 * Coding mode V1 explicit-file materials (G6 partial).
 *
 * Scope of this first slice:
 * - Only files the user explicitly names in the current real user message via
 *   a backticked path or an `@path` mention, resolved inside the bound
 *   workspace root. Attachments, directories and URLs are not handled yet.
 * - Reads go through an injected, policy-checked reader. In the plugin this is
 *   wired to `ctx.tools.execute` (`read` schema) like the research recovery
 *   path; this module never opens files itself.
 * - A document that fails to read is kept as an incomplete, required document
 *   so M2 sees the gap instead of assuming there is no requirement.
 * - `materialWindow` supplies the bounded snapshot and the single-batch read
 *   protocol; `collectFileMaterials` only builds the source snapshot.
 */
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export interface ReadMaterialResult {
  ok: boolean
  text?: string
  reason?: string
  /** The host tool returned only a prefix (e.g. its line/byte page cap); never mark complete. */
  truncated?: boolean
}

export type ReadMaterialText = (relpath: string, signal?: AbortSignal) => Promise<ReadMaterialResult>

export interface MaterialSourceDoc {
  path: string
  text?: string
  reason?: string
  truncated?: boolean
}

const PATH_LIKE = /[\\/]|\.[A-Za-z0-9]{1,8}$/u

/** Extract explicit file mentions (backticks and @path) that stay inside the workspace. */
export function explicitMaterialPaths(text: string, workspaceRoot: string): string[] {
  if (typeof text !== 'string' || text.trim() === '') return []
  const tokens: string[] = []
  for (const match of text.matchAll(/`([^`\n]{1,240})`/gu)) tokens.push(match[1])
  for (const match of text.matchAll(/(?:^|[\s(（])@([^\s`'"<>()（）]+)/gu)) tokens.push(match[1])
  const root = resolve(workspaceRoot)
  const found: string[] = []
  const seen = new Set<string>()
  for (const raw of tokens) {
    let token = raw.trim().replace(/^["']|["']$/g, '').replace(/[.,;:，。；：]+$/u, '')
    if (token === '' || /^[a-z][a-z0-9+.-]*:\/\//iu.test(token)) continue
    if (!PATH_LIKE.test(token)) continue
    const absolute = isAbsolute(token) ? resolve(token) : resolve(root, token)
    const rel = relative(root, absolute)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
    const normalized = rel.split(sep).join('/')
    if (seen.has(normalized)) continue
    seen.add(normalized)
    found.push(normalized)
  }
  return found
}

/** Split text into bounded blocks by lines, keeping every character. */
export function blocksFromText(text: string, maxBlockChars = 1400): { id: string; label: string; text: string }[] {
  if (typeof text !== 'string' || text === '') return []
  const lines = text.split(/\r?\n/u)
  const blocks: { id: string; label: string; text: string }[] = []
  let start = 0
  let current: string[] = []
  let size = 0
  const flush = (endLine: number): void => {
    if (current.length === 0) return
    blocks.push({ id: `B${blocks.length + 1}`, label: `第 ${start + 1}-${endLine} 行`, text: current.join('\n') })
    current = []
    size = 0
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    // A single enormous line is split by characters so no text is dropped.
    let rest = line
    while (rest.length > maxBlockChars) {
      if (current.length > 0) { flush(index); start = index }
      const chunk = rest.slice(0, maxBlockChars)
      blocks.push({ id: `B${blocks.length + 1}`, label: `第 ${index + 1} 行片段 ${blocks.length + 1}`, text: chunk })
      rest = rest.slice(maxBlockChars)
    }
    if (current.length === 0) start = index
    if (size + rest.length + (current.length > 0 ? 1 : 0) > maxBlockChars && current.length > 0) {
      flush(index)
      start = index
    }
    current.push(rest)
    size += rest.length + (current.length > 1 ? 1 : 0)
  }
  flush(lines.length)
  return blocks
}

/** Build materialWindow-compatible docs from read results. */
export function materialDocsFromReads(
  reads: MaterialSourceDoc[],
  options: { maxDocChars?: number; maxDocs?: number } = {},
): { docs: any[]; gaps: string[] } {
  const maxDocChars = options.maxDocChars ?? 60000
  const maxDocs = options.maxDocs ?? 6
  const docs: any[] = []
  const gaps: string[] = []
  for (const read of reads.slice(0, maxDocs)) {
    if (docs.length >= 6) break
    const id = `D${docs.length + 1}`
    if (typeof read.text === 'string' && read.text.trim() !== '') {
      const tooLong = read.text.length > maxDocChars
      const truncated = read.truncated === true || tooLong
      const text = tooLong ? read.text.slice(0, maxDocChars) : read.text
      const complete = !truncated
      const blocks = blocksFromText(text)
      docs.push({
        id, kind: 'file', version: createHash('sha1').update(text).digest('hex').slice(0, 12),
        complete, required: true, blocks,
        // Prefetch the first blocks as "initial" so a long document still gives
        // M2 a usable opening plus an unread index; the rest stays on demand.
        initial: blocks.slice(0, 3).map(block => block.id),
      })
      if (truncated) {
        gaps.push(read.truncated === true && !tooLong
          ? `${read.path}: 宿主 read 工具只返回前部分页，未读取的尾部保留缺口`
          : `${read.path}: 超过 ${maxDocChars} 字，只读取前部`)
      }
    } else {
      docs.push({
        id, kind: 'file', version: 'unread', complete: false, required: true, blocks: [],
      })
      gaps.push(`${read.path}: ${read.reason ?? '读取失败或未获授权'}`)
    }
  }
  return { docs, gaps }
}

/**
 * Collect explicit workspace file materials for one user message. The reader is
 * injected; failures become required-but-incomplete docs so M2 keeps the gap.
 */
export async function collectFileMaterials(input: {
  text: string
  workspaceRoot: string
  readText: ReadMaterialText
  signal?: AbortSignal
  maxDocs?: number
  maxDocChars?: number
}): Promise<{ docs: any[]; paths: string[]; gaps: string[] }> {
  const paths = explicitMaterialPaths(input.text, input.workspaceRoot).slice(0, input.maxDocs ?? 6)
  const reads: MaterialSourceDoc[] = []
  for (const path of paths) {
    try {
      const result = await input.readText(path, input.signal)
      if (result.ok === true && typeof result.text === 'string' && result.text.trim() !== '') {
        reads.push({ path, text: result.text, ...(result.truncated === true ? { truncated: true } : {}) })
      } else {
        reads.push({ path, reason: result.reason ?? '读取失败或未获授权' })
      }
    } catch (error) {
      reads.push({ path, reason: String((error as Error)?.message ?? error) })
    }
  }
  const built = materialDocsFromReads(reads, { maxDocs: input.maxDocs, maxDocChars: input.maxDocChars })
  return { docs: built.docs, paths, gaps: built.gaps }
}

/**
 * Best-effort extraction of text from a host `read` tool result. The result
 * shape is host-defined; only known text fields are read, never arbitrary JSON
 * stringified into the material snapshot.
 */
export function textFromReadResult(result: any): string | undefined {
  if (typeof result === 'string') return result
  if (result === null || typeof result !== 'object') return undefined
  const candidates = [result.text, result.output, result.content, result.value]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate
    if (Array.isArray(candidate)) {
      const parts: string[] = []
      for (const item of candidate) {
        if (typeof item === 'string') parts.push(item)
        else if (item !== null && typeof item === 'object' && typeof item.text === 'string') parts.push(item.text)
      }
      if (parts.length > 0) return parts.join('\n')
    }
  }
  if (result.data !== null && typeof result.data === 'object') return textFromReadResult(result.data)
  return undefined
}
