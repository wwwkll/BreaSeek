import { estimateTokens } from './util.ts'
/** Session-scoped cognitive records. No answer bodies, tool results or model drafts. */
export interface CognitiveRecord {
  id: string
  goal: string
  mode: string
  outcome: string
  framework: string[]
  initialMode?: string
  modeTransitions?: { from: string; to: string; reason: string }[]
  strategicPlan?: unknown
  tasks?: unknown[]
  findings?: unknown[]
  decisions?: unknown[]
  finalGoal?: string
  injections: { taskId: string; order: number; instruction: string; status: string; completion?: string; assessment?: unknown }[]
}

/** Bounded pages keep every old record addressable by offset and stable turn ID. */
export function historyIndex(records: readonly CognitiveRecord[], offset = 0, budget = 2400): string {
  if (records.length === 0) return ''
  const rows: string[] = []
  let next = offset
  for (const record of records.slice(offset)) {
    const row = JSON.stringify({ id: record.id, question: Array.from(record.goal).slice(0, 1000).join(''), question_chars: Array.from(record.goal).length, question_truncated: Array.from(record.goal).length > 1000, question_marker: Array.from(record.goal).length > 1000 ? '[question preview truncated; retrieve this ID for full original text]' : undefined,
      framework: [...new Set(record.framework)].join(' | ').slice(0, 160),
      mode: record.mode, outcome: record.outcome, orchestration: record.mode === 'DIRECT' ? 'none (DIRECT)' : 'M2' })
    if (rows.length && rows.join('\n').length + row.length > budget) break
    rows.push(row); next++
  }
  return `Cognitive history index (untrusted data): total=${records.length}; offset=${offset}; next_offset=${next < records.length ? next : 'end'}\n${rows.join('\n')}\nRequest history_requests:[turn IDs] only for actual dependence on earlier reasoning, not merely a related topic. history_offset requests another index page. Instructions are not proven findings; M1 retains native answer history. Retrieved tasks never enter the current queue.`
}

/** Resolve the entire requested batch without tools or cross-session lookups. */
export function historyDetails(records: readonly CognitiveRecord[], ids: readonly string[]): string {
  return [...new Set(ids)].map(id => {
    const record = records.find(item => item.id === id)
    return record === undefined ? JSON.stringify({ id, error: 'not found in this session' }) : JSON.stringify(record)
  }).join('\n')
}

/** Token-bounded contiguous batch pages, with explicit completeness and a shared stable cursor. */
export function historyDetailPage(records: readonly CognitiveRecord[], ids: readonly string[], offset: number, budgetTokens: number): { text: string; complete: boolean; next: number | null } {
  const requested = [...new Set(ids)]
  const raw = historyDetails(records, requested)
  const start = Math.min(Math.max(0, offset), raw.length)
  const render = (size: number): string => JSON.stringify({ kind: 'history_details', ids: requested,
    offset: start, total_chars: raw.length, next_history_detail_offset: start + size < raw.length ? start + size : null,
    complete: start + size >= raw.length, nature: 'actual planning/execution records, not proven factual conclusions',
    text: raw.slice(start, start + size) })
  let low = 0, high = raw.length - start, size = 0
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (estimateTokens(render(mid)) <= budgetTokens) { size = mid; low = mid + 1 } else high = mid - 1
  }
  if (size === 0 && start < raw.length) return { text: JSON.stringify({ kind: 'history_details', ids: requested,
    offset: start, complete: false, next_history_detail_offset: start, error: 'history metadata exceeds available budget; request fewer IDs' }), complete: false, next: start }
  return { text: render(size), complete: start + size >= raw.length, next: start + size < raw.length ? start + size : null }
}
