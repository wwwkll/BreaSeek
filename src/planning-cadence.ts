/**
 * Planning cadence: pure decisions about whether this wake-up is worth an M2
 * request.
 *
 * The orchestrator used to decide this from elapsed tokens, a consecutive-KEEP
 * counter and a few ad-hoc comparisons. That mixed scheduling policy with turn
 * state and could not be tested without driving a whole turn. This module is
 * the extracted policy: every function reads only the snapshot it is given, so
 * the same answer is reproducible from a trace, a unit test or the runtime.
 *
 * Boundaries this module must never cross:
 * - It never cancels an in-flight request, opens a second planning slot, or
 *   changes `maxPlanRounds`, `gateTimeoutMs` or a thinking mode. It only says
 *   whether a *new* request has value; the scheduler still owns cadence.
 * - It never relaxes an assessment, an evidence requirement or the final check.
 *   "Routine" only means the trigger is a plain lookahead/checkpoint; every
 *   unknown or explicitly important trigger is `mandatory`.
 * - It reads no files, network, clock or global state. Missing input is reported
 *   with explicit sentinels, never guessed.
 */

/** Whether a planning trigger may be coalesced, or must be served as-is. */
export type RoutineKind = 'routine' | 'mandatory'

/**
 * The only triggers that a routine coalescing policy may fold into a later
 * request. They are exactly the proactive lookahead/checkpoint wake-ups the
 * streaming observer produces; everything the user or the state machine raises
 * is handled as mandatory.
 */
export const ROUTINE_TRIGGERS: readonly string[] = ['lookahead', 'checkpoint']

/**
 * Triggers that must always be served, kept as an explicit list for review.
 * This list is documentation, not a gate: an unknown trigger is mandatory too.
 */
export const MANDATORY_TRIGGERS: readonly string[] = [
  'initial', 'chapter-boundary', 'task-boundary', 'dependency', 'finalization',
  'final', 'divergence-review', 'goal-change', 'repair', 'retry', 'history',
  'history-read', 'history-continuation', 'history-detail', 'gate',
  'gate-timeout', 'assessment', 'synthesis', 'converge', 'reopen', 'takeover',
  'forced',
]

/** Sentinel used when a fingerprint input is absent or not a finite integer. */
export const FINGERPRINT_SENTINEL = 'unknown'

/**
 * Normalize a trigger name for classification.
 * @param trigger - untrusted trigger value.
 * @returns the trimmed, lower-cased trigger; empty for non-strings.
 */
export function normalizeTrigger(trigger: unknown): string {
  return typeof trigger === 'string' ? trigger.trim().toLowerCase() : ''
}

/**
 * Classify a planning trigger.
 *
 * Only a bare `lookahead` or `checkpoint` is routine. A suffixed variant
 * (`lookahead:repair`), an explicitly important trigger, an empty value or an
 * unknown name is mandatory: a scheduling optimization must never be the reason
 * a real repair, review or boundary decision is skipped.
 * @param trigger - the trigger name that woke the planner.
 * @returns `routine` only for a plain proactive checkpoint/lookahead.
 */
export function routineKind(trigger: string): RoutineKind {
  const normalized = normalizeTrigger(trigger)
  return ROUTINE_TRIGGERS.includes(normalized) ? 'routine' : 'mandatory'
}

/** Version/revision fields that make two planning requests different work. */
export interface PlanningVersionFields {
  /** User-goal revision; changes when the objective is replaced. */
  goalVersion?: number | null
  /** Plan revision; changes when the approved queue changes. */
  planVersion?: number | null
  /** Delivered-output revision; changes when M1 finishes another part. */
  answerRevision?: number | null
  /** Monotonic evidence sequence; changes when new evidence is observed. */
  evidenceSeq?: number | null
  /** Monotonic decision sequence; changes on every applied decision, even a KEEP. */
  decisionSeq?: number | null
}

/**
 * Render one version value, using an explicit sentinel instead of guessing.
 * @param value - untrusted version value.
 * @returns the integer as text, or {@link FINGERPRINT_SENTINEL}.
 */
function versionPart(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : FINGERPRINT_SENTINEL
}

/**
 * Stable planning fingerprint.
 *
 * The field order is fixed so the string is byte-stable for equal inputs and
 * usable as a trace key. `decisionSeq` is included so a decision that changed
 * nothing is still distinguishable from "no decision at all"; the caller
 * compares the version part separately before treating a changed fingerprint as
 * new information.
 * @param input - version fields; `null`/`undefined` yields the all-sentinel form.
 * @returns a deterministic, serializable fingerprint string.
 */
export function planningFingerprint(input: PlanningVersionFields | null | undefined): string {
  const value = input ?? {}
  return [
    `goal=${versionPart(value.goalVersion)}`,
    `plan=${versionPart(value.planVersion)}`,
    `answer=${versionPart(value.answerRevision)}`,
    `evidence=${versionPart(value.evidenceSeq)}`,
    `decision=${versionPart(value.decisionSeq)}`,
  ].join('|')
}

/**
 * Version-only part of the fingerprint: everything except `decisionSeq`.
 * A routine request whose only change is `decisionSeq` carries no new material.
 * @param input - version fields.
 * @returns a deterministic version fingerprint.
 */
function versionFingerprint(input: PlanningVersionFields | null | undefined): string {
  const value = input ?? {}
  return [
    `goal=${versionPart(value.goalVersion)}`,
    `plan=${versionPart(value.planVersion)}`,
    `answer=${versionPart(value.answerRevision)}`,
    `evidence=${versionPart(value.evidenceSeq)}`,
  ].join('|')
}

/**
 * Whether a value carries any content at all.
 *
 * Empty arrays, empty objects and blank strings are "nothing supplied": a
 * decision that repeats them is a KEEP in disguise. Recursing into containers
 * keeps `{ findings: [] }` from counting as new shared state.
 * @param value - untrusted value.
 * @returns true when the value contains at least one substantive leaf.
 */
function substantive(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.some(substantive)
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).some(substantive)
  return false
}

/**
 * Whether a value is a non-empty array (regardless of element shape).
 * @param value - untrusted value.
 * @returns true for a non-empty array.
 */
function filledArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0
}

/**
 * Canonical JSON for comparing two state objects without key-order noise.
 * @param value - value to serialize.
 * @returns a deterministic string; sentinel for unsupported values.
 */
function canonical(value: unknown): string {
  const walk = (entry: unknown): unknown => {
    if (entry === null || entry === undefined) return null
    if (Array.isArray(entry)) return entry.map(walk)
    if (typeof entry === 'object') {
      const record = entry as Record<string, unknown>
      const sorted: Record<string, unknown> = {}
      for (const key of Object.keys(record).sort()) sorted[key] = walk(record[key])
      return sorted
    }
    if (typeof entry === 'number' && !Number.isFinite(entry)) return null
    return entry
  }
  return JSON.stringify(walk(value))
}

/** Structural subset of a parsed M2 decision that can carry new value. */
export interface PlanningDecisionLike {
  /** Decision kind, e.g. `KEEP_PLAN`, `MODIFY_PLAN`, `FINAL`. */
  kind?: string
  /** Future tasks supplied by this decision. */
  chapters?: readonly unknown[] | null
  /** Incremental queue operations. */
  operations?: readonly unknown[] | null
  /** Single completion assessment. */
  completion?: unknown
  /** Batch of completion assessments. */
  completions?: readonly unknown[] | null
  /** Search requests to execute on M1's public tool path. */
  searchRequests?: readonly unknown[] | null
  /** snake_case form, accepted for raw/legacy records. */
  search_requests?: readonly unknown[] | null
  /** History records requested by the decision. */
  historyRequests?: readonly unknown[] | null
  /** snake_case form, accepted for raw/legacy records. */
  history_requests?: readonly unknown[] | null
  /** Dedicated divergence-review answer. */
  divergenceReview?: unknown
  /** snake_case form. */
  divergence_review?: unknown
  /** True when M2 asks to end the whole turn. */
  final?: boolean
  /** Incremental shared cognitive state. */
  sharedState?: unknown
  /** snake_case form. */
  shared_state?: unknown
  /** Reassessment of the remaining work. */
  remainingComplexity?: unknown
  /** snake_case form. */
  remaining_complexity?: unknown
  /** Asks for the dedicated review without changing the plan. */
  requestReview?: boolean
}

/** Previous state used to tell a real shared-state edit from a restatement. */
export interface PlanningDecisionBaseline {
  sharedState?: unknown
  remainingComplexity?: unknown
}

/**
 * Whether a decision carries new value worth another planning round.
 *
 * This is the "did M2 actually say anything?" test behind the consecutive-KEEP
 * backoff. A bare `KEEP_PLAN` with only a reason and gate is not progress, no
 * matter how many times it is echoed. Anything that can change execution or the
 * next request counts: tasks, queue operations, assessments, search/history
 * requests, a divergence review, FINAL, a shared-state or remaining-complexity
 * update (compared with `baseline` when supplied).
 * @param decision - a parsed decision (structural subset is enough).
 * @param baseline - previous shared state, to ignore identical restatements.
 * @returns true when at least one substantive increment is present.
 */
export function hasDecisionIncrement(
  decision: PlanningDecisionLike | null | undefined,
  baseline?: PlanningDecisionBaseline | null,
): boolean {
  if (decision === null || decision === undefined) return false
  if (filledArray(decision.chapters)) return true
  if (filledArray(decision.operations)) return true
  if (substantive(decision.completion)) return true
  if (filledArray(decision.completions)) return true
  if (filledArray(decision.searchRequests) || filledArray(decision.search_requests)) return true
  if (filledArray(decision.historyRequests) || filledArray(decision.history_requests)) return true
  if (substantive(decision.divergenceReview) || substantive(decision.divergence_review)) return true
  if (decision.final === true) return true
  if (decision.requestReview === true) return true
  const shared = decision.sharedState ?? decision.shared_state
  const remaining = decision.remainingComplexity ?? decision.remaining_complexity
  if (shared !== undefined && shared !== null && substantive(shared)) {
    if (baseline === undefined || baseline === null) return true
    const before = canonical(baseline.sharedState)
    const after = canonical(shared)
    if (before !== after) return true
  }
  if (remaining !== undefined && remaining !== null && substantive(remaining)) {
    if (baseline === undefined || baseline === null) return true
    const before = canonical(baseline.remainingComplexity)
    const after = canonical(remaining)
    if (before !== after) return true
  }
  return false
}

/**
 * Minimal per-task view the cadence policy needs.
 * Declared structurally so the orchestrator can pass `turn.chapters` without
 * this module depending on `TurnState` or `Chapter` shapes.
 */
export interface CadenceTaskView {
  id?: string
  /** Task status, e.g. `COMPLETED`, `COMMITTED`. */
  status?: string
  /** True when a completion assessment has been attached. */
  assessed?: boolean
  /** Completion assessment itself, when the caller passes the whole task. */
  completion?: unknown
  /** Delivered output revision, when known. */
  outputRevision?: number
}

/** The last planning request that was actually sent successfully. */
export interface CadenceRequestRecord extends PlanningVersionFields {
  /** Fingerprint of that request, as produced by {@link planningFingerprint}. */
  fingerprint?: string
  /** Coarse evidence state, for changes that are not expressible as a sequence. */
  evidenceState?: string
}

/**
 * Everything the cadence policy may consider. All fields are read-only inputs;
 * the policy never mutates them and never consults anything else.
 *
 * Optional fields mean "not evaluated", not "empty": omitting `tasks` is not the
 * same as an empty task list, and omitting `nextAdmissible` is not the same as
 * "no runnable task". This keeps a thin integration from silently suppressing
 * mandatory work; an explicit `null` states the empty case.
 */
export interface PlanningCadenceSnapshot extends PlanningVersionFields {
  /** The trigger that woke the planner. Unknown values are mandatory. */
  trigger: string
  /** Coarse evidence state/fingerprint, e.g. acquired-result hashes. */
  evidenceState?: string
  /** Current queue view, for the assessment-pending check. */
  tasks?: readonly CadenceTaskView[] | null
  /**
   * Id of the next approved, dependency-satisfied task.
   * Omit when not evaluated; pass `null` when nothing may run.
   */
  nextAdmissible?: string | null
  /** True when the last applied decision carried new value. */
  lastDecisionIncrement?: boolean
  /** The last applied decision, used when `lastDecisionIncrement` is absent. */
  lastDecision?: PlanningDecisionLike | null
  /** Pending protocol/repair feedback that the next request must carry. */
  repairFeedback?: string | null
  /** The last successful planning request; `null`/omitted means none is known. */
  lastRequest?: CadenceRequestRecord | null
}

/** Why the policy decided to wake or stay quiet. */
export type CadenceWakeReason =
  | 'mandatory-trigger'
  | 'assessment-pending'
  | 'evidence-changed'
  | 'goal-version-changed'
  | 'plan-version-changed'
  | 'answer-revision-changed'
  | 'no-admissible-task'
  | 'follow-up-action'
  | 'repair-feedback'
  | 'no-previous-request'
  | 'new-information'
  | 'duplicate-fingerprint'
  | 'no-new-information'

/** Serializable result of {@link mustWake}. */
export interface CadenceWakeResult {
  wake: boolean
  reason: CadenceWakeReason
  /** Fingerprint of the snapshot being judged. */
  fingerprint: string
  /** Fingerprint of the last successful request, when one was provided. */
  previousFingerprint?: string
}

/**
 * Whether a wake-up must become a planning request.
 *
 * Mandatory reasons first; the routine path only suppresses a request when it is
 * provably redundant. Every uncertainty (no previous request, missing decision
 * history) wakes rather than merges, because a missed assessment or review costs
 * more than one extra planner call.
 * @param input - snapshot of the current wake-up and the last successful request.
 * @returns `{ wake, reason, fingerprint }`, fully serializable for the trace.
 */
export function mustWake(input: PlanningCadenceSnapshot): CadenceWakeResult {
  const current: PlanningVersionFields = {
    goalVersion: input.goalVersion,
    planVersion: input.planVersion,
    answerRevision: input.answerRevision,
    evidenceSeq: input.evidenceSeq,
    decisionSeq: input.decisionSeq,
  }
  const fingerprint = planningFingerprint(current)
  const previous = input.lastRequest ?? null
  const previousFingerprint = previous === null
    ? undefined
    : previous.fingerprint ?? planningFingerprint(previous)
  const result = (wake: boolean, reason: CadenceWakeReason): CadenceWakeResult => ({
    wake,
    reason,
    fingerprint,
    ...previousFingerprint === undefined ? {} : { previousFingerprint },
  })

  if (routineKind(input.trigger) !== 'routine') return result(true, 'mandatory-trigger')

  if (Array.isArray(input.tasks)) {
    const pending = input.tasks.some(task => task !== null && task !== undefined
      && task.status === 'COMPLETED' && task.assessed !== true
      && (task.completion === undefined || task.completion === null))
    if (pending) return result(true, 'assessment-pending')
  }

  // Without a previous request there is nothing to compare against, so the
  // caller must not assume the current wake-up is redundant.
  if (previous === null) return result(true, 'no-previous-request')

  if (input.evidenceSeq !== undefined && input.evidenceSeq !== null
    && previous.evidenceSeq !== undefined && previous.evidenceSeq !== null
    && input.evidenceSeq !== previous.evidenceSeq) return result(true, 'evidence-changed')
  if (input.evidenceState !== undefined && previous.evidenceState !== undefined
    && input.evidenceState !== previous.evidenceState) return result(true, 'evidence-changed')
  if (input.goalVersion !== undefined && input.goalVersion !== null
    && previous.goalVersion !== undefined && previous.goalVersion !== null
    && input.goalVersion !== previous.goalVersion) return result(true, 'goal-version-changed')
  if (input.planVersion !== undefined && input.planVersion !== null
    && previous.planVersion !== undefined && previous.planVersion !== null
    && input.planVersion !== previous.planVersion) return result(true, 'plan-version-changed')
  if (input.answerRevision !== undefined && input.answerRevision !== null
    && previous.answerRevision !== undefined && previous.answerRevision !== null
    && input.answerRevision !== previous.answerRevision) return result(true, 'answer-revision-changed')

  // Nothing approved and runnable: routine forward planning is exactly what is
  // needed, regardless of whether the fingerprint looks unchanged.
  if (input.nextAdmissible === null) return result(true, 'no-admissible-task')

  const increment = input.lastDecisionIncrement === true
    || (input.lastDecisionIncrement === undefined && hasDecisionIncrement(input.lastDecision))
  if (increment) return result(true, 'follow-up-action')

  if (typeof input.repairFeedback === 'string' && input.repairFeedback.trim() !== '') {
    return result(true, 'repair-feedback')
  }

  if (previousFingerprint === fingerprint) return result(false, 'duplicate-fingerprint')
  if (versionFingerprint(current) === versionFingerprint(previous)) return result(false, 'no-new-information')
  return result(true, 'new-information')
}
