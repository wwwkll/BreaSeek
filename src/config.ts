/** Plugin configuration: the Loader row schema plus manual validation. */

export type StrategyName =
  | 'RESEARCH'
  | 'EXPLORE'
  | 'ANALYZE'
  | 'DEEPEN'
  | 'SUMMARIZE'
  | 'CHALLENGE'
  | 'CONVERGE'
  | 'VERIFY'
  | 'REVIEW'
  | 'FINALIZE'

/** Validated, default-complete plugin configuration. */
export interface CogConfig {
  /** Master switch. When false the plugin registers nothing observable. */
  enabled: boolean
  /** Skip sessions driven by a subagent provider (delegated children). */
  skipSubagents: boolean
  /** Session model route override for M1. Empty values keep the session selection. */
  m1Provider: string
  m1Model: string
  /** Enable reasoning for the first (opening) stage only. Later stages use the same route without it. */
  m1FirstStageThinking: boolean
  /**
   * Explicit reasoning effort for M1. Default empty: the plugin leaves DSH's own
   * model selection alone, which is what the user asked for. Turning thinking
   * off is DSH's setting (`agent-default-model`), not a plugin decision.
   */
  m1ReasoningEffort: string
  /** M2 route. Empty values reuse the M1 route. */
  m2Provider: string
  m2Model: string
  /** Explicit M2 reasoning effort id. Default `off`: V2.0 PART 15.2 keeps M2 thinking disabled. */
  m2ReasoningEffort: string  /** Deprecated output cap; ignored even when a legacy config sets it. */
  m2MaxTokens: number  /** Sampling temperature for M2; higher keeps planning open and creative. */
  m2Temperature: number
  /**
   * Dead-request guard for one M2 request, not a cadence limit. M2 runs off the
   * critical path (the gate bounds its own wait), so this only reclaims a call
   * that will never answer. Keep it well above a real planner latency: a tight
   * value silently cancels useful planning and the provider reports the abort as
   * a generic "Request was aborted".
   */
  m2TimeoutMs: number
  /**
   * Fast routing classification: before planning, a tiny M2 call decides the
   * mode/level semantically. The local keyword score is only a prior and a
   * fallback. Confident editing/trivial goals skip it; everything else is
   * classified. Disable to fall back to pure local scoring.
   */
  fastClassify: boolean
  /** Dead-request guard for the fast classification call; tight, since it is tiny. */
  classifyTimeoutMs: number
  /** Recent finished turns included in M2's context (default 5). */
  contextTurns: number
  /** New M1 output tokens that wake M2 during one chapter. */
  wakeThresholdTokens: number
  /**
   * Soft wait bound for the Planning Gate before a fallback decision is used.
   *
   * M2 is asynchronous: M1 streams the opening part while the plan is being
   * prepared, and this is how long the next part may wait for that plan. It is
   * an upper bound, not a fixed pause — a plan that arrives in 6 s starts the
   * next part in 6 s. It must still exceed real planning latency by a wide
   * margin (observed p50 ≈ 6 s, p90 ≈ 11 s, max ≈ 19 s, and a slow provider can
   * be far worse), because a gate that times out falls back to a derived plan,
   * which silently turns the turn back into an ordinary single-model answer.
   */
  gateTimeoutMs: number
  /** Upper bound on chapters executed in one turn. */
  maxChapters: number
  /** Upper bound on M2 planning requests in one turn. */
  maxPlanRounds: number
  /** Dynamic resource scheduling: adapt wake cadence and planning depth to observed value. */
  dynamicResourceScheduling: boolean
  /** Minimum characters of M2 output worth showing in debug logs. */
  debug: boolean
  /** System prompt override for M2; empty uses the built-in planner prompt. */
  m2SystemPrompt: string
  /** Write an append-only JSONL trace per session (acceptance experiments). */
  trace: boolean
  /** Trace directory; empty uses `<plugin>/traces`. */
  traceDir: string
  /**
   * Days to retain trace files; 0 keeps them forever. Cleanup runs when the
   * tracer starts and only removes `.jsonl` files older than the cutoff.
   */
  traceRetentionDays: number
  /**
   * Collaboration mode: `cog` is the asynchronous orchestrator; `serial` is the
   * plan-then-execute control condition (experiment Group C); `off` leaves the
   * session to the plain single model (experiment Group A).
   */
  mode: 'cog' | 'serial' | 'off'
  /** Ablation: skip mid-chapter checkpoint wake-ups. */
  wake: boolean
  /** Ablation: allow more than one planned part (disabling yields single-part turns). */
  multiStep: boolean
  /** Ablation: re-send the full answer text to M2 instead of deltas and tails (context isolation off). */
  isolateContext: boolean
  /** Ablation: use the runtime's creative planning; when false, M2 returns a fixed outline. */
  creativePlan: boolean
  /**
   * Experiment switch: orchestrate every eligible session without the composer
   * toggle. Used to run quality experiments inside delegated sessions, where no
   * user can press a button. Never enable it for normal use.
   */
  alwaysOn: boolean
  /**
   * Activation policy (V2.0 PART 3). `auto` scores each turn and picks
   * DIRECT / ASSISTED / FULL; any explicit mode pins every turn to it.
   */
  activation: 'auto' | 'direct' | 'assisted' | 'full'
  /**
   * Detailed diagnostic capture (2026-11 upgrade, PART 3): complete raw M2
   * responses, the messages actually sent to M2, injected M1 instructions and
   * the final answer of each turn. Local JSONL only; never sent to a model.
   */
  diagnosticTrace: boolean
  /**
   * Legacy compatibility field. v3.3 retains full diagnostic M2 inputs and
   * outputs (with credential redaction), rather than silently truncating them.
   */
  diagnosticMaxChars: number
  /**
   * Supplemental tasks allowed per turn. A material completion gap may insert
   * one targeted task; this bound stops recursive refinement.
   */
  maxSupplementalTasks: number
  /**
   * Legacy opt-in: the switch forces at least ASSISTED. Default false preserves
   * adaptive routing, so simple tasks use DIRECT even with the switch enabled.
   *
   * The auto gate may legitimately answer a simple question with one model
   * (DIRECT). That is invisible next to a switch the user has just turned on:
   * from outside, "the gate chose DIRECT" and "the plugin never ran" look the
   * same — and the turn then even received the opening-only instruction without
   * a chapter loop. With this on a turn the switch covers is never DIRECT. Turn
   * it off to study the raw gate under the switch.
   *
   * It never turns a turn into FULL: that is what `activation: full` is for.
   * Turning the switch on must not silently buy the most expensive mode.
   */
  switchForcesOrchestration: boolean
  /**
   * Admit an already-approved chapter without waiting for a fresh planner
   * call. The planner still reassesses in the background and may rewrite the
   * chapters that have not started; it is simply no longer a synchronous
   * barrier at every chapter boundary.
   */
  admitWithoutPlanner: boolean
  /**
   * Bounded head start for a planner that is already running when an approved
   * chapter is ready. The chapter is admitted after this delay regardless, so
   * this is a coalescing window, not a gate: keep it far below a real planner
   * latency.
   */
  gateFastPathMs: number
  /** Compatibility horizon: tasks beyond it stay represented, never truncated. */
  bootstrapTaskCap: number
  /** Deprecated compatibility option; incremental takeover no longer refuses long DIRECT output. */
  directEscalateMaxChars: number
  /** Enable unified cognitive length pressure enforcement (legacy configuration key). */
  lengthGuardEnabled: boolean
  pressureReferenceTasks: number
  pressureReferenceMs: number
  pressureLengthWeight: number
  pressureTaskWeight: number
  pressureTimeWeight: number
  pressureL1Medium: number
  pressureL1High: number
  pressureL2Medium: number
  pressureL2High: number
  pressureL3Medium: number
  pressureL3High: number
  /** Stable per-turn reference visible body length C0; complexity changes thresholds only. */
  answerBudgetChars: number  /** Maximum valid requests taken from one M2 search batch. */
  searchBatchLimit: number
  /** Controlled parallelism for one search batch (1 = sequential). */
  searchConcurrency: number
  /** Legacy output-budget compatibility key; ignored. */
  initialPlanBudget: number
  /** Legacy output-budget compatibility key; ignored. */
  chapterPlanBudget: number
  /** Legacy output-budget compatibility key; ignored. */
  checkpointBudget: number
  /** Legacy output-budget compatibility key; ignored. */
  lookaheadBudget: number
  /** Legacy output-budget compatibility key; ignored. */
  replanBudget: number
  /** Legacy output-budget compatibility key; ignored. */
  finalizeBudget: number
  /**
   * Safety backstop on one chapter's visible output. 0 disables it. This is not
   * a completion policy: it exists so a runaway part cannot consume the whole
   * turn, and hitting it is recorded as a scope event, not as "done".
   */
  maxChapterOutputTokens: number
  /** Run one Final Editorial Pass before a multi-chapter answer may close. */
  editorialPass: boolean
  /** Refuse a FINAL while a finalization condition is still unmet (bounded). */
  convergenceGate: boolean
  /** Enforce evidence requirements; only explicit M2 requests may originate formal web_search. */
  enforceResearch: boolean
}

/**
 * Loader config schema.
 *
 * This is a Standard Schema (`~standard.validate`), which is the contract the
 * Cordis loader actually calls. A workspace plugin cannot resolve the
 * schemastery package, so it cannot expose a schemastery form; the row config
 * in `cordis.patch.yml` is therefore the settings surface, and every field is
 * validated here at activation with a readable error.
 */
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'cog-1',
    validate(value: unknown): { value: CogConfig } | { issues: { message: string }[] } {
      try {
        if (value !== undefined && value !== null && typeof value !== 'object') {
          throw new Error('COG-1 config: the row config must be a mapping')
        }
        return { value: resolveConfig((value ?? {}) as Partial<CogConfig>) }
      } catch (error) {
        return { issues: [{ message: String((error as Error)?.message ?? error) }] }
      }
    },
  },
}

function intInRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`COG-1 config: ${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

/**
 * Validate and detach one row configuration.
 * @param raw - untrusted row config.
 * @returns default-complete configuration.
 */
export function resolveConfig(raw: Partial<CogConfig> = {}): CogConfig {
  const value = raw as CogConfig
  const base = {
    enabled: true,
    skipSubagents: true,
    m1Provider: '',
    m1Model: '',
    m1FirstStageThinking: false,
    m1ReasoningEffort: '',
    m2Provider: '',
    m2Model: '',
    m2ReasoningEffort: 'off',
    m2MaxTokens: 0,
    m2Temperature: 0.8,
    m2TimeoutMs: 180000,
    fastClassify: true,
    classifyTimeoutMs: 5000,
    contextTurns: 5,
    wakeThresholdTokens: 500,
    gateTimeoutMs: 60000,
    maxChapters: 12,
    maxPlanRounds: 30,
    dynamicResourceScheduling: true,
    debug: false,
    m2SystemPrompt: '',
    trace: false,
    traceDir: '',
    traceRetentionDays: 7,
    mode: 'cog',
    wake: true,
    multiStep: true,
    isolateContext: true,
    creativePlan: true,
    alwaysOn: false,
    activation: 'auto',
    switchForcesOrchestration: false,
    admitWithoutPlanner: true,
    gateFastPathMs: 400,
    bootstrapTaskCap: 2,
    directEscalateMaxChars: 400,
    lengthGuardEnabled: true,
    answerBudgetChars: 20000,
    pressureReferenceTasks: 8, pressureReferenceMs: 240000,
    pressureLengthWeight: 85, pressureTaskWeight: 10, pressureTimeWeight: 5,
    pressureL1Medium: 40, pressureL1High: 65,
    pressureL2Medium: 50, pressureL2High: 75,
    pressureL3Medium: 60, pressureL3High: 85,
    searchBatchLimit: 8,
    searchConcurrency: 3,
    initialPlanBudget: 0,
    chapterPlanBudget: 0,
    checkpointBudget: 0,
    lookaheadBudget: 0,
    replanBudget: 0,
    finalizeBudget: 0,
    maxChapterOutputTokens: 0,
    maxSupplementalTasks: 2,
    diagnosticTrace: true,
    diagnosticMaxChars: 20000,
    editorialPass: true,
    convergenceGate: true,
    enforceResearch: true,
  } satisfies CogConfig
  const merged: CogConfig = { ...base }
  for (const key of Object.keys(base) as (keyof CogConfig)[]) {
    if (value[key] !== undefined) (merged as any)[key] = value[key]
  }
  // There is deliberately no plugin-side M2 request-length limit. The retired
  // `m2ContextTokenBudget` key may still appear in old row configs; because the
  // merge above copies only known keys, it is ignored at this loading boundary
  // and never reaches the effective configuration or its validation. Do not
  // reintroduce it as a larger constant, a hidden cap or a window percentage:
  // request length is owned by the routed model and DSH, and an overflow is
  // recovered only from a verifiable model rejection.
  merged.m2MaxTokens = intInRange('m2MaxTokens', merged.m2MaxTokens, 0, 200000)
  merged.m2TimeoutMs = intInRange('m2TimeoutMs', merged.m2TimeoutMs, 1000, 1800000)
  merged.classifyTimeoutMs = intInRange('classifyTimeoutMs', merged.classifyTimeoutMs, 500, 60000)
  merged.contextTurns = intInRange('contextTurns', merged.contextTurns, 0, 50)
  merged.wakeThresholdTokens = intInRange('wakeThresholdTokens', merged.wakeThresholdTokens, 50, 20000)
  merged.gateTimeoutMs = intInRange('gateTimeoutMs', merged.gateTimeoutMs, 200, 60000)
  merged.maxChapters = intInRange('maxChapters', merged.maxChapters, 1, 64)
  merged.maxPlanRounds = intInRange('maxPlanRounds', merged.maxPlanRounds, 1, 200)
  merged.gateFastPathMs = intInRange('gateFastPathMs', merged.gateFastPathMs, 0, 5000)
  merged.pressureReferenceTasks = intInRange('pressureReferenceTasks', merged.pressureReferenceTasks, 1, 1000)
  merged.pressureReferenceMs = intInRange('pressureReferenceMs', merged.pressureReferenceMs, 1000, 86400000)
  for (const key of ['pressureLengthWeight', 'pressureTaskWeight', 'pressureTimeWeight', 'pressureL1Medium', 'pressureL1High', 'pressureL2Medium', 'pressureL2High', 'pressureL3Medium', 'pressureL3High'] as const) merged[key] = intInRange(key, merged[key], 1, 1000)
  for (const level of ['L1', 'L2', 'L3'] as const) {
    if (merged[`pressure${level}Medium`] >= merged[`pressure${level}High`]) throw new Error('Pressure thresholds must increase')
    if (merged.pressureTaskWeight + merged.pressureTimeWeight >= merged[`pressure${level}Medium`]) throw new Error('Task/time alone must not trigger convergence')
  }
  merged.answerBudgetChars = intInRange('answerBudgetChars', merged.answerBudgetChars, 2000, 200000)
  merged.searchBatchLimit = intInRange('searchBatchLimit', merged.searchBatchLimit, 1, 20)
  merged.searchConcurrency = intInRange('searchConcurrency', merged.searchConcurrency, 1, 8)
  for (const key of ['bootstrapTaskCap', 'directEscalateMaxChars', 'initialPlanBudget', 'chapterPlanBudget', 'checkpointBudget', 'lookaheadBudget', 'replanBudget', 'finalizeBudget'] as const) {
    merged[key] = intInRange(key, merged[key], 0, 200000)
  }
  merged.maxChapterOutputTokens = intInRange('maxChapterOutputTokens', merged.maxChapterOutputTokens, 0, 200000)
  merged.maxSupplementalTasks = intInRange('maxSupplementalTasks', merged.maxSupplementalTasks, 0, 8)
  // Retain legacy keys for loading old configurations, never a plugin LLM cap.
  for (const key of ['m2MaxTokens', 'initialPlanBudget', 'chapterPlanBudget', 'checkpointBudget', 'lookaheadBudget', 'replanBudget', 'finalizeBudget'] as const) merged[key] = 0
  merged.diagnosticMaxChars = intInRange('diagnosticMaxChars', merged.diagnosticMaxChars, 0, 2000000)
  merged.traceRetentionDays = intInRange('traceRetentionDays', merged.traceRetentionDays, 0, 3650)
  if (merged.mode !== 'cog' && merged.mode !== 'serial' && merged.mode !== 'off') {
    throw new Error(`COG-1 config: mode must be 'cog', 'serial' or 'off' (got ${JSON.stringify(merged.mode)})`)
  }
  if (!['auto', 'direct', 'assisted', 'full'].includes(merged.activation)) {
    throw new Error(`COG-1 config: activation must be 'auto', 'direct', 'assisted' or 'full' (got ${JSON.stringify(merged.activation)})`)
  }
  for (const flag of ['wake', 'multiStep', 'isolateContext', 'creativePlan', 'trace', 'enabled', 'alwaysOn', 'switchForcesOrchestration', 'admitWithoutPlanner', 'editorialPass', 'convergenceGate', 'diagnosticTrace', 'enforceResearch', 'lengthGuardEnabled', 'fastClassify'] as const) {
    if (typeof merged[flag] !== 'boolean') throw new Error(`COG-1 config: ${flag} must be a boolean`)
  }
  if (typeof merged.m2Temperature !== 'number' || merged.m2Temperature < 0 || merged.m2Temperature > 2) {
    throw new Error('COG-1 config: m2Temperature must be between 0 and 2')
  }
  return merged
}

/**
 * Floating-panel slider window for the pressure reference
 * (RESEARCH-DELIVERY-PLAN §4.3). The slider covers the commonly used
 * 5000–100000; the numeric input covers the full validated range below.
 * These bounds are display-only: the pressure weights and thresholds never
 * change with them.
 */
export const ANSWER_BUDGET_SLIDER_MIN = 5000
export const ANSWER_BUDGET_SLIDER_MAX = 100000

/** Full validated range reused from `resolveConfig` (2000–200000). */
export const ANSWER_BUDGET_MIN = 2000
export const ANSWER_BUDGET_MAX = 200000

/**
 * Validate a pressure-reference value from the floating panel without
 * silently clamping it: out-of-range input is rejected with a message the
 * panel shows next to the field.
 * @param value - untrusted panel input.
 * @returns the accepted integer, or the reason it was rejected.
 */
export function validateAnswerBudgetChars(value: unknown): { ok: true; value: number } | { ok: false; reason: string } {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return { ok: false, reason: `压力参考字数必须是整数（当前 ${JSON.stringify(value)}）` }
  }
  if (value < ANSWER_BUDGET_MIN || value > ANSWER_BUDGET_MAX) {
    return {
      ok: false,
      reason: `压力参考字数超出范围 ${ANSWER_BUDGET_MIN}–${ANSWER_BUDGET_MAX}（当前 ${value}），未修改已生效设置`,
    }
  }
  return { ok: true, value }
}
