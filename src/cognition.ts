/** Cognitive ledger: hypotheses, explored directions, evidence requests, and arc gaps. */
import type { StrategyName } from './config.ts'

/** One tracked hypothesis with its current status and evidence note. */
export interface Hypothesis {
  claim: string
  status: 'open' | 'supported' | 'refuted'
  evidence: string
}

/** One candidate direction the planner is considering or has explored. */
export interface Direction {
  name: string
  why: string
}

/**
 * Durable (turn-scoped) cognition shared between M2's planning rounds.
 *
 * M2 sees this ledger in every checkpoint, which is what makes later decisions
 * incremental instead of amnesiac: it keeps its own hypotheses, candidate
 * directions, pending evidence requests, and review items across chapters.
 */
export interface CognitiveState {
  /** Short reasoning notes from recent rounds. */
  thinking: string[]
  hypotheses: Hypothesis[]
  directions: Direction[]
  /** Evidence M2 asked M1 to obtain with tools; cleared once a RESEARCH chapter runs. */
  searches: string[]
  /** Earlier claims M2 wants re-checked; cleared once a VERIFY/CHALLENGE chapter runs. */
  reviews: string[]
  /** Completed-chapter counters used to enforce the cognitive arc. */
  explored: number
  verified: number
  researched: number
  converged: number
}

/** Bound one string list, keeping the newest entries. */
function cap<T>(items: T[], max: number): T[] {
  return items.length <= max ? items : items.slice(items.length - max)
}

/** A fresh, empty ledger. */
export function emptyCognition(): CognitiveState {
  return {
    thinking: [],
    hypotheses: [],
    directions: [],
    searches: [],
    reviews: [],
    explored: 0,
    verified: 0,
    researched: 0,
    converged: 0,
  }
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Merge one planning round's cognitive fields into the ledger.
 * @param state - the turn's ledger (mutated).
 * @param input - untrusted fields from the planner decision.
 */
export function mergeCognition(state: CognitiveState, input: Record<string, unknown>): void {
  const thinking = asText(input.thinking ?? input.thought ?? input.analysis)
  if (thinking !== '') state.thinking = cap([...state.thinking, thinking], 4)

  const hypotheses = input.hypotheses
  if (Array.isArray(hypotheses)) {
    for (const raw of hypotheses) {
      if (raw === null || typeof raw !== 'object') continue
      const record = raw as Record<string, unknown>
      const claim = asText(record.claim ?? record.hypothesis ?? record.text)
      if (claim === '') continue
      const statusRaw = asText(record.status).toLowerCase()
      const status: Hypothesis['status'] = statusRaw === 'supported' || statusRaw === 'refuted' ? statusRaw : 'open'
      const evidence = asText(record.evidence ?? record.because ?? record.note)
      const existing = state.hypotheses.findIndex(item => item.claim === claim)
      const next = { claim, status, evidence }
      if (existing >= 0) state.hypotheses[existing] = next
      else state.hypotheses = cap([...state.hypotheses, next], 10)
    }
  }

  const directions = input.directions ?? input.paths ?? input.options
  if (Array.isArray(directions)) {
    for (const raw of directions) {
      const name = typeof raw === 'string' ? raw.trim() : asText((raw as Record<string, unknown>)?.name)
      if (name === '') continue
      const why = typeof raw === 'string' ? '' : asText((raw as Record<string, unknown>)?.why ?? (raw as Record<string, unknown>)?.rationale)
      if (state.directions.some(item => item.name === name)) continue
      state.directions = cap([...state.directions, { name, why }], 6)
    }
  }

  const searches = input.search ?? input.searches ?? input.evidence
  if (Array.isArray(searches)) {
    for (const raw of searches) {
      const query = typeof raw === 'string' ? raw.trim() : asText((raw as Record<string, unknown>)?.query)
      if (query === '' || state.searches.includes(query)) continue
      state.searches = cap([...state.searches, query], 8)
    }
  }

  const reviews = input.review ?? input.reviews ?? input.recheck
  if (Array.isArray(reviews)) {
    for (const raw of reviews) {
      const item = typeof raw === 'string' ? raw.trim() : asText((raw as Record<string, unknown>)?.claim)
      if (item === '' || state.reviews.includes(item)) continue
      state.reviews = cap([...state.reviews, item], 6)
    }
  }
}

/**
 * Record a completed chapter's cognitive contribution.
 * @param state - the turn's ledger (mutated).
 * @param strategy - the completed chapter's strategy.
 */
export function markChapterDone(state: CognitiveState, strategy: StrategyName): void {
  if (strategy === 'EXPLORE' || strategy === 'DEEPEN') state.explored += 1
  else if (strategy === 'VERIFY' || strategy === 'CHALLENGE') {
    state.verified += 1
    state.reviews = []
  } else if (strategy === 'RESEARCH') {
    state.researched += 1
    state.searches = []
  } else if (strategy === 'CONVERGE' || strategy === 'FINALIZE') state.converged += 1
}

/**
 * What the cognitive arc still owes before a final answer is honest.
 *
 * The spec requires divergence before convergence and a verification pass on
 * important conclusions; the orchestrator refuses to close a turn that never
 * left the "research → answer" straight line.
 * @param state - the turn's ledger.
 * @returns human-readable gaps, empty when the arc is satisfied.
 */
export function arcGaps(state: CognitiveState): string[] {
  const gaps: string[] = []
  if (state.explored === 0) gaps.push('no divergent exploration has happened yet')
  if (state.verified === 0) gaps.push('no validation pass has tested the current conclusion')
  if (state.searches.length > 0 && state.researched === 0) {
    gaps.push(`requested evidence is still missing: ${state.searches.slice(0, 3).join('; ')}`)
  }
  return gaps
}

/**
 * Render the ledger for the planner.
 * @param state - the turn's ledger.
 * @returns a compact markdown block.
 */
export function renderCognition(state: CognitiveState): string {
  const lines: string[] = []
  if (state.thinking.length > 0) {
    lines.push(`Recent thinking:\n${state.thinking.map(item => `- ${item}`).join('\n')}`)
  }
  if (state.hypotheses.length > 0) {
    lines.push(`Hypotheses:\n${state.hypotheses.map(item => `- [${item.status}] ${item.claim}${item.evidence === '' ? '' : ` — ${item.evidence}`}`).join('\n')}`)
  }
  if (state.directions.length > 0) {
    lines.push(`Candidate directions:\n${state.directions.map(item => `- ${item.name}${item.why === '' ? '' : ` — ${item.why}`}`).join('\n')}`)
  }
  if (state.searches.length > 0) lines.push(`Missing evidence requested:\n${state.searches.map(item => `- ${item}`).join('\n')}`)
  if (state.reviews.length > 0) lines.push(`Claims to re-check:\n${state.reviews.map(item => `- ${item}`).join('\n')}`)
  lines.push(`Arc so far: explored=${state.explored} researched=${state.researched} verified=${state.verified} converged=${state.converged}`)
  return lines.join('\n\n')
}
