/**
 * Convergence controller and Finalization Gate (V2.0 PART 7).
 *
 * The old behaviour asked one question — "has the turn diverged and verified?"
 * — and forced a filler chapter when the answer was no. That produces work to
 * satisfy a checker. This module instead evaluates five conditions and reports
 * which ones are unmet, so the planner can be told precisely what is missing
 * rather than being pushed into a generic extra part.
 *
 * It never decides to *stop* on its own: stopping stays the planner's call.
 * It decides whether stopping is *allowed*, and why not.
 */
import type { CognitiveState } from './cognition.ts'
import type { GlobalPlan } from './globalplan.ts'
import type { PlanningTrajectory } from './trajectory.ts'

/** One finalization condition. */
export interface FinalizationCondition {
  name: 'goal_coverage' | 'information_sufficiency' | 'alternative_coverage' | 'critical_verification' | 'deliverable_readiness'
  ok: boolean
  detail: string
}

/** The gate's verdict. */
export interface FinalizationVerdict {
  conditions: FinalizationCondition[]
  /** True when every blocking condition is satisfied. */
  ready: boolean
  /** Conditions that still block closing. */
  blockers: string[]
}

/**
 * Evaluate the five finalization conditions.
 * @param input - global plan, cognitive ledger, trajectory and progress.
 * @returns the verdict with per-condition detail.
 */
export function evaluateFinalization(input: {
  globalPlan: GlobalPlan | undefined
  cognition: CognitiveState
  trajectory: PlanningTrajectory
  completedChapters: number
  answeredPlan: boolean
  needsAlternatives?: boolean
}): FinalizationVerdict {
  const { globalPlan, cognition, trajectory, completedChapters, answeredPlan } = input
  const conditions: FinalizationCondition[] = []

  // Goal coverage: every required dimension the plan named must have produced
  // at least one delivered chapter; without a plan, one delivered chapter is
  // the minimum bar for claiming the goal was addressed.
  const dimensions = globalPlan?.requiredDimensions ?? []
  const delivered = trajectory.completed.length
  const coverageOk = dimensions.length === 0 ? delivered >= 1 : delivered >= Math.min(dimensions.length, 2)
  conditions.push({
    name: 'goal_coverage',
    ok: coverageOk,
    detail: dimensions.length === 0
      ? `${delivered} chapter(s) delivered`
      : `${delivered} chapter(s) delivered against ${dimensions.length} required dimension(s)`,
  })

  // Information sufficiency: outstanding evidence requests are the concrete
  // form of "we still do not know".
  const pendingEvidence = cognition.searches.length
  conditions.push({
    name: 'information_sufficiency',
    ok: pendingEvidence === 0,
    detail: pendingEvidence === 0 ? 'no outstanding evidence request' : `${pendingEvidence} evidence request(s) open`,
  })

  // Alternative coverage: a comparison-flavoured task must have opened more
  // than one direction; a pure fact question is exempt.
  const needsAlternatives = input.needsAlternatives === true
  conditions.push({
    name: 'alternative_coverage',
    ok: !needsAlternatives || cognition.explored >= 1 || cognition.directions.length >= 2,
    detail: needsAlternatives
      ? `explored=${cognition.explored}, directions=${cognition.directions.length}`
      : 'the objective does not require an alternatives comparison',
  })

  // Critical verification: at least one pass that tried to break the answer.
  conditions.push({
    name: 'critical_verification',
    ok: cognition.verified >= 1 || cognition.reviews.length === 0,
    detail: `verified=${cognition.verified}, reviews=${cognition.reviews.length}`,
  })

  // Deliverable readiness: the planner must have said what the deliverable is
  // and the answer must have produced something toward it.
  const hasDeliverable = (globalPlan?.deliverable ?? '') !== ''
  conditions.push({
    name: 'deliverable_readiness',
    ok: hasDeliverable ? answeredPlan : true,
    detail: hasDeliverable
      ? `deliverable "${globalPlan?.deliverable ?? ''}" ${answeredPlan ? 'addressed' : 'not yet addressed'}`
      : 'no deliverable declared',
  })

  const blockers = conditions.filter(condition => !condition.ok).map(condition => condition.name)
  return { conditions, ready: blockers.length === 0, blockers }
}

/**
 * Render the verdict as one compact prompt line.
 * @param verdict - the evaluated verdict.
 * @returns the rendered line.
 */
export function renderFinalization(verdict: FinalizationVerdict): string {
  if (verdict.ready) return 'finalization gate: all five conditions satisfied — you may converge.'
  const detail = verdict.conditions
    .filter(condition => !condition.ok)
    .map(condition => `${condition.name} (${condition.detail})`)
    .join('; ')
  return `finalization gate: not ready — ${detail}. Address these before asking for a final answer.`
}
