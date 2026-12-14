/**
 * Cognitive direction (2026-11 upgrade, supplement PART 1).
 *
 * Direction is independent of complexity: a complex task can be convergent, a
 * simple one can need a short divergence. The three primary modes describe what
 * kind of cognitive move a phase or task makes, not how hard the task is.
 *
 * - DIVERGE: expand the information and solution space. Two forms — external
 *   (search, cases, sources, constraints) and internal (alternative readings,
 *   candidate solutions, recombinations, new hypotheses).
 * - EXTRACT: mine the acquired material: patterns, differences, contradictions,
 *   relationships, unmet needs, transferable principles, new hypotheses.
 * - CONVERGE: evaluate, filter, compare, validate, prioritize, synthesize.
 *
 * The labels are internal: M1 receives the behaviour, never the label.
 */
import type { Chapter } from './plan.ts'

/** One cognitive move a phase or task makes. */
export type CognitiveDirection = 'DIVERGE' | 'EXTRACT' | 'CONVERGE' | 'FINALIZE'

/** Every direction, in arc order. */
export const DIRECTIONS: readonly CognitiveDirection[] = ['DIVERGE', 'EXTRACT', 'CONVERGE', 'FINALIZE']

/**
 * Coerce an untrusted direction, keeping "unknown" distinguishable from a real
 * value.
 *
 * Parsing needs this three-way result: a planner that sent an empty or
 * misspelled direction must not overwrite a valid direction already stored on
 * the task, while a task that genuinely omitted the field still needs the
 * caller's fallback.
 * @param value - untrusted value.
 * @returns the known direction, or undefined when the value is empty/unknown.
 */
export function coerceDirection(value: unknown): CognitiveDirection | undefined {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (upper === 'DIVERGE' || upper === 'EXTRACT' || upper === 'CONVERGE' || upper === 'FINALIZE') return upper
  // Common synonyms a planner reaches for.
  if (upper === 'EXPLORE' || upper === 'RESEARCH' || upper === 'EXPAND') return 'DIVERGE'
  if (upper === 'SYNTHESIZE' || upper === 'SYNTHESIS' || upper === 'FINAL') return 'FINALIZE'
  if (upper === 'ANALYZE' || upper === 'MINE' || upper === 'EXTRACTION') return 'EXTRACT'
  return undefined
}

/**
 * Coerce an untrusted direction.
 * @param value - untrusted value.
 * @param fallback - value to use when unknown.
 * @returns a known direction.
 */
export function asDirection(value: unknown, fallback: CognitiveDirection = 'CONVERGE'): CognitiveDirection {
  return coerceDirection(value) ?? fallback
}

/**
 * Direction words that planners put in the `direction` slot when they mean the
 * reader-facing expression intent `DELIVERY` (handoff §3.1). `DELIVERY` is not a
 * cognitive direction and must never enter {@link CognitiveDirection}; the
 * parser recovers it into `expression_intent` instead of silently converging.
 * @param value - untrusted direction value.
 * @returns true when the value is a delivery-intent word.
 */
export function isDeliveryDirectionWord(value: unknown): boolean {
  const upper = typeof value === 'string' ? value.trim().toUpperCase().replace(/[\s-]+/gu, '_') : ''
  return upper === 'DELIVERY' || upper === 'DELIVER' || upper === 'FINAL_DELIVERY' || upper === 'DELIVER_FINAL'
}

/**
 * Whether a transition is allowed.
 *
 * Every direction may move to any other except a direct FINALIZE from DIVERGE
 * without passing through evaluation: the specs allow CONVERGE→FINALIZE,
 * DIVERGE→EXTRACT, EXTRACT→CONVERGE, and reopening CONVERGE→DIVERGE/EXTRACT.
 * A plain DIVERGE→FINALIZE would skip evaluation, so it is rejected.
 * @param from - previous direction.
 * @param to - next direction.
 * @returns whether the transition is permitted.
 */
export function transitionAllowed(from: CognitiveDirection, to: CognitiveDirection): boolean {
  if (from === to) return true
  if (from === 'DIVERGE' && to === 'FINALIZE') return false
  return true
}

/**
 * Render the execution instruction for a task's direction.
 *
 * This is what M1 sees; the word DIVERGE/EXTRACT/CONVERGE never appears in the
 * instruction text, so it cannot leak into the user-visible answer.
 * @param direction - the task's cognitive move.
 * @returns one compact paragraph.
 */
export function directionGuidance(direction: CognitiveDirection): string {
  switch (direction) {
    case 'DIVERGE':
      return 'This part expands the space: obtain missing evidence and discover relevant perspectives, alternatives or connections. Keep hypotheses distinct from facts; do not choose a verdict prematurely.'
    case 'EXTRACT':
      return 'Mine the findings for patterns, contradictions, relationships, unmet needs and opportunities that matter to the user. Separate supported insights from hypotheses; identify material evidence gaps.'
    case 'CONVERGE':
      return 'Evaluate relevant alternatives and load-bearing evidence, weigh trade-offs and recommend when requested. Check significant counterarguments only where they change the judgment.'
    case 'FINALIZE':
      return 'Integrate established findings, material trade-offs and remaining uncertainty. Do not regenerate delivered content; stop if the answer is complete.'
  }
}

/**
 * Whether a chapter's direction is a reopening of a settled question.
 * @param chapter - the task.
 * @returns true when it moves from convergent work back to exploration.
 */
export function isReopening(chapter: Chapter): boolean {
  return chapter.direction === 'DIVERGE' || chapter.direction === 'EXTRACT'
}

/**
 * Render the strategic phase's direction line for the planner.
 * @param direction - phase direction.
 * @returns a short label, safe for the planner (never shown to the user).
 */
export function renderDirection(direction: CognitiveDirection | undefined): string {
  return direction === undefined ? '' : `direction: ${direction}`
}
