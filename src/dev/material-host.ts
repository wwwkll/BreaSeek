/**
 * Host-backed reader for explicit file materials.
 *
 * Uses only the host's public, policy-checked tool path (`tools.resolve` /
 * `tools.schemas` / `tools.execute`) and correlates results by callId, mirroring
 * `recoverResearch`. It never calls a tool definition directly and never reads
 * the file itself. The real `read` schema is inspected at runtime; if it is
 * absent, denied or returns no text, the material is reported unread.
 */
import { textFromReadResult } from './material-runtime.ts'
import type { ReadMaterialResult } from './material-runtime.ts'

const PATH_ARGS = ['path', 'file_path', 'file', 'target_file']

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
      toolSet = await tools.resolve({ agent, modelSelection: agent?.model?.current?.() ?? agent?.options, signal })
    }
    const schemas = tools.schemas(agent, toolSet)
    const schema = (schemas ?? []).find((item: any) => item?.name === 'read')
    if (schema === undefined) return { ok: false, reason: 'read is not admitted in this M1 scope' }
    const properties = schema.parameters?.properties ?? {}
    const argName = PATH_ARGS.find(name => properties[name]?.type === 'string')
    if (argName === undefined) return { ok: false, reason: 'installed read tool has no supported path argument' }
    const args: Record<string, unknown> = { [argName]: relpath }
    const required = schema.parameters?.required ?? []
    if (required.some((key: string) => !(key in args))) {
      return { ok: false, reason: 'installed read tool requires unsupported arguments' }
    }
    const callId = `cog1-material-${globalThis.crypto.randomUUID()}`
    signal?.throwIfAborted()
    const batch = await tools.execute({
      agent, signal, toolSet,
      calls: [{ type: 'tool-call', id: callId, name: 'read', arguments: JSON.stringify(args) }],
    })
    const result = batch?.results?.find((entry: any) => entry?.callId === callId)?.result
    if (result === undefined) return { ok: false, reason: 'executor returned no correlated read result' }
    if (result?.isError === true) return { ok: false, reason: 'read tool rejected the request' }
    const text = textFromReadResult(result)
    if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'read tool returned no text' }
    return { ok: true, text }
  } catch (error) {
    return { ok: false, reason: signal?.aborted === true ? 'read cancelled' : `host read failed: ${String((error as Error)?.message ?? error)}` }
  } finally {
    try { toolSet?.dispose?.() } catch { /* best effort */ }
  }
}
