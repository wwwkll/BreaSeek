/** Observable evidence, independent of planner and executor self-report. */
export interface ToolEvidence {
  goalVersion?: number
  ref: string
  taskId: string
  name: string
  callId: string
  query: string
  status: string
  resultChars: number
  resultHash: string
  preview: string
  deliveredToM2: boolean
  sources: string[]
  acquisition: 'acquired' | 'empty' | 'failed'
}

export function isResearchTool(name: string): boolean {
  return !/tool.*search|search.*tool|discover|file_search|fs_search|code_search|glob|grep/i.test(name)
    && /search|fetch|web|browser|crawl/i.test(name)
}

export function evidenceAcquired(tools: readonly ToolEvidence[], taskId?: string): boolean {
  return tools.some(tool => (taskId === undefined || tool.taskId === taskId)
    && isResearchTool(tool.name) && /^(ok|success|succeeded|completed)$/.test(tool.status)
    && tool.resultChars > 0 && tool.acquisition === 'acquired')
}

/** Accept both native invocation fields and older test/host envelopes. */
export function toolResult(exec: any, result: any, taskId: string, ordinal: number): ToolEvidence {
  const call = exec?.call ?? exec?.invocation ?? exec ?? {}
  const name = String(call.name ?? call.tool?.name ?? exec?.name ?? exec?.tool?.name ?? exec?.tool ?? 'unknown')
  const callId = String(call.callId ?? call.id ?? exec?.callId ?? exec?.id ?? '')
  let input = call.rawInput ?? call.input ?? call.arguments ?? exec?.rawInput ?? exec?.input
  if (typeof input === 'string') {
    try { input = JSON.parse(input) } catch { /* a plain query is valid */ }
  }
  const query = typeof input === 'string' ? input : input == null ? ''
    : String(input.query ?? input.q ?? (Array.isArray(input.queries) ? input.queries.join(' | ') : undefined) ?? input.url ?? input.path ?? JSON.stringify(input))
  const value = result?.value ?? result?.content ?? result?.output ?? result
  const text = value == null || (Array.isArray(value) && value.length === 0) ? '' : typeof value === 'string' ? value : JSON.stringify(value)
  const failed = result?.ok === false || result?.isError === true || result?.error != null
  const status = failed ? 'error' : String(result?.status ?? 'ok').toLowerCase()
  const structuredSources = result?.value?.sources ?? result?.meta?.sources
  const sourceCandidates: string[] = Array.isArray(structuredSources)
    ? structuredSources.map((source: any) => String(source?.url ?? '')).filter(Boolean)
    : text.match(/https?:\/\/[^\s"<>\])}]+/g) ?? []
  if (/fetch|browser/i.test(name) && /^https?:\/\//i.test(query)) sourceCandidates.push(query)
  const sources = [...new Set(sourceCandidates.filter(source => /^https?:\/\//i.test(source)))]
  const empty = text.trim() === '' || /No results found\.?|^Error:|Fetched [^\n]+\(HTTP [45]\d\d\)/i.test(text)
    || Number(result?.value?.statusCode ?? result?.meta?.statusCode ?? 0) >= 400
    || (Array.isArray(structuredSources) && structuredSources.length === 0) || sources.length === 0
  const acquisition = failed || !/^(ok|success|succeeded|completed)$/.test(status) ? 'failed' : empty ? 'empty' : 'acquired'
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  // Head and tail preserve source/title metadata and recent findings. The full
  // result lives once in the diagnostic trace; this is explicitly an excerpt.
  const preview = text.length <= 1600 ? text : `${text.slice(0, 1000)}\n[excerpt omitted]\n${text.slice(-600)}`
  return { ref: `evidence-${ordinal}`, taskId, name, callId, query: query.slice(0, 600),
    status, resultChars: text.length, resultHash: (hash >>> 0).toString(16), preview, sources, acquisition, deliveredToM2: false }
}
