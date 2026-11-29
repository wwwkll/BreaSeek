/**
 * Planning trajectory (Tracker-inspired, see the CART proposal §3).
 *
 * This is a compact record of *planning decisions and progress*, deliberately
 * not a copy of M1's text. It exists because M2 was blind: its transcript head
 * froze at plan version 0 and its middle was pruned, so it could not tell which
 * chapters had already run or why a plan had changed, and it re-derived the
 * same conclusions every round.
 *
 * What it stores: plan version, completed chapters with the finding each one
 * established, the current chapter, the provisional future, one line per
 * significant decision, rejected directions, unresolved questions, and the last
 * point a rollback may return to.
 *
 * What it must never store: M1's full output. That belongs to the checkpoint.
 */
import type { Chapter } from './plan.ts'

/** One significant planning decision, in order. */
export interface TrajectoryDecision {
  round: number
  action: string
  reason: string
  planVersion: number
}

/** A chapter that already ran, and what it established. */
export interface TrajectoryCompletion {
  id: string
  title: string
  finding: string
}

/** The planning record for one turn. */
export interface PlanningTrajectory {
  planVersion: number
  completed: TrajectoryCompletion[]
  current: { id: string; title: string } | null
  future: { id: string; title: string; status: string }[]
  decisions: TrajectoryDecision[]
  /** Directions the planner explicitly retired; never re-propose them blindly. */
  rejected: string[]
  /** Questions that still gate convergence. */
  unresolved: string[]
  /** Where a targeted rollback would return to (R0/R1 in the CART proposal). */
  rollbackPoint: string
}

/** Keep the record bounded so it stays cheap to send. */
const MAX_DECISIONS = 12
const MAX_REJECTED = 8
const MAX_UNRESOLVED = 8
const MAX_FINDING_CHARS = 220

/**
 * Create an empty trajectory for one turn.
 * @returns the initial record.
 */
export function emptyTrajectory(): PlanningTrajectory {
  return {
    planVersion: 0,
    completed: [],
    current: null,
    future: [],
    decisions: [],
    rejected: [],
    unresolved: [],
    rollbackPoint: 'start',
  }
}

/**
 * Append one planning decision and refresh the plan snapshot.
 * @param trajectory - the record to update in place.
 * @param input - decision kind, its reason, and the resulting plan.
 * @returns the same record, for chaining.
 */
export function recordDecision(
  trajectory: PlanningTrajectory,
  input: { round: number; action: string; reason: string; planVersion: number; chapters: readonly Chapter[]; activeIndex: number | undefined },
): PlanningTrajectory {
  trajectory.planVersion = input.planVersion
  trajectory.decisions.push({
    round: input.round,
    action: input.action,
    reason: input.reason.slice(0, MAX_FINDING_CHARS),
    planVersion: input.planVersion,
  })
  if (trajectory.decisions.length > MAX_DECISIONS) {
    trajectory.decisions = trajectory.decisions.slice(-MAX_DECISIONS)
  }
  trajectory.current = input.activeIndex === undefined
    ? null
    : (() => {
        const chapter = input.chapters[input.activeIndex]
        return chapter === undefined ? null : { id: chapter.id, title: chapter.title }
      })()
  trajectory.future = input.chapters
    .filter(chapter => chapter.status === 'TENTATIVE' || chapter.status === 'COMMITTED')
    .map(chapter => ({ id: chapter.id, title: chapter.title, status: chapter.status }))
  return trajectory
}

/**
 * Record a chapter as delivered, with the finding it established.
 * @param trajectory - the record to update in place.
 * @param chapter - the chapter that completed.
 * @param finding - one line describing what it established.
 * @returns the same record.
 */
export function recordCompletion(
  trajectory: PlanningTrajectory,
  chapter: Chapter,
  finding: string,
): PlanningTrajectory {
  trajectory.completed.push({
    id: chapter.id,
    title: chapter.title,
    finding: finding.slice(0, MAX_FINDING_CHARS),
  })
  trajectory.rollbackPoint = chapter.id
  if (trajectory.current?.id === chapter.id) trajectory.current = null
  return trajectory
}

/**
 * Remember a direction the planner retired (R0 forward replanning evidence).
 * @param trajectory - the record to update in place.
 * @param directions - retired directions.
 * @returns the same record.
 */
export function recordRejected(
  trajectory: PlanningTrajectory,
  directions: readonly string[],
): PlanningTrajectory {
  for (const direction of directions) {
    const trimmed = direction.trim()
    if (trimmed === '' || trajectory.rejected.includes(trimmed)) continue
    trajectory.rejected.push(trimmed.slice(0, MAX_FINDING_CHARS))
  }
  if (trajectory.rejected.length > MAX_REJECTED) {
    trajectory.rejected = trajectory.rejected.slice(-MAX_REJECTED)
  }
  return trajectory
}

/**
 * Replace the unresolved-question list.
 * @param trajectory - the record to update in place.
 * @param questions - questions that still gate convergence.
 * @returns the same record.
 */
export function setUnresolved(
  trajectory: PlanningTrajectory,
  questions: readonly string[],
): PlanningTrajectory {
  trajectory.unresolved = questions.map(question => question.slice(0, MAX_FINDING_CHARS)).slice(0, MAX_UNRESOLVED)
  return trajectory
}

/**
 * Render the trajectory for M2's checkpoint. Compact by construction: one line
 * per entry, no prose, so it survives pruning better than raw transcript.
 * @param trajectory - the record to render.
 * @returns the rendered block, or '' when nothing has happened yet.
 */
export function renderTrajectory(trajectory: PlanningTrajectory): string {
  const lines: string[] = []
  if (trajectory.completed.length > 0) {
    lines.push('Delivered so far (do not re-establish these):')
    for (const item of trajectory.completed) {
      lines.push(`- [${item.id}] ${item.title} → ${item.finding || '(no finding recorded)'}`)
    }
  }
  if (trajectory.current !== null) {
    lines.push(`In progress: [${trajectory.current.id}] ${trajectory.current.title}`)
  }
  if (trajectory.future.length > 0) {
    lines.push(`Provisional next: ${trajectory.future.map(item => `[${item.id}] ${item.title}`).join(' | ')}`)
  }
  if (trajectory.decisions.length > 0) {
    lines.push('Planning decisions so far (oldest first):')
    for (const decision of trajectory.decisions.slice(-6)) {
      lines.push(`- r${decision.round} ${decision.action} (v${decision.planVersion}): ${decision.reason || '(no reason given)'}`)
    }
  }
  if (trajectory.rejected.length > 0) {
    lines.push(`Directions already retired — do not propose again without new evidence: ${trajectory.rejected.join(' | ')}`)
  }
  if (trajectory.unresolved.length > 0) {
    lines.push(`Still unresolved: ${trajectory.unresolved.join(' | ')}`)
  }
  lines.push(`Rollback point: ${trajectory.rollbackPoint}`)
  return lines.join('\n')
}
