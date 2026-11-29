/**
 * Global Plan and planning depth (V2.0 PART 5 and §6.1).
 *
 * The Global Plan is the task-level framework: objective, deliverable, chosen
 * workflows, required dimensions, convergence conditions. It is deliberately
 * separate from the chapter list — chapters are the execution order, the global
 * plan is why that order exists.
 *
 * Planning depth is a four-step scale. Depth is not derived from chapter count:
 * a deep task can be short, and a shallow one can be long.
 */

/** Planning depth (V2.0 §5.1). */
export type PlanningLevel = 'L0' | 'L1' | 'L2' | 'L3'

/** The task-level framework. */
export interface GlobalPlan {
  objective: string
  deliverable: string
  workflows: string[]
  requiredDimensions: string[]
  convergenceConditions: string[]
  /** Plan version this framework was last revised at. */
  version: number
}

/** Every recognised planning level, in depth order. */
export const PLANNING_LEVELS: readonly PlanningLevel[] = ['L0', 'L1', 'L2', 'L3']

/**
 * Coerce an untrusted planning level.
 * @param value - untrusted value.
 * @param fallback - level to use when the value is unknown.
 * @returns a known level.
 */
export function asPlanningLevel(value: unknown, fallback: PlanningLevel): PlanningLevel {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return (PLANNING_LEVELS as readonly string[]).includes(upper) ? upper as PlanningLevel : fallback
}

/**
 * The level implied by an activation mode, used when the planner omits one.
 * @param mode - activation mode.
 * @returns the default depth.
 */
export function levelForMode(mode: 'DIRECT' | 'ASSISTED' | 'FULL'): PlanningLevel {
  if (mode === 'DIRECT') return 'L0'
  return mode === 'ASSISTED' ? 'L1' : 'L2'
}

/**
 * Whether a level runs the chapter loop with a planning gate.
 * @param level - planning depth.
 * @returns true for L2 and L3.
 */
export function isDeep(level: PlanningLevel): boolean {
  return level === 'L2' || level === 'L3'
}

/**
 * Read a global plan from an untrusted decision object.
 * @param raw - the `global_plan` field, as sent by the planner.
 * @param version - current plan version.
 * @returns the plan, or undefined when the field is absent or empty.
 */
export function asGlobalPlan(raw: unknown, version: number): GlobalPlan | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const list = (value: unknown): string[] => Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => String(item).trim())
    : []
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const plan: GlobalPlan = {
    objective: text(record.objective),
    deliverable: text(record.deliverable),
    workflows: list(record.workflows),
    requiredDimensions: list(record.required_dimensions ?? record.requiredDimensions ?? record.dimensions),
    convergenceConditions: list(record.convergence_conditions ?? record.convergenceConditions),
    version,
  }
  const empty = plan.objective === ''
    && plan.deliverable === ''
    && plan.workflows.length === 0
    && plan.requiredDimensions.length === 0
    && plan.convergenceConditions.length === 0
  return empty ? undefined : plan
}

/**
 * Render the global plan for a checkpoint. Short: it is context, not content.
 * @param plan - the plan to render.
 * @returns the rendered block, or '' when there is no plan.
 */
export function renderGlobalPlan(plan: GlobalPlan | undefined): string {
  if (plan === undefined) return ''
  const lines: string[] = []
  if (plan.objective !== '') lines.push(`Objective: ${plan.objective}`)
  if (plan.deliverable !== '') lines.push(`Deliverable: ${plan.deliverable}`)
  if (plan.workflows.length > 0) lines.push(`Workflows: ${plan.workflows.join(' + ')}`)
  if (plan.requiredDimensions.length > 0) lines.push(`Must cover: ${plan.requiredDimensions.join(' | ')}`)
  if (plan.convergenceConditions.length > 0) lines.push(`Can close only when: ${plan.convergenceConditions.join(' | ')}`)
  return lines.length === 0 ? '' : lines.join('\n')
}

/**
 * Compare two global plans to decide whether a revision is meaningful.
 * @param a - previous plan, if any.
 * @param b - candidate plan, if any.
 * @returns whether the framework changed in a way worth versioning.
 */
export function globalPlanChanged(a: GlobalPlan | undefined, b: GlobalPlan | undefined): boolean {
  if (a === undefined || b === undefined) return a !== b
  return a.objective !== b.objective
    || a.deliverable !== b.deliverable
    || a.workflows.join('|') !== b.workflows.join('|')
    || a.requiredDimensions.join('|') !== b.requiredDimensions.join('|')
    || a.convergenceConditions.join('|') !== b.convergenceConditions.join('|')
}
