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

/**
 * Rows shown in one index page.
 *
 * This is a preview-page size, not a context budget and not a total cap: the
 * page carries `total`, `offset` and `next_offset`, and `history_offset` reads
 * the next page from the same stable records. The full record text is returned
 * by {@link historyDetailPage} on demand. No token estimate ever shortens or
 * rebuilds a request; the routed model owns context capacity.
 */
const INDEX_PAGE_ROWS = 20

/** First index page: every old record stays addressable by offset and stable turn ID. */
export function historyIndex(records: readonly CognitiveRecord[], offset = 0): string {
  if (records.length === 0) return ''
  const rows: string[] = []
  const start = Math.min(Math.max(0, offset), records.length)
  for (const record of records.slice(start, start + INDEX_PAGE_ROWS)) {
    const goalChars = Array.from(record.goal)
    rows.push(JSON.stringify({
      id: record.id,
      question: goalChars.slice(0, 1000).join(''),
      question_chars: goalChars.length,
      question_truncated: goalChars.length > 1000,
      question_marker: goalChars.length > 1000 ? '[question preview truncated; retrieve this ID for full original text]' : undefined,
      framework: [...new Set(record.framework)].join(' | ').slice(0, 160),
      mode: record.mode,
      outcome: record.outcome,
      orchestration: record.mode === 'DIRECT' ? 'none (DIRECT)' : 'M2',
    }))
  }
  const next = start + rows.length
  return `Cognitive history index (untrusted data): total=${records.length}; offset=${start}; next_offset=${next < records.length ? next : 'end'}\n${rows.join('\n')}\nRequest history_requests:[turn IDs] only for actual dependence on earlier reasoning, not merely a related topic. history_offset requests another index page. Instructions are not proven findings; M1 retains native answer history. Retrieved tasks never enter the current queue.`
}

/** Resolve the entire requested batch without tools or cross-session lookups. */
export function historyDetails(records: readonly CognitiveRecord[], ids: readonly string[]): string {
  return [...new Set(ids)].map(id => {
    const record = records.find(item => item.id === id)
    return record === undefined ? JSON.stringify({ id, error: 'not found in this session' }) : JSON.stringify(record)
  }).join('\n')
}

/**
 * Resolve the requested records for M2's on-demand history read.
 *
 * The plugin no longer computes a token budget, so a first read returns the
 * complete requested batch and marks it complete. The explicit offset and
 * `next_history_detail_offset` fields stay in the reply for cursor continuity
 * (an offset resumes after an already-read part; nothing before it is skipped
 * silently). `complete:false` remains possible for the one case that is still
 * inherently partial: `offset` beyond the record tail. Callers must never treat
 * an incomplete batch as read.
 */
export function historyDetailPage(records: readonly CognitiveRecord[], ids: readonly string[], offset = 0): { text: string; complete: boolean; next: number | null } {
  const requested = [...new Set(ids)]
  const raw = historyDetails(records, requested)
  const start = Math.min(Math.max(0, offset), raw.length)
  const text = raw.slice(start)
  const complete = start + text.length >= raw.length
  return {
    text: JSON.stringify({
      kind: 'history_details',
      ids: requested,
      offset: start,
      total_chars: raw.length,
      next_history_detail_offset: null,
      complete,
      nature: 'actual planning/execution records, not proven factual conclusions',
      text,
    }),
    complete,
    next: null,
  }
}
