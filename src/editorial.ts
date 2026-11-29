/**
 * Final Editorial Pass (V2.0 PART 8).
 *
 * The review of the first benchmark found the same failure in all three
 * answers: corrections were appended where they were discovered but never
 * integrated, so the finished document contained contradictory numbers and
 * repeated arguments, and the reader had to adjudicate between versions.
 *
 * That is an architectural gap, not a model mood: chapters are append-only, so
 * "I was wrong earlier" can only become new text. This module adds the missing
 * closing step: before a turn may end, one review part is admitted whose job is
 * to repair the document in place.
 */
import type { PlanningTrajectory } from './trajectory.ts'

/** Findings a final review must act on. */
export interface EditorialFindings {
  conflicts: string[]
  repetitions: string[]
  unintegrated: string[]
}

/** The empty finding set. */
export function emptyFindings(): EditorialFindings {
  return { conflicts: [], repetitions: [], unintegrated: [] }
}

/**
 * Read editorial findings from an untrusted planner field.
 * @param raw - the `editorial` field.
 * @returns the findings, empty when absent.
 */
export function asFindings(raw: unknown): EditorialFindings {
  if (raw === null || typeof raw !== 'object') return emptyFindings()
  const record = raw as Record<string, unknown>
  const list = (value: unknown): string[] => Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => String(item).trim())
    : []
  return {
    conflicts: list(record.conflicts),
    repetitions: list(record.repetitions),
    unintegrated: list(record.unintegrated),
  }
}

/**
 * Whether any finding needs repair.
 * @param findings - the findings.
 * @returns true when at least one item was reported.
 */
export function hasFindings(findings: EditorialFindings): boolean {
  return findings.conflicts.length + findings.repetitions.length + findings.unintegrated.length > 0
}

/**
 * Whether the editorial pass still has to run for this turn.
 *
 * It runs at most once, and only for a multi-chapter answer: a single-part
 * answer cannot contradict itself, and a second pass over a repaired document
 * tends to invent repairs.
 * @param input - trajectory progress and whether the pass already ran.
 * @returns true when one review part should be admitted before finishing.
 */
export function needsEditorialPass(input: {
  trajectory: PlanningTrajectory
  alreadyRan: boolean
  completedChapters: number
}): boolean {
  if (input.alreadyRan) return false
  return input.completedChapters >= 2 && input.trajectory.completed.length >= 2
}

/**
 * Build the M1 brief for the review part.
 *
 * The instruction is deliberately "repair in place", not "write a summary":
 * a summary is what produced the unintegrated corrections in the first place.
 * @param findings - what the reviewer found, possibly empty.
 * @returns the chapter objective and avoidance list.
 */
export function editorialBrief(findings: EditorialFindings): { objective: string; avoid: string[] } {
  const parts: string[] = []
  if (findings.conflicts.length > 0) parts.push(`resolve contradictions: ${findings.conflicts.join('; ')}`)
  if (findings.repetitions.length > 0) parts.push(`merge repetitions: ${findings.repetitions.join('; ')}`)
  if (findings.unintegrated.length > 0) parts.push(`integrate corrections: ${findings.unintegrated.join('; ')}`)
  const objective = parts.length === 0
    ? 'State only a material correction if needed. Already streamed text cannot be replaced; do not rewrite or summarize the answer.'
    : `State only material corrections and their evidence: ${parts.join(' · ')}. Already streamed text cannot be replaced; do not rewrite the answer.`
  return {
    objective,
    avoid: [
      'adding new research or new sections',
      'restating the whole answer',
      'claiming to edit already streamed text in place; a necessary concise correction is allowed',
    ],
  }
}

/**
 * Render the findings for the reviewer's own checkpoint, so a later round can
 * see what was already asked for.
 * @param findings - the findings.
 * @returns a compact block, or '' when nothing was reported.
 */
export function renderFindings(findings: EditorialFindings): string {
  if (!hasFindings(findings)) return ''
  const lines: string[] = []
  if (findings.conflicts.length > 0) lines.push(`Conflicts: ${findings.conflicts.join(' | ')}`)
  if (findings.repetitions.length > 0) lines.push(`Repetitions: ${findings.repetitions.join(' | ')}`)
  if (findings.unintegrated.length > 0) lines.push(`Unintegrated corrections: ${findings.unintegrated.join(' | ')}`)
  return lines.join('\n')
}
