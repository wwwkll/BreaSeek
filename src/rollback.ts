/**
 * Replanning triggers and targeted rollback (CART proposal §4 and §5).
 *
 * The old loop had exactly one reaction to new information: rewrite the future
 * plan. That is R0 at best, and it is why a corrected assumption left the
 * chapters that relied on it untouched — the benchmark answers contained
 * numbers that had been corrected in a later paragraph and never fixed in the
 * earlier one.
 *
 * Three scopes exist:
 * - R0 forward: only the not-yet-run chapters change.
 * - R1 local rollback: one affected earlier chapter is re-opened for repair.
 * - R2 global rollback: the framework itself was wrong; rebuild from the plan.
 *
 * The scope is decided from evidence, not from the planner's mood, so a routine
 * new fact cannot trigger a global restart.
 */
import type { Chapter } from './plan.ts'
import type { PlanningTrajectory } from './trajectory.ts'

/** How much of the plan a replan may touch. */
export type ReplanScope = 'R0' | 'R1' | 'R2'

/** What kind of event asked for a replan. */
export type ReplanTrigger =
  | 'goal-changed'
  | 'assumption-invalidated'
  | 'completion-failed'
  | 'low-progress'
  | 'dependency-blocked'
  | 'better-path'
  | 'contradiction'

/** One triggered replan, with the scope it justifies. */
export interface ReplanRequest {
  trigger: ReplanTrigger
  scope: ReplanScope
  reason: string
}

/** Which triggers are strong enough to justify a larger scope. */
const GLOBAL_TRIGGERS: readonly ReplanTrigger[] = ['goal-changed']
const ROLLBACK_TRIGGERS: readonly ReplanTrigger[] = ['assumption-invalidated', 'contradiction', 'completion-failed']

/**
 * Decide the scope a trigger justifies.
 *
 * Only a changed goal rebuilds the framework. An invalidated assumption or a
 * contradiction re-opens the earlier work that relied on it. Everything else
 * stays forward-only, because "a better path appeared" is not a reason to
 * discard what was already delivered.
 * @param trigger - what happened.
 * @returns the scope that trigger justifies.
 */
export function scopeFor(trigger: ReplanTrigger): ReplanScope {
  if (GLOBAL_TRIGGERS.includes(trigger)) return 'R2'
  if (ROLLBACK_TRIGGERS.includes(trigger)) return 'R1'
  return 'R0'
}

/**
 * Read a trigger name from an untrusted planner field.
 * @param value - untrusted value.
 * @returns the trigger, or undefined when unrecognised.
 */
export function asTrigger(value: unknown): ReplanTrigger | undefined {
  const known: readonly ReplanTrigger[] = [
    'goal-changed', 'assumption-invalidated', 'completion-failed',
    'low-progress', 'dependency-blocked', 'better-path', 'contradiction',
  ]
  const normalised = typeof value === 'string' ? value.trim().toLowerCase().replace(/_/g, '-') : ''
  return (known as readonly string[]).includes(normalised) ? normalised as ReplanTrigger : undefined
}

/**
 * Build a replan request when a trigger is present.
 * @param trigger - the named trigger, if any.
 * @param reason - the planner's reason.
 * @returns the request, or undefined when no trigger fired.
 */
export function requestReplan(trigger: ReplanTrigger | undefined, reason: string): ReplanRequest | undefined {
  if (trigger === undefined) return undefined
  return { trigger, scope: scopeFor(trigger), reason }
}

/**
 * Mark the chapters a rollback re-opens.
 *
 * R0 leaves every delivered chapter alone. R1 re-opens the most recent
 * delivered chapter — the one whose finding the new evidence touches — unless
 * the planner names a specific chapter. R2 re-opens nothing directly: the
 * framework is rebuilt and `replaceFuture` will lay down a new future, which is
 * handled by the caller.
 * @param input - scope, chapters, and what was delivered.
 * @returns the chapters to re-open (ids), possibly empty.
 */
export function rollbackTargets(input: {
  scope: ReplanScope
  chapters: readonly Chapter[]
  trajectory: PlanningTrajectory
  namedChapterId?: string
}): string[] {
  const { scope, chapters, trajectory, namedChapterId } = input
  if (scope === 'R0') return []
  if (scope === 'R2') return chapters.filter(chapter => chapter.status !== 'CANCELLED').map(chapter => chapter.id)
  if (namedChapterId !== undefined && namedChapterId !== '') {
    return chapters.some(chapter => chapter.id === namedChapterId) ? [namedChapterId] : []
  }
  const lastDelivered = trajectory.completed[trajectory.completed.length - 1]
  return lastDelivered === undefined ? [] : [lastDelivered.id]
}

/**
 * Rebuild the chapter list so the rolled-back chapters run again.
 *
 * Re-opened chapters keep their id and title but lose COMPLETED: they must be
 * repaired, not repeated from scratch, and the executor's own rules tell it to
 * edit in place rather than append a correction.
 * @param chapters - the current plan.
 * @param targets - ids to re-open.
 * @param version - the plan version the rollback belongs to.
 * @returns the new chapter list, and the ids that were actually re-opened.
 */
export function applyRollback(
  chapters: readonly Chapter[],
  targets: readonly string[],
  version: number,
): { chapters: Chapter[]; reopened: string[] } {
  if (targets.length === 0) return { chapters: [...chapters], reopened: [] }
  const reopened: string[] = []
  const next = chapters.map(chapter => {
    if (!targets.includes(chapter.id)) return chapter
    if (chapter.status === 'CANCELLED') return chapter
    reopened.push(chapter.id)
    return { ...chapter, status: 'COMMITTED' as const, origin: version }
  })
  return { chapters: next, reopened }
}

/**
 * Render the rollback for the trajectory line.
 * @param scope - the scope used.
 * @param reopened - the chapters re-opened.
 * @returns a one-line description.
 */
export function describeRollback(scope: ReplanScope, reopened: readonly string[]): string {
  if (scope === 'R0') return 'R0 forward replan: only the remaining chapters change'
  if (scope === 'R2') return 'R2 global rollback: the framework is rebuilt'
  return reopened.length === 0
    ? 'R1 local rollback: nothing could be re-opened'
    : `R1 local rollback: re-opened ${reopened.join(', ')} for in-place repair`
}
