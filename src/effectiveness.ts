/**
 * Planning Effectiveness metrics (the four indicators requested on top of
 * TTFT, quality and token cost).
 *
 * These measure whether M2 behaves like a controller rather than an adviser,
 * which none of the older metrics could show: a turn could be fast, cheap and
 * fluent while the planner's decisions had no effect at all.
 *
 * - blueprintCompliance: did the chapter that ran actually carry a contract?
 * - replanningEffectiveness: after a replan, did the next chapter complete
 *   without immediately triggering another replan?
 * - scopeControl: did M1 run ahead into chapters the planner had not approved?
 * - convergenceAccuracy: did the turn close with the finalization gate
 *   satisfied, rather than by running out of budget?
 */

/** Which of the four effectiveness failures occurred, and how often. */
export interface EffectivenessCounters {
  /** Chapters admitted with a blueprint on them. */
  chaptersWithBlueprint: number
  /** Chapters admitted at all. */
  chaptersAdmitted: number
  /** Replans after which the following chapter completed without a new replan. */
  replansThatHeld: number
  /** Replans observed. */
  replans: number
  /** Detected M1 references to chapters the planner had not approved. */
  scopeViolations: number
  /** Turns closed with the finalization gate satisfied. */
  convergedCleanly: number
  /** Turns closed with a FINAL while the gate had blockers. */
  convergedDirty: number
}

/** The metric snapshot, with ratios already resolved. */
export interface EffectivenessReport {
  blueprintCompliance: number | null
  replanningEffectiveness: number | null
  scopeControl: number | null
  convergenceAccuracy: number | null
  raw: EffectivenessCounters
}

/**
 * Create zeroed counters.
 * @returns fresh counters.
 */
export function emptyEffectiveness(): EffectivenessCounters {
  return {
    chaptersWithBlueprint: 0,
    chaptersAdmitted: 0,
    replansThatHeld: 0,
    replans: 0,
    scopeViolations: 0,
    convergedCleanly: 0,
    convergedDirty: 0,
  }
}

/**
 * Record that a chapter was admitted.
 * @param counters - counters to update in place.
 * @param hasBlueprint - whether the chapter carried an execution contract.
 */
export function countAdmission(counters: EffectivenessCounters, hasBlueprint: boolean): void {
  counters.chaptersAdmitted += 1
  if (hasBlueprint) counters.chaptersWithBlueprint += 1
}

/**
 * Record a replanning decision and whether the plan then held.
 * @param counters - counters to update in place.
 * @param held - whether the following chapter completed without another replan.
 */
export function countReplan(counters: EffectivenessCounters, held: boolean): void {
  counters.replans += 1
  if (held) counters.replansThatHeld += 1
}

/**
 * Record a detected scope violation (M1 ran ahead into unapproved work).
 * @param counters - counters to update in place.
 * @param occurrences - how many were detected in this part.
 */
export function countScopeViolation(counters: EffectivenessCounters, occurrences: number): void {
  if (occurrences > 0) counters.scopeViolations += occurrences
}

/**
 * Record how the turn closed.
 * @param counters - counters to update in place.
 * @param clean - whether the finalization gate was satisfied.
 */
export function countConvergence(counters: EffectivenessCounters, clean: boolean): void {
  if (clean) counters.convergedCleanly += 1
  else counters.convergedDirty += 1
}

/**
 * Detect whether M1's text mentions chapters the planner had not approved.
 *
 * This is a heuristic and is reported as one: it counts references to chapter
 * titles that exist in the plan but are not the running one. A hit is evidence
 * of running ahead, not proof.
 * @param text - the part M1 just wrote.
 * @param futureTitles - titles of chapters that were not approved to run.
 * @returns how many unapproved titles were referenced.
 */
export function detectScopeViolations(text: string, futureTitles: readonly string[]): number {
  if (text === '' || futureTitles.length === 0) return 0
  let hits = 0
  for (const title of futureTitles) {
    const needle = title.trim()
    if (needle.length < 4) continue
    if (text.includes(needle)) hits += 1
  }
  return hits
}

/**
 * Resolve counters into the report's ratios. `null` means "not measurable yet"
 * rather than zero, so an unexercised metric never reads as a failure.
 * @param counters - accumulated counters.
 * @returns the report.
 */
export function reportEffectiveness(counters: EffectivenessCounters): EffectivenessReport {
  const ratio = (numerator: number, denominator: number): number | null =>
    denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 1000
  return {
    blueprintCompliance: ratio(counters.chaptersWithBlueprint, counters.chaptersAdmitted),
    replanningEffectiveness: ratio(counters.replansThatHeld, counters.replans),
    scopeControl: ratio(counters.chaptersAdmitted - counters.scopeViolations, counters.chaptersAdmitted),
    convergenceAccuracy: ratio(counters.convergedCleanly, counters.convergedCleanly + counters.convergedDirty),
    raw: { ...counters },
  }
}
