/** Objective cognitive length pressure, duplicate diagnostics and bounded reopening. */
import type { Chapter } from './plan.ts'

/** The behaviours M2 must actively suppress. Kept in one place so the prompt,
 * the checkpoint and the docs cannot drift apart. */
export const NEGATIVE_LIST = `Negative orchestration signals — never treat these as deeper cognition:
- circular exploration: switching DIVERGE/CONVERGE without new evidence or progress;
- semantic repetition: restating delivered information, arguments, recommendations or conclusions in different words;
- repeated task execution: new tasks that duplicate completed ones;
- unnecessary reopening: revisiting a resolved question without new evidence, a contradiction, or an unresolved required objective;
- unbounded scope expansion: discovering interesting topics the user did not ask for;
- repeated self-criticism: challenging the same conclusion without a new argument, constraint or evidence;
- artificial complexity inflation: raising complexity because more perspectives can be imagined;
- repeated synthesis: another complete answer after analysis and recommendations were delivered;
- planning for its own sake: planning tasks with no expected contribution;
- post-finalization execution: any task after terminal finalization.`

/** Inputs for convergence pressure. */
export interface PressureInput {
  /** Characters already shown to the user. */
  answerChars: number
  completedTasks?: number
  referenceTasks?: number
  referenceMs?: number
  complexity?: string
  highLatched?: boolean
  weights?: number[]
  thresholds?: number[][]
  /** Milliseconds since the turn started. */
  elapsedMs: number
  /** Required objectives already satisfied. */
  completedRequired?: number
  /** Required objectives identified so far. */
  totalRequired?: number
  /** 0–1 semantic repetition in recent output (see {@link repetitionScore}). */
  repetition?: number
  /** Consecutive checkpoints whose decisions changed nothing. */
  lowProgressStreak?: number
  /** Completed exploration cycles. */
  explorationCycles?: number
  /** Required objectives still open. */
  unresolvedRequired?: number
  /** Configured output budget, 0 when none. */
  outputBudget: number
  /** Fraction of runtime task/planner budget remaining, when known. */
  remainingBudget?: number
}

/** The pressure estimate. */
export interface Pressure {
  /** Uncapped length-pressure points; 100 is not a ceiling. */
  score: number
  band: 'low' | 'medium' | 'high'
  signals: string[]
  /** What M2 is told for this band. */
  instruction: string
}

/**
 * Whether the pressure band forbids new independent research or searches.
 *
 * HIGH bans new divergent or independent work including renames: M2 may edit,
 * cancel with reasons, narrow, convert or consolidate from existing knowledge,
 * but must not open a new research task or web search. This helper keeps the
 * rule in one place so the prompt text, the checkpoint and the runtime gate
 * cannot drift apart.
 * @param pressure - the current estimate, when known.
 * @returns true when independent work is forbidden.
 */
export function bansIndependentWork(pressure: Pressure | undefined): boolean {
  return pressure?.band === 'high'
}

/**
 * Whether a chapter strategy counts as new independent work under HIGH.
 *
 * Convergence work (CONVERGE/FINALIZE/SUMMARIZE/REVIEW) and evidence-free
 * consolidation from existing material stay allowed; independent exploration
 * (RESEARCH/EXPLORE/DEEPEN/CHALLENGE/VERIFY opening new ground) does not.
 * Relabelling the strategy or direction does not escape the ban: the caller
 * checks the convergence-task predicate, not the label alone.
 * @param strategy - the proposed chapter strategy.
 * @returns true when HIGH forbids admitting it as new work.
 */
export function isIndependentWork(strategy: string): boolean {
  return ['RESEARCH', 'EXPLORE', 'DEEPEN', 'CHALLENGE', 'VERIFY'].includes(strategy)
}

/** One objective formula; quality, repetition, coverage and resource limits are independent. */
export function convergencePressure(input: PressureInput): Pressure {
  const reference = input.outputBudget > 0 ? input.outputBudget : 20000
  const weights = input.weights ?? [85, 10, 5]
  const level = input.complexity === 'L3' ? 2 : input.complexity === 'L2' ? 1 : 0
  const [medium, high] = (input.thresholds ?? [[40, 65], [50, 75], [60, 85]])[level]
  const score = weights[0] * input.answerChars / reference
    + weights[1] * Math.min((input.completedTasks ?? 0) / (input.referenceTasks ?? 8), 1)
    + weights[2] * Math.min(input.elapsedMs / (input.referenceMs ?? 240000), 1)
  const band: Pressure['band'] = input.highLatched || score >= high ? 'high' : score >= medium ? 'medium' : 'low'
  const signals = [`visible characters ${input.answerChars}/${reference}`, `completed tasks ${input.completedTasks ?? 0}/${input.referenceTasks ?? 8}`,
    `elapsed ${Math.round(input.elapsedMs / 1000)}s; complexity ${input.complexity ?? 'L1'}; thresholds ${medium}/${high}`]
  const instruction = band === 'high'
    ? 'Cognitive length pressure HIGH: stop new divergent or independent research. Cancel obsolete tasks with reasons, narrow or convert existing tasks, adjust dependencies, and create necessary CONVERGE/FINALIZE tasks based on existing knowledge. Deliver missing core judgments and recommendations. New synthesis conclusions are allowed; new independent exploration and searches are not. Never mark unfinished objectives completed. Then request FINAL.'
    : band === 'medium'
      ? 'Cognitive length pressure MEDIUM: actively compress remaining plans, reduce new exploration, prioritize unanswered core objectives and integrate existing findings toward final delivery. Tasks remain editable and executable.'
      : 'Cognitive length pressure LOW: pursue useful research and synthesis within the reference delivery scale.'
  return { score, band, signals, instruction }

}

/**
 * Semantic-ish repetition estimate between the newest output and what was
 * already delivered.
 *
 * Exact matching misses paraphrased repetition, but a shingle overlap catches
 * the common case (the same sentences rephrased slightly) at negligible cost.
 * @param answerSoFar - the full answer before the newest segment.
 * @param newest - the newest segment.
 * @param shingleSize - shingle length in characters.
 * @returns 0–1, the share of the newest segment's shingles that already existed.
 */
export function repetitionScore(answerSoFar: string, newest: string, shingleSize = 12): number {
  const newer = shingles(newest, shingleSize)
  if (newer.size === 0) return 0
  const older = shingles(answerSoFar, shingleSize)
  if (older.size === 0) return 0
  let repeated = 0
  for (const shingle of newer) if (older.has(shingle)) repeated += 1
  return Math.min(1, repeated / newer.size)
}

function shingles(text: string, size: number): Set<string> {
  const normalized = text.toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, '').trim()
  const set = new Set<string>()
  if (normalized.length < size) return set
  for (let index = 0; index + size <= normalized.length; index += 1) {
    set.add(normalized.slice(index, index + size))
  }
  return set
}

/**
 * Deterministic duplicate check for a proposed task objective.
 * @param objective - the proposed objective.
 * @param chapters - the current queue.
 * @param threshold - 0–1 word-overlap threshold.
 * @returns the id of the completed task it duplicates, or undefined.
 */
export function duplicatesCompleted(objective: string, chapters: readonly Chapter[], threshold = 0.75): string | undefined {
  const words = tokens(objective)
  if (words.size === 0) return undefined
  for (const chapter of chapters) {
    if (chapter.status !== 'COMPLETED') continue
    const other = tokens(chapter.objective)
    if (other.size === 0) continue
    let shared = 0
    for (const word of words) if (other.has(word)) shared += 1
    if (shared / Math.max(words.size, other.size) >= threshold) return chapter.id
  }
  return undefined
}

function tokens(text: string): Set<string> {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
  const words = new Set<string>()
  for (const word of normalized.split(/\s+/)) {
    if (word.length >= 2) words.add(word)
  }
  // Chinese has no spaces: add character bigrams so overlap is meaningful.
  const compact = normalized.replace(/\s+/g, '')
  for (let index = 0; index + 2 <= compact.length; index += 1) words.add(compact.slice(index, index + 2))
  return words
}

/**
 * Bounded, issue-keyed reopening budget.
 *
 * "At most one targeted reopening of the same unresolved issue" is a runtime
 * rule, not a prompt suggestion: the second request for the same issue is
 * refused with the reason recorded.
 */
export class ReopeningBudget {
  private readonly used = new Map<string, number>()
  private readonly limit: number
  private readonly globalLimit: number
  private total = 0

  /**
   * @param limit - per-issue allowance.
   * @param globalLimit - total allowance for the turn.
   */
  constructor(limit = 1, globalLimit = 3) {
    this.limit = limit
    this.globalLimit = globalLimit
  }

  /**
   * Ask to reopen one issue.
   * @param issueId - stable, normalised issue identity.
   * @param evidence - the new evidence that justifies it.
   * @returns whether the reopening is allowed.
   */
  request(issueId: string, evidence: string): { allowed: boolean; why: string } {
    const key = issueId.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, '')
    if (key === '') return { allowed: false, why: 'no issue identity supplied' }
    const count = this.used.get(key) ?? 0
    if (evidence.trim() === '') return { allowed: false, why: 'no new evidence supplied for reopening' }
    if (count >= this.limit) return { allowed: false, why: `issue "${issueId}" already reopened ${count} time(s)` }
    if (this.total >= this.globalLimit) return { allowed: false, why: `turn reopening budget exhausted (${this.globalLimit})` }
    this.used.set(key, count + 1)
    this.total += 1
    return { allowed: true, why: `reopening ${count + 1}/${this.limit} for "${issueId}"` }
  }

  /** Snapshot for the trace. */
  snapshot(): { used: Record<string, number>; total: number; limit: number; globalLimit: number } {
    return { used: Object.fromEntries(this.used), total: this.total, limit: this.limit, globalLimit: this.globalLimit }
  }
}

/**
 * Build the final-synthesis instruction.
 *
 * Final synthesis integrates and delivers; it never regenerates. When the
 * answer is already complete, the honest instruction is to stop rather than
 * produce a second summary or restate the delivery.
 * @param input - what is still needed.
 * @returns the instruction text for M1.
 */
export function finalSynthesisInstruction(input: {
  unresolvedRequired: string[]
  tradeoffsOpen: boolean
  correctionsOpen: boolean
  uncertaintiesOpen: boolean
}): string {
  const parts = ['Deliver the answer by integrating what is already established: state the judgment or recommendation the reader can act on, the decisive grounds for it, the first action to take, how to verify it, and the conditions that would change it.']
  if (input.unresolvedRequired.length > 0) {
    parts.push(`Only these required objectives are still open: ${input.unresolvedRequired.join(' | ')}. Address them; do not re-argue what is closed.`)
  } else {
    parts.push('No required objective is open.')
  }
  parts.push('Do not repeat tables, case studies, implementation plans or arguments that were already delivered. Do not restate the whole answer. Compare the live options and decide: recommend, defer, or reject each with a reason; recommending everything is not a decision.')
  if (input.tradeoffsOpen) parts.push('State only the trade-off that the recommendation still hinges on.')
  if (input.correctionsOpen) parts.push('Append only the necessary correction, explain what changed and why; already streamed text cannot be replaced.')
  if (input.uncertaintiesOpen) parts.push('Name the remaining uncertainty explicitly.')
  parts.push('If a validation changed nothing, say so in one sentence; do not write a validation report. If it changed the recommendation, state exactly what changed and why.')
  parts.push('If the answer is already complete and coherent, stop without adding a summary or delivering the same judgment twice.')
  return parts.join('\n')
}

/** Count rendered text; code and link labels count, hidden link destinations do not. */
export function visibleBodyChars(markdown: string): number {
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g)
  const visible = parts.map((part, index) => index % 2 ? part.replace(/^(?:`{3,}|~{3,})[^\n]*\n/, '').replace(/\n(?:`{3,}|~{3,})$/, '').replace(/^`|`$/g, '') : part
    .replace(/^ {0,3}\[[^\]]+\]:[^\n]*(?:\n|$)/gm, '')
    .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^)]*\))*(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<https?:\/\/[^>]+>/g, match => match.slice(1, -1))
    .replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '')
    .replace(/^[ \t]{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+)/gm, '')
    .replace(/^[ \t]*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?[ \t]*$/gm, '')
    .replace(/[*_~]/g, '')).join('')
  return Array.from(visible.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')).length
}
