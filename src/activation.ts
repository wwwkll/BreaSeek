/**
 * Adaptive activation gate (2026-11 upgrade, PART 2).
 *
 * This module is the compatibility seam: it exposes the assessment the
 * orchestrator and the status tool have always used, while the actual scoring
 * lives in `complexity.ts` (seven dimensions, 0–21, two-stage). Keeping the seam
 * means the runtime's mode handling did not have to change with the scoring.
 */
import type { CogConfig } from './config.ts'
import { assessComplexity } from './complexity.ts'
import type { ComplexityAssessment, TaskLevel, TaskMode } from './complexity.ts'

export type { TaskLevel, TaskMode }

/** One scored dimension: 0 (absent) through 3 (dominant). */
export interface ActivationDimension {
  name: string
  score: number
  why: string
}

/** The gate's verdict for one goal. */
export interface ActivationAssessment {
  mode: TaskMode
  level: TaskLevel
  /** 0–21, or -1 when pinned by configuration. */
  score: number
  dimensions: ActivationDimension[]
  reason: string
  /** The full assessment, including promotion reasons. */
  complexity: ComplexityAssessment
}

/**
 * Assess how much orchestration a goal needs.
 *
 * A configured pin wins outright. Otherwise the six dimensions of the complexity
 * model decide, with structural promotion when dependencies and research make a
 * mid-score task behave like a full plan.
 * @param goal - the user's request text.
 * @param config - plugin configuration (carries the pin).
 * @returns the verdict.
 */
export function assessActivation(goal: string, config: CogConfig): ActivationAssessment {
  const complexity = assessComplexity(goal, config)
  return {
    mode: complexity.mode,
    level: complexity.level,
    score: complexity.score,
    dimensions: complexity.dimensions.map(dimension => ({
      name: dimension.name,
      score: dimension.score,
      why: dimension.why,
    })),
    reason: complexity.reason,
    complexity,
  }
}

/**
 * Whether a mode runs the chapter loop with re-planning.
 * @param mode - assessed mode.
 * @returns true for FULL only.
 */
export function runsChapterLoop(mode: TaskMode): boolean {
  return mode === 'FULL'
}

/**
 * Whether a mode plans at all.
 * @param mode - assessed mode.
 * @returns true for ASSISTED and FULL.
 */
export function plansAtAll(mode: TaskMode): boolean {
  return mode !== 'DIRECT'
}
