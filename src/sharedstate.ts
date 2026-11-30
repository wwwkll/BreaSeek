/**
 * Shared Cognitive State: the compact, incrementally maintained record of what
 * the turn has established, decided and rejected.
 *
 * It is not a third planning layer and it needs no extra model: M2 writes it in
 * the same reply that plans the next task, and the next tactical plan is
 * rendered with it. Its job is to stop a later phase from silently contradicting
 * an accepted earlier decision, and to give M1 the established findings it needs
 * without re-deriving them.
 */
import type { EditorialFindings } from './editorial.ts'

/** One accepted or provisional decision, with its revision history. */
export interface DecisionRecord {
  id: string
  decision: string
  status: 'provisional' | 'accepted' | 'revised' | 'rejected'
  reason: string
  evidence: string[]
  /** The decision this one replaced, when it is a revision. */
  previous: string
  /** Task or phase ids whose future work depends on this decision. */
  affects: string[]
  /** Conditions under which the decision still holds. */
  conditions: string
}

/** One established finding, its source, and the nature of that evidence. */
export interface Finding {
  claim: string
  source: string
  /** public-claim | design-spec | measured | estimate | assumption | unclassified */
  nature: string
}

/** The shared state for one turn. */
export interface SharedCognitiveState {
  facts: string[]
  findings: Finding[]
  assumptions: string[]
  decisions: DecisionRecord[]
  rejected: string[]
  unresolved: string[]
  uncertainties: string[]
  /** Monotonic revision, so a plan can say which state it was built on. */
  revision: number
  /** Monotonic decision numbering, independent of how many decisions are kept. */
  decisionSeq: number
}

/** A fresh state. */
export function emptySharedState(): SharedCognitiveState {
  return {
    facts: [],
    findings: [],
    assumptions: [],
    decisions: [],
    rejected: [],
    unresolved: [],
    uncertainties: [],
    revision: 0,
    decisionSeq: 0,
  }
}

/**
 * Keep the newest `max` entries.
 * @param items - list.
 * @param max - cap.
 * @returns the capped list.
 */
function cap<T>(items: T[], max: number): T[] {
  return items.length <= max ? items : items.slice(items.length - max)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function list(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(item => item !== '')
    : []
}

/**
 * Merge one planner update into the shared state.
 *
 * The planner sends only the delta; arrays are additive with de-duplication,
 * decisions are keyed by id so a revision replaces the previous record instead
 * of appending a contradiction.
 * @param state - the state (mutated).
 * @param raw - the `cognitive_state` field of a planner reply.
 * @returns the list of changed aspects, for the trace.
 */
export function mergeSharedState(state: SharedCognitiveState, raw: unknown): string[] {
  if (raw === null || typeof raw !== 'object') return []
  const record = raw as Record<string, unknown>
  const changed: string[] = []
  const add = (key: 'facts' | 'assumptions' | 'rejected' | 'unresolved' | 'uncertainties', values: unknown, max: number): void => {
    const incoming = list(values)
    if (incoming.length === 0) return
    const before = new Set(state[key])
    let added = false
    for (const value of incoming) if (!before.has(value)) {
      before.add(value)
      state[key] = cap([...state[key], value], max)
      added = true
    }
    if (added) changed.push(key)
  }
  add('facts', record.facts ?? record.established_facts, 24)
  add('assumptions', record.assumptions ?? record.working_assumptions, 12)
  add('rejected', record.rejected ?? record.rejected_alternatives, 12)
  add('unresolved', record.unresolved ?? record.open_questions, 12)
  add('uncertainties', record.uncertainties ?? record.important_uncertainties, 12)

  // A rolling state must be able to close an uncertainty, not only append it.
  // Exact identities prevent a vague planner summary from erasing other gaps.
  const resolved = new Set(list(record.resolved ?? record.resolved_questions))
  for (const key of ['unresolved', 'uncertainties'] as const) {
    const retained = state[key].filter(item => !resolved.has(item))
    if (retained.length !== state[key].length) { state[key] = retained; changed.push(key) }
  }

  const findings = record.findings ?? record.research_findings
  if (Array.isArray(findings)) {
    for (const entry of findings) {
      const claim = typeof entry === 'string' ? entry.trim() : text((entry as Record<string, unknown>)?.claim)
      if (claim === '') continue
      const source = typeof entry === 'string' ? '' : text((entry as Record<string, unknown>)?.source ?? (entry as Record<string, unknown>)?.reference)
      const natureRaw = typeof entry === 'string' ? '' : text((entry as Record<string, unknown>)?.nature ?? (entry as Record<string, unknown>)?.evidence_kind ?? (entry as Record<string, unknown>)?.evidence_type).toLowerCase()
      const nature = ['public-claim', 'design-spec', 'measured', 'estimate', 'assumption'].includes(natureRaw) ? natureRaw : 'unclassified'
      if (state.findings.some(item => item.claim === claim)) continue
      state.findings = cap([...state.findings, { claim, source, nature }], 24)
      changed.push('findings')
    }
  }

  const decisions = record.decisions ?? record.accepted_decisions
  if (Array.isArray(decisions)) {
    for (const entry of decisions) {
      if (entry === null || typeof entry !== 'object') continue
      const item = entry as Record<string, unknown>
      const decision = text(item.decision ?? item.choice ?? item.text)
      if (decision === '') continue
      const explicitId = text(item.id)
      const numbered = /^D(\d+)$/.exec(explicitId)
      if (numbered !== null) state.decisionSeq = Math.max(state.decisionSeq, Number(numbered[1]))
      const id = explicitId || `D${++state.decisionSeq}`
      const statusRaw = text(item.status).toLowerCase()
      const status: DecisionRecord['status'] = statusRaw === 'provisional' || statusRaw === 'revised' || statusRaw === 'rejected' || statusRaw === 'accepted'
        ? statusRaw
        : 'accepted'
      const next: DecisionRecord = {
        id,
        decision,
        status,
        reason: text(item.reason ?? item.why),
        evidence: list(item.evidence),
        previous: text(item.previous ?? item.replaces),
        affects: list(item.affects ?? item.affected_tasks),
        conditions: text(item.conditions ?? item.condition ?? item.holds_when),
      }
      const existing = state.decisions.findIndex(candidate => candidate.id === id)
      if (existing >= 0) state.decisions[existing] = next
      // No size cap: the convergence pressure valve bounds turn length, and
      // rendering already budgets characters per section. Evicting accepted
      // decisions here is what let later phases contradict earlier ones.
      else state.decisions = [...state.decisions, next]
      changed.push('decisions')
    }
  }
  if (changed.length > 0) state.revision += 1
  return [...new Set(changed)]
}

/**
 * Render the shared state for a planner checkpoint or an M1 brief.
 * @param state - the state.
 * @param max - character budget for each list.
 * @returns the rendered block.
 */
export function renderSharedState(state: SharedCognitiveState, max = 2400): string {
  const lines: string[] = []
  const section = (title: string, items: string[]): void => {
    if (items.length === 0) return
    let rendered = ''
    for (const item of items) {
      const next = `${rendered}${rendered === '' ? '' : '\n'}- ${item}`
      if (next.length > max) break
      rendered = next
    }
    lines.push(`${title}:\n${rendered}`)
  }
  section('Established facts', state.facts.filter(fact => !state.findings.some(finding => finding.claim === fact)))
  section('Research findings', state.findings.map(item => `${item.claim}${item.nature === 'unclassified' ? '' : ` [${item.nature}]`}${item.source === '' ? '' : ` — source: ${item.source}`}`))
  section('Working assumptions', state.assumptions)
  section('Accepted decisions', state.decisions
    .filter(item => item.status === 'accepted' || item.status === 'revised')
    .map(item => `[${item.id}] ${item.decision}${item.conditions === '' ? '' : ` — holds while: ${item.conditions}`}${item.reason === '' ? '' : ` (because ${item.reason})`}${item.previous === '' ? '' : ` — replaces ${item.previous}`}`))
  section('Provisional decisions', state.decisions
    .filter(item => item.status === 'provisional')
    .map(item => `[${item.id}] ${item.decision}`))
  section('Rejected alternatives', state.rejected)
  section('Unresolved questions', state.unresolved)
  section('Important uncertainties', state.uncertainties)
  return lines.length === 0 ? '(nothing established yet)' : lines.join('\n\n')
}

/**
 * Record a decision revision triggered by a replan, so the history is explicit.
 * @param state - the state (mutated).
 * @param decision - the new decision text.
 * @param reason - why it changed.
 * @param affects - downstream task ids.
 * @returns the record.
 */
export function reviseDecision(state: SharedCognitiveState, decision: string, reason: string, affects: string[]): DecisionRecord {
  const record: DecisionRecord = {
    id: `D${++state.decisionSeq}`,
    decision,
    status: 'revised',
    reason,
    evidence: [],
    previous: '',
    affects,
    conditions: '',
  }
  state.decisions = [...state.decisions, record]
  state.revision += 1
  return record
}

/**
 * Turn editorial findings into unresolved items, so a later task can repair
 * them instead of appending a correction.
 * @param state - the state (mutated).
 * @param findings - editorial findings.
 */
export function noteEditorial(state: SharedCognitiveState, findings: EditorialFindings): void {
  const items = [
    ...findings.conflicts.map(item => `contradiction: ${item}`),
    ...findings.repetitions.map(item => `repetition: ${item}`),
    ...findings.unintegrated.map(item => `unintegrated correction: ${item}`),
  ]
  if (items.length === 0) return
  const before = new Set(state.unresolved)
  for (const item of items) if (!before.has(item)) state.unresolved = cap([...state.unresolved, item], 12)
  state.revision += 1
}
