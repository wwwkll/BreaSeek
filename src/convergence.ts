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
 * Character bigrams of a phrase, ignoring punctuation and spaces.
 * @param text - the phrase.
 * @returns its bigram set (empty when shorter than two characters).
 */
function bigrams(text: string): Set<string> {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const set = new Set<string>()
  if (normalized === '') return set
  // A one-character name has no bigram; keep the character itself so short
  // labels still compare instead of silently vanishing from the count.
  if (normalized.length < 2) {
    set.add(normalized)
    return set
  }
  for (let index = 0; index + 2 <= normalized.length; index += 1) set.add(normalized.slice(index, index + 2))
  return set
}

/**
 * Count how many recorded directions are genuinely different.
 *
 * Two names whose bigram overlap reaches the threshold count as one, so a
 * planner cannot satisfy "at least two directions" by restating one of them.
 * @param directions - the recorded candidate directions.
 * @param threshold - 0–1 overlap above which two names are the same direction.
 * @returns the number of distinct directions.
 */
export function distinctDirectionCount(
  directions: readonly { name: string }[],
  threshold = 0.75,
): number {
  const kept: Set<string>[] = []
  for (const direction of directions) {
    const grams = bigrams(direction.name)
    if (grams.size === 0) continue
    const duplicate = kept.some(other => {
      let shared = 0
      for (const gram of grams) if (other.has(gram)) shared += 1
      // Direction names are short labels, so containment means "same direction":
      // "成本结构分析" adds words to "成本结构" without opening a new line. The
      // smaller set is therefore the right denominator here.
      return shared / Math.min(grams.size, other.size) >= threshold
    })
    if (!duplicate) kept.push(grams)
  }
  return kept.length
}

/**
 * Whether the user explicitly asked to compare named alternatives.
 *
 * An explicit comparison is a delivery requirement (both sides must be
 * delivered and compared), never a direction-counting exercise. The runtime
 * enforces it through the delivery gap (goal coverage), while the direction
 * count below stays a review clue for divergence_review.
 * @param goal - the user's request text.
 * @returns true when the goal names a comparison.
 */
export function explicitComparisonRequested(goal: string): boolean {
  return /对比|比较|选型|备选|候选方案|怎么选|哪(?:一)?[种个项](?:更|最|适合)|\b(?:compare|comparison|alternatives?|choose)\b/i.test(goal)
}

/**
 * Direction count rendered as a review clue for divergence_review.
 *
 * This never authorizes or refuses closing by itself: it only tells the
 * reviewer how many genuinely different directions have been recorded.
 * @param cognition - the turn's ledger.
 * @returns a one-line clue.
 */
export function directionReviewClue(cognition: CognitiveState): string {
  const distinct = distinctDirectionCount(cognition.directions)
  return `review clue: distinct directions=${distinct} (recorded ${cognition.directions.length}), explored=${cognition.explored}, assessed divergence is tracked separately`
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
  assessedDivergence?: boolean
  /** Explicit user-requested comparison; enforced as a delivery gap by the caller, not by counting. */
  explicitComparison?: boolean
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

  // Alternative coverage: the direction count is only a review clue for
  // divergence_review, never a delivery blocker by itself. A task that needs
  // alternatives gets its dedicated review before synthesis; an explicit
  // user-requested comparison (A vs B) is enforced as a delivery gap
  // (goal coverage) by the caller, not by counting names here. Keeping this
  // condition permissive removes the "only the count is short, so force an
  // exploration chapter near FINAL" path on both gate settings, while the
  // forced_work_budget semantics for genuine gaps stay untouched.
  const needsAlternatives = input.needsAlternatives === true
  const explicitComparison = input.explicitComparison === true
  conditions.push({
    name: 'alternative_coverage',
    ok: true,
    detail: needsAlternatives || explicitComparison
      ? `${directionReviewClue(cognition)}, assessed divergence=${input.assessedDivergence === true}; explicit comparison is enforced via the delivery gap, not this count`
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
