/**
 * Candidate next-move evaluation (CART proposal §2, Reasoner-inspired).
 *
 * When the next move is genuinely ambiguous the planner may name a few
 * candidates and score them. This module only ranks and reports; it never
 * invents options, and when there is a single candidate it returns it without
 * pretending a comparison happened.
 *
 * The point is traceability: a later checkpoint can say "we chose B over A
 * because of information gain", which is exactly what "M2 kept re-deriving the
 * same reasoning" used to destroy.
 */

/** One candidate next move. */
export interface Candidate {
  action: string
  expectedValue: string
  /** Optional numeric score; higher is better. */
  score: number
}

/** The ranking outcome. */
export interface CandidateRanking {
  candidates: Candidate[]
  /** The chosen candidate, undefined when none was supplied. */
  chosen: Candidate | undefined
  /** Why the ranking produced this choice. */
  rationale: string
}

/**
 * Read candidates from an untrusted planner field.
 * @param raw - the `candidates` field.
 * @returns validated candidates, empty when absent.
 */
export function asCandidates(raw: unknown): Candidate[] {
  if (!Array.isArray(raw)) return []
  const candidates: Candidate[] = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const action = typeof record.action === 'string' ? record.action.trim() : ''
    if (action === '') continue
    const expectedValue = typeof record.expected_value === 'string'
      ? record.expected_value.trim()
      : typeof record.expectedValue === 'string' ? record.expectedValue.trim() : ''
    const score = typeof record.score === 'number' && Number.isFinite(record.score) ? record.score : 0
    candidates.push({ action, expectedValue, score })
  }
  return candidates
}

/**
 * Rank candidates by score, keeping the planner's order on ties.
 * @param candidates - candidates in the order the planner listed them.
 * @returns the ranking, with the chosen candidate and a one-line rationale.
 */
export function rankCandidates(candidates: readonly Candidate[]): CandidateRanking {
  if (candidates.length === 0) {
    return { candidates: [], chosen: undefined, rationale: 'no candidates were offered' }
  }
  if (candidates.length === 1) {
    return {
      candidates: [...candidates],
      chosen: candidates[0],
      rationale: `single candidate: ${candidates[0].action}`,
    }
  }
  let best = candidates[0]
  for (const candidate of candidates) {
    if (candidate.score > best.score) best = candidate
  }
  const second = candidates
    .filter(candidate => candidate !== best)
    .reduce((top, candidate) => (candidate.score > top.score ? candidate : top))
  return {
    candidates: [...candidates],
    chosen: best,
    rationale: `${candidates.length} candidates compared; chose "${best.action}" over "${second.action}" `
      + `(${best.score} vs ${second.score})${best.expectedValue === '' ? '' : ` — ${best.expectedValue}`}`,
  }
}

/**
 * Render the ranking as one line for the trajectory and the checkpoint.
 * @param ranking - the ranking.
 * @returns the rendered line, or '' when nothing was ranked.
 */
export function renderRanking(ranking: CandidateRanking): string {
  if (ranking.chosen === undefined) return ''
  if (ranking.candidates.length === 1) return `Next move: ${ranking.chosen.action} (only option considered)`
  const considered = ranking.candidates
    .map(candidate => `${candidate.action}${candidate.score === 0 ? '' : `(${candidate.score})`}`)
    .join(' | ')
  return `Options considered: ${considered}\nChosen: ${ranking.chosen.action}${ranking.chosen.expectedValue === '' ? '' : ` — ${ranking.chosen.expectedValue}`}`
}
