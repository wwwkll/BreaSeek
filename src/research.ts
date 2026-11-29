/** A bounded fallback through Harness's public, policy-checked M1 tool path. */
export interface ResearchRecovery {
  attempted: boolean
  reason: string
  capabilities: string[]
  /** The exact, locally validated query. Absent when construction refused it. */
  query?: string
  queryChars?: number
  rejected?: string
  call?: { name: string; callId: string; arguments: unknown }
  result?: any
  contexts?: any[]
}

/**
 * Conservative limit for one search query. The installed providers reject
 * over-long requests (an HTTP 400) without naming a limit, so the plugin keeps
 * a short-query contract of its own and never sends a request it cannot bound.
 */
export const SEARCH_QUERY_MAX = 120

const LEADING_INSTRUCTION = /^(?:请|帮我|帮忙|需要|请你|检索|搜索|查找|调研|研究|调查|收集|获取|整理|分析|了解|确认|核实|验证|评估|说明|给出|提供|回答|判断|梳理|盘点|列出|总结)\s*[:：,，、]?\s*/u
const TRAILING_PARTICLE = /[的和与及或在对为是有把将把了着过]+$/u
const STOP_CLAUSE = /^(?:然后|接着|同时|此外|另外|以及|并且|还要|还需|最后|其次|首先|其中|以便|从而|确保|包括但不限于)/u

/**
 * Build one short, tool-safe search query from planner-supplied text.
 *
 * The runtime must never send a whole task description as a query: providers
 * enforce a much smaller request contract and a rejected query is not research.
 * This function extracts a compact subject instead of appending instructions.
 * @param candidates - preferred order (explicit M2 query, task title, research need, objective).
 * @param maxChars - hard character limit.
 * @returns a validated query, or undefined when no safe query can be derived.
 */
export function compactSearchQuery(candidates: readonly string[], maxChars = SEARCH_QUERY_MAX): string | undefined {
  for (const raw of candidates) {
    const query = oneQuery(raw, maxChars)
    if (query !== undefined) return query
  }
  return undefined
}

function oneQuery(raw: string, maxChars: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  let text = raw.normalize('NFKC').replace(/[`*_#>]/g, ' ').replace(/\s+/g, ' ').trim()
  // Strip a bracketed task/phase prefix such as "[T1 → P2]".
  text = text.replace(/^\[[^\]]{0,80}\]\s*/u, '')
  while (LEADING_INSTRUCTION.test(text)) text = text.replace(LEADING_INSTRUCTION, '').trim()
  if (text === '') return undefined
  // Prefer the topic after a colon when the head is only a process verb phrase.
  const colon = text.search(/[:：]/u)
  if (colon > 0 && colon < 40) {
    const tail = text.slice(colon + 1).trim()
    if (tail.length >= 4) text = tail
  }
  // One sentence is enough; a search query is not a brief.
  text = text.split(/[。！？!?；;\n]/u)[0]?.trim() ?? ''
  if (text === '') return undefined
  if (text.length > maxChars) {
    const chunks = text.split(/[，,、]/u).map(chunk => chunk.trim()).filter(chunk => chunk !== '' && !STOP_CLAUSE.test(chunk))
    let built = ''
    for (const chunk of chunks) {
      const next = built === '' ? chunk : `${built} ${chunk}`
      if (next.length > maxChars) break
      built = next
    }
    text = (built || chunks[0] || text).trim()
  }
  if (text.length > maxChars) {
    // Cut on a character boundary, then remove a dangling conjunction.
    text = text.slice(0, maxChars).trim().replace(/[，,、：:；;]$/u, '')
    while (text.length > 0 && TRAILING_PARTICLE.test(text)) text = text.slice(0, -1).trim()
  }
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length < 2 || text.length > maxChars) return undefined
  if (/[\u0000-\u001f]/u.test(text)) return undefined
  return text
}

/** Never call a ToolDefinition.execute body: that would skip host policy. */
export async function recoverResearch(tools: any, agent: any, query: string, signal: AbortSignal, onCall?: (call: NonNullable<ResearchRecovery['call']>) => void): Promise<ResearchRecovery> {
  let toolSet: any
  let capabilities: string[] = []
  let attempted = false
  let call: ResearchRecovery['call']
  let validated = ''
  try {
    if (typeof tools?.execute !== 'function' || typeof tools?.schemas !== 'function') {
      return { attempted: false, reason: 'Harness public tool execution or schema API unavailable', capabilities }
    }
    signal.throwIfAborted()
    if (typeof tools.resolve === 'function') {
      const modelSelection = agent.model?.current?.() ?? agent.options
      toolSet = await abortable(tools.resolve({ agent, modelSelection, signal }), signal)
    }
    const schemas = tools.schemas(agent, toolSet)
    capabilities = schemas.map((schema: any) => String(schema.name))
    // Use only the installed first-party search contract, inspected at runtime.
    // Minimal restrictions, readiness and credentials may exclude it entirely.
    const schema = schemas.find((item: any) => item.name === 'web_search')
    if (schema === undefined) return { attempted: false, reason: 'web_search is not admitted in this M1 scope', capabilities }
    const properties = schema.parameters?.properties ?? {}
    // Validate the query against the tool contract before constructing a call.
    const declaredMax = Math.min(
      Number(properties.query?.maxLength ?? 0) || SEARCH_QUERY_MAX,
      Number(properties.queries?.items?.maxLength ?? 0) || SEARCH_QUERY_MAX,
      SEARCH_QUERY_MAX,
    )
    const candidate = String(query ?? '').trim()
    if (candidate === '') return { attempted: false, reason: 'empty search query rejected locally', rejected: 'empty', capabilities }
    if (candidate.length > declaredMax) {
      return { attempted: false, capabilities, rejected: `query is ${candidate.length} chars, contract allows at most ${declaredMax}`,
        reason: `search query rejected locally before execution (${candidate.length} > ${declaredMax} chars)` }
    }
    if (/[\u0000-\u001f]/u.test(candidate)) {
      return { attempted: false, capabilities, rejected: 'query contains control characters', reason: 'search query rejected locally before execution (control characters)' }
    }
    validated = candidate
    let args: Record<string, unknown>
    if (properties.queries?.type === 'array') {
      const maxItems = Number(properties.queries?.maxItems ?? 0) || 10
      if (maxItems < 1) return { attempted: false, reason: 'installed web_search does not accept one query', rejected: 'array contract', capabilities }
      args = { queries: [validated] }
    } else if (properties.query?.type === 'string') args = { query: validated }
    else return { attempted: false, reason: 'unsupported installed web_search argument schema', capabilities }
    const required = schema.parameters?.required ?? []
    if (required.some((key: string) => !(key in args))) {
      return { attempted: false, reason: 'installed web_search requires unsupported arguments', capabilities }
    }
    call = { name: 'web_search', callId: `breaseek-recovery-${globalThis.crypto.randomUUID()}`, arguments: args }
    onCall?.(call)
    // No fake model-step log: a programmatic call is recorded by BreaSeek and
    // tools/result. The native session must not claim that M1 emitted this call.
    signal.throwIfAborted()
    attempted = true
    const batch = await abortable(tools.execute({
      agent, signal, toolSet,
      calls: [{ type: 'tool-call', id: call.callId, name: call.name, arguments: JSON.stringify(args) }],
    }), signal)
    const result = batch.results?.find((entry: any) => entry.callId === call.callId)?.result
    return { attempted: true, query: validated, queryChars: validated.length,
      reason: result === undefined ? 'executor returned no correlated result' : 'public executor completed',
      capabilities, call, result, contexts: batch.additionalContexts ?? [] }
  } catch (error) {
    return { attempted, query: validated === '' ? undefined : validated, queryChars: validated === '' ? undefined : validated.length,
      call, reason: signal.aborted ? 'cancelled or timed out' : `public tool execution failed: ${String((error as Error)?.message ?? error)}`, capabilities }
  } finally {
    toolSet?.dispose?.()
  }
}

/** Bound callers even when a host/provider ignores cancellation. */
async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let abort: () => void = () => {}
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason ?? new Error('research cancelled'))
    signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([work, stopped]) }
  finally { signal.removeEventListener('abort', abort) }
}
