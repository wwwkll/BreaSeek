/**
 * Strategic Plan: the phase-level cognitive trajectory M2 owns.
 *
 * This is deliberately not an execution script. A phase names a body of work,
 * what it must establish, and what it depends on; the Tactical Plan (the task
 * queue in `plan.ts`) carries the executable contracts. Keeping them apart is
 * what stops a planner from confusing "more chapters" with "more thinking".
 */
import type { PlanningLevel } from './globalplan.ts'
import { asDirection } from './direction.ts'
import type { CognitiveDirection } from './direction.ts'

/** Status of one strategic phase. */
export type PhaseStatus = 'PENDING' | 'ACTIVE' | 'DONE' | 'PARTIAL' | 'SKIPPED'

/** One phase of the trajectory. */
export interface StrategicPhase {
  updateFields?: string[]
  id: string
  title: string
  objective: string
  /** Phase ids this one needs before it can start. */
  dependencies: string[]
  /** What this phase must establish for later phases. */
  outcomes: string[]
  status: PhaseStatus
  /** The cognitive move this phase makes. Independent of complexity. */
  direction: CognitiveDirection
  /** How wide this phase may explore, and what is out of bounds. */
  explorationScope: string[]
  /** What must be true before moving to another cognitive direction. */
  transitionConditions: string[]
}

/** The phase-level plan. */
export interface StrategicPlan {
  updateFields?: string[]
  objective: string
  deliverables: string[]
  phases: StrategicPhase[]
  /** Global constraints that no phase may violate. */
  constraints: string[]
  /** Overall completion conditions. */
  completion: string[]
  /** Planner-judged budget of forced closure chapters; runtime clamps to 1–4. */
  forcedWorkBudget?: number
  /** Planning depth this trajectory assumes. */
  level: PlanningLevel
  /** Version of this strategic plan. */
  version: number
}

const PHASE_STATUSES: readonly PhaseStatus[] = ['PENDING', 'ACTIVE', 'DONE', 'PARTIAL', 'SKIPPED']

/** Content-bound identity survives ordering changes, but not changed requirements. */
export function outcomeId(phaseId: string, outcome: string): string {
  let hash = 2166136261
  for (let i = 0; i < outcome.length; i++) hash = Math.imul(hash ^ outcome.charCodeAt(i), 16777619)
  return `${phaseId}:${(hash >>> 0).toString(16)}`
}

/**
 * The planner's own outcome label (`O1.1`, `O2-3`, `O1:2`), when the outcome
 * text starts with one. Labels are the only identity a planner can reliably
 * quote back in `covers` or `satisfied_objectives`; the runtime therefore
 * treats the label as the authoritative id and the hash only as a fallback for
 * unlabelled outcomes.
 * @param text - outcome text such as `O1.1 主要玩家与产品形态清单`.
 * @returns the normalised label (`O1.1`), or undefined.
 */
export function outcomeLabel(text: string): string | undefined {
  const match = text.trim().replace(/^P[^:：\s]+[:：]/i, '').match(/^[（(\[]?\s*(O\d+(?:[.\-_:]\d+)*)\s*[)）\]]?(?=\s|[：:.\-—]|$)/i)
  return match === null ? undefined : normalizeOutcomeLabel(match[1])
}

/**
 * Canonicalise separators in an outcome label: `O1-1`, `O1_1`, `O1:1` and
 * `O1.1` all name the same planner objective.
 * @param label - untrusted label.
 * @returns normalised label.
 */
export function normalizeOutcomeLabel(label: string): string {
  return label.trim().toUpperCase().replace(/[：:.\-_]+/g, '.')
}

/**
 * Stable authority id for one phase outcome. Labelled outcomes use
 * `P1:O1.1`; unlabelled outcomes keep the content hash for backward
 * compatibility.
 * @param phaseId - phase id.
 * @param outcome - outcome text.
 * @returns canonical objective id.
 */
export function canonicalOutcomeId(phaseId: string, outcome: string): string {
  const label = outcomeLabel(outcome)
  return label === undefined ? outcomeId(phaseId, outcome) : `${phaseId}:${label}`
}

/**
 * Resolve any planner reference (label, phase-scoped label, hash id or exact
 * outcome text) to the canonical objective id.
 * @param phaseId - phase the reference belongs to.
 * @param value - planner-supplied reference.
 * @param outcomes - that phase's declared outcomes.
 * @returns canonical id, or undefined when it matches nothing.
 */
export function resolveOutcomeId(phaseId: string, value: string, outcomes: readonly string[]): string | undefined {
  const raw = value.trim()
  if (raw === '') return undefined
  const scoped = /^(P[^:：]+)[:：](O\d.*)$/i.exec(raw)
  if (scoped !== null && scoped[1] !== phaseId) return undefined
  const label = outcomeLabel(scoped?.[2] ?? raw)
  for (const outcome of outcomes) {
    const canonical = canonicalOutcomeId(phaseId, outcome)
    if (raw === canonical || raw === outcome || raw === outcomeId(phaseId, outcome)) return canonical
    const declared = outcomeLabel(outcome)
    if (declared !== undefined && label !== undefined && declared === label) return canonical
    if (label !== undefined && canonical === `${phaseId}:${label}`) return canonical
  }
  return undefined
}

/** Minimal task shape needed to rebuild the objective ledger. */
export interface ObjectiveTask {
  status: string
  covers?: string[]
  completion?: { status: string; satisfiedObjectives?: string[] }
}

/**
 * Rebuild the objective ledger from a strategic plan and accepted task
 * assessments. This is the single place where planner labels, runtime ids and
 * outcome text are reconciled.
 * @param plan - current strategic plan, if any.
 * @param tasks - task queue.
 * @param explicit - objectives the planner named outside the phase outcomes.
 * @returns required and completed canonical objective ids.
 */
export function objectiveLedger(plan: StrategicPlan | undefined, tasks: readonly ObjectiveTask[],
  explicit: readonly string[] = []): { required: string[]; completed: string[] } {
  const phases = plan?.phases ?? []
  const derived = phases.flatMap(phase => phase.outcomes.map(outcome => canonicalOutcomeId(phase.id, outcome)))
  const named = explicit.filter(value => phases.length === 0 || !/^P\d+:/.test(value)).map(value => {
    for (const phase of phases) {
      const resolved = resolveOutcomeId(phase.id, value, phase.outcomes)
      if (resolved !== undefined) return resolved
    }
    return value
  })
  const required = [...new Set([...named, ...derived])]
  const completed = new Set<string>()
  for (const task of tasks) {
    if (task.status !== 'COMPLETED' || task.completion?.status !== 'satisfied') continue
    for (const value of [...task.covers ?? [], ...task.completion.satisfiedObjectives ?? []]) {
      for (const phase of phases) {
        const resolved = resolveOutcomeId(phase.id, value, phase.outcomes)
        if (resolved !== undefined) completed.add(resolved)
      }
      if (required.includes(value)) completed.add(value)
    }
  }
  return { required, completed: required.filter(objective => completed.has(objective)) }
}

/**
 * All canonical ids for a phase's outcomes.
 * @param phase - phase.
 * @returns ids in declaration order.
 */
export function outcomeIds(phase: { id: string; outcomes: readonly string[] }): string[] {
  return phase.outcomes.map(outcome => canonicalOutcomeId(phase.id, outcome))
}

/**
 * Coerce an untrusted phase status.
 * @param value - untrusted value.
 * @returns a known status.
 */
export function asPhaseStatus(value: unknown): PhaseStatus {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return (PHASE_STATUSES as readonly string[]).includes(upper) ? upper as PhaseStatus : 'PENDING'
}

/**
 * Read a Strategic Plan from an untrusted planner field.
 *
 * Every field is optional so a partial/bootstrap reply still produces something
 * usable; a plan with no phases is treated as absent.
 * @param raw - the `strategic_plan` field.
 * @param version - current plan version.
 * @param level - planning depth to record.
 * @returns the plan, or undefined when nothing usable was sent.
 */
export function asStrategicPlan(raw: unknown, version: number, level: PlanningLevel): StrategicPlan | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const list = (value: unknown): string[] => Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => String(item).trim())
    : []
  const rawPhases = record.phases ?? record.stages ?? record.workstreams
  if (!Array.isArray(rawPhases)) return undefined
  const phases: StrategicPhase[] = []
  rawPhases.forEach((entry, index) => {
    if (entry === null || typeof entry !== 'object') return
    const phase = entry as Record<string, unknown>
    const title = text(phase.title ?? phase.name)
    const objective = text(phase.objective ?? phase.goal)
    if (title === '' && objective === '' && text(phase.id) === '') return
    phases.push({
      updateFields: presentFields(phase, {
        title: ['title', 'name'], objective: ['objective', 'goal'], dependencies: ['dependencies', 'depends_on', 'requires'],
        outcomes: ['outcomes', 'required_outcomes', 'deliverables'], status: ['status'], direction: ['direction', 'cognitive_direction', 'mode'],
        explorationScope: ['exploration_scope', 'scope'], transitionConditions: ['transition_conditions', 'exit_criteria'],
      }),
      id: text(phase.id) || `P${index + 1}`,
      title: title || objective.slice(0, 60),
      objective,
      dependencies: list(phase.dependencies ?? phase.depends_on ?? phase.requires),
      outcomes: list(phase.outcomes ?? phase.required_outcomes ?? phase.deliverables),
      status: asPhaseStatus(phase.status),
      direction: asDirection(phase.direction ?? phase.cognitive_direction ?? phase.mode, index === 0 ? 'DIVERGE' : 'CONVERGE'),
      explorationScope: list(phase.exploration_scope ?? phase.scope),
      transitionConditions: list(phase.transition_conditions ?? phase.exit_criteria),
    })
  })
  if (phases.length === 0) return undefined
  return {
    updateFields: presentFields(record, { objective: ['objective'], deliverables: ['deliverables', 'required_deliverables'],
      constraints: ['constraints', 'global_constraints'], completion: ['completion', 'completion_conditions'],
      forcedWorkBudget: ['forced_work_budget', 'forcedWorkBudget'] }),
    objective: text(record.objective),
    deliverables: list(record.deliverables ?? record.required_deliverables),
    phases,
    constraints: list(record.constraints ?? record.global_constraints),
    completion: list(record.completion ?? record.completion_conditions),
    forcedWorkBudget: asBudget(record.forced_work_budget ?? record.forcedWorkBudget),
    level,
    version,
  }
}

function asBudget(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function presentFields(record: Record<string, unknown>, aliases: Record<string, string[]>): string[] {
  return Object.entries(aliases).filter(([, names]) => names.some(name => Object.hasOwn(record, name))).map(([field]) => field)
}

/** Partial strategic decisions have the same omission semantics as task edits. */
export function mergeStrategicPlan(previous: StrategicPlan, patch: StrategicPlan): StrategicPlan {
  const fields = (value: any): any => value.updateFields === undefined ? value
    : Object.fromEntries(value.updateFields.map((field: string) => [field, value[field]]))
  const phases = patch.phases.map(phase => {
    const old = previous.phases.find(item => item.id === phase.id)
    return old === undefined ? phase : { ...old, ...fields(phase), id: phase.id }
  })
  return { ...previous, ...fields(patch), version: patch.version,
    phases: [...phases, ...previous.phases.filter(old => !phases.some(phase => phase.id === old.id))] }
}

/**
 * Whether a phase's dependencies are all done.
 * @param phase - the phase.
 * @param plan - its plan.
 * @returns true when every dependency is `DONE` (or `SKIPPED`).
 */
export function phaseReady(phase: StrategicPhase, plan: StrategicPlan): boolean {
  return (phase.dependencies ?? []).every(id => {
    const dependency = plan.phases.find(candidate => candidate.id === id)
    return dependency !== undefined && (dependency.status === 'DONE' || dependency.status === 'SKIPPED')
  })
}

/**
 * The phase that should be active next: the first not-yet-done phase whose
 * dependencies are satisfied.
 * @param plan - the strategic plan.
 * @returns the phase id, or undefined when the plan is exhausted.
 */
export function activePhase(plan: StrategicPlan): string | undefined {
  const candidate = plan.phases.find(phase =>
    phase.status !== 'DONE' && phase.status !== 'SKIPPED' && phaseReady(phase, plan))
  return candidate?.id
}

/**
 * Mark a phase done when all of its tasks are complete.
 * @param plan - the plan (mutated).
 * @param phaseId - phase that may now be complete.
 * @param allDone - whether every task of that phase is complete.
 * @returns whether the phase status changed.
 */
export function settlePhase(plan: StrategicPlan, phaseId: string, allDone: boolean): boolean {
  const phase = plan.phases.find(candidate => candidate.id === phaseId)
  if (phase === undefined) return false
  if (allDone && phase.status !== 'DONE') {
    phase.status = 'DONE'
    return true
  }
  if (!allDone && (phase.status === 'PENDING' || phase.status === 'DONE')) {
    phase.status = 'ACTIVE'
    return true
  }
  return false
}

/**
 * Whether two strategic plans differ in a way worth a new version.
 * @param a - previous plan.
 * @param b - candidate plan.
 * @returns true when the trajectory changed.
 */
export function strategicChanged(a: StrategicPlan | undefined, b: StrategicPlan | undefined): boolean {
  if (a === undefined || b === undefined) return a !== b
  const phases = (plan: StrategicPlan): string => plan.phases
    .map(phase => [phase.id, phase.title, phase.objective, (phase.dependencies ?? []).join('+'), (phase.outcomes ?? []).join('|'), phase.direction, phase.status, (phase.transitionConditions ?? []).join('|'), (phase.explorationScope ?? []).join('|')].join(':'))
    .join('||')
  return a.objective !== b.objective
    || a.deliverables.join('|') !== b.deliverables.join('|')
    || a.constraints.join('|') !== b.constraints.join('|')
    || a.completion.join('|') !== b.completion.join('|')
    || phases(a) !== phases(b)
}

/**
 * Render the strategic plan for a planner checkpoint or a model brief.
 * @param plan - the plan.
 * @param focus - phase to mark as current.
 * @returns the rendered block, or '' when there is no plan.
 */
export function renderStrategicPlan(plan: StrategicPlan | undefined, focus?: string): string {
  if (plan === undefined) return ''
  const lines: string[] = ['### Strategic plan']
  if (plan.objective !== '') lines.push(`Objective: ${plan.objective}`)
  if (plan.deliverables.length > 0) lines.push(`Deliverables: ${plan.deliverables.join(' | ')}`)
  plan.phases.forEach((phase, index) => {
    const mark = phase.id === focus ? ' ← current phase' : ''
    const deps = (phase.dependencies ?? []).length === 0 ? '' : ` (needs ${(phase.dependencies ?? []).join(', ')})`
    lines.push(`${index + 1}. [${phase.id}] ${phase.title} — ${phase.status}${deps}${mark}`)
    if (phase.objective !== '') lines.push(`   objective: ${phase.objective}`)
    lines.push(`   direction: ${phase.direction}`)
    if ((phase.explorationScope ?? []).length > 0) lines.push(`   exploration scope: ${(phase.explorationScope ?? []).join(' | ')}`)
    if (phase.outcomes.length > 0) lines.push(`   must establish: ${phase.outcomes.map(outcome => `${canonicalOutcomeId(phase.id, outcome)} = ${outcome}`).join(' | ')}`)
    if ((phase.transitionConditions ?? []).length > 0) lines.push(`   move on when: ${(phase.transitionConditions ?? []).join(' | ')}`)
  })
  if (plan.constraints.length > 0) lines.push(`Constraints: ${plan.constraints.join(' | ')}`)
  if (plan.completion.length > 0) lines.push(`Overall completion: ${plan.completion.join(' | ')}`)
  return lines.join('\n')
}
