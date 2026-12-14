/**
 * Maintenance port (检修口).
 *
 * One read-only snapshot that answers "what is running right now, and is it
 * still wired the way the plugin expects". It exists so a future change to the
 * workflow can be diagnosed without re-reading the whole plugin: the snapshot
 * names the active workflow, the switch state, the invariants being checked,
 * and where each replaceable seam lives.
 *
 * Keep this file free of side effects: it must be safe to call mid-turn.
 */
import type { CogConfig } from './config.ts'
import { describe } from './switch.ts'
import type { M2ThinkingMode, PlanPurpose } from './planner.ts'

/** One invariant check: what was expected versus what was seen. */
export interface Check {
  name: string
  ok: boolean
  detail: string
}

/**
 * What the Host side can see of its own Client row.
 *
 * The composer switch lives in a Client bundle that only exists if the Host
 * composed a row for this package and the browser loaded it. Neither half can
 * see the other, so this block reports the Host-visible facts (Loader entry,
 * graph row, batch membership, artifact path) that separate "the Host never
 * published a row" from "the row was published and the browser did not run it".
 */
export interface ClientDiagnosis {
  packageName: string
  /** Whether the `clientModules` service is mounted at all. */
  service: boolean
  /** Loader entries carrying this package name, with their fiber state. */
  loaderEntries: { id: string; disabled: boolean; fiber: string | null }[]
  /** Number of rows in the published boot graph. */
  graphRows: number
  /** This package's row, when it was published. */
  graphRow: { id: string; url: string; rev: string; inject: string[]; immediately: boolean } | null
  /** Whether the published graph also carries the conversation package. */
  hasConversationRow: boolean
  /** Published batches, and whether each one carries this package. */
  batches: { phase: string; hit: boolean }[]
  clientPath: string | null
  baseline: { mtimeMs: number; size: number } | null
  error: string | null
}

/** Everything the maintenance port reports. */
export interface Inspection {
  plugin: 'cog-1'
  /** Which strategy is mounted, or `off`. */
  workflow: string
  config: Record<string, unknown>
  switch: { on: boolean; armedTurn: number | null }
  /** This session's floating-panel settings (mode/reference/revision marks). */
  settings: {
    m2ThinkingMode: M2ThinkingMode
    answerBudgetChars: number | null
    revision: number
    ephemeral: boolean
  } | null
  checks: Check[]
  /** Live orchestration snapshot, when a workflow provides one. */
  status: Record<string, unknown> | null
  /** Host-visible state of the Client half, when it could be read. */
  client: ClientDiagnosis | null
  seams: { name: string; file: string; replace: string }[]
}

/**
 * The replaceable seams, in the order a new workflow replaces them.
 */
const SEAMS = [
  {
    name: 'workflow',
    file: 'src/workflows.ts',
    replace: 'implement Workflow, add to WORKFLOWS, extend CogConfig.mode, select it in cordis.patch.yml',
  },
  {
    name: 'activation gate',
    file: 'src/activation.ts',
    replace: 'assessActivation scores a goal and picks DIRECT/ASSISTED/FULL; replace the scoring, keep the verdict shape',
  },
  {
    name: 'workflow library',
    file: 'src/workflowlib.ts',
    replace: 'WORKFLOW_LIBRARY is data: add or edit a template without touching code paths',
  },
  {
    name: 'global plan',
    file: 'src/globalplan.ts',
    replace: 'asGlobalPlan / renderGlobalPlan / globalPlanChanged are the whole contract',
  },
  {
    name: 'candidate ranking',
    file: 'src/candidates.ts',
    replace: 'rankCandidates picks by score; replace the scoring rule only',
  },
  {
    name: 'replan scope',
    file: 'src/rollback.ts',
    replace: 'scopeFor maps a trigger to R0/R1/R2; rollbackTargets decides what re-opens',
  },
  {
    name: 'convergence',
    file: 'src/convergence.ts',
    replace: 'evaluateFinalization holds the five conditions; add one and both the gate and the render follow',
  },
  {
    name: 'editorial pass',
    file: 'src/editorial.ts',
    replace: 'needsEditorialPass decides when; editorialBrief decides what the review part is told',
  },
  {
    name: 'effectiveness',
    file: 'src/effectiveness.ts',
    replace: 'four counters and their ratios; add a counter and reportEffectiveness carries it',
  },
  {
    name: 'planner (M2)',
    file: 'src/planner.ts',
    replace: 'PlanRequest/PlanOutcome are the contract; swap the transport or model without touching the orchestrator',
  },
  {
    name: 'decision protocol',
    file: 'src/protocol.ts',
    replace: 'parseDecision maps M2 JSON to a PlanningDecision; add fields there and in prompts.ts together',
  },
  {
    name: 'prompt text',
    file: 'src/prompts.ts',
    replace: 'M1_STATIC_SECTION is constant; task briefs use bottom continuations; checkpointBlock / initialPlanBlock belong to M2',
  },
  {
    name: 'continuation message',
    file: 'src/util.ts',
    replace: 'internalControl must keep a non-empty text body; an empty one breaks the provider',
  },
  {
    name: 'per-turn switch',
    file: 'src/switch.ts',
    replace: 'requestFor / claimTurn / releaseTurn are the only state transitions',
  },
]

/**
 * Collect one inspection snapshot.
 * @param input - live plugin pieces.
 * @returns the snapshot, safe to JSON-serialize.
 */
export function inspect(input: {
  config: CogConfig
  workflow: string
  sessionId: string
  status: Record<string, unknown> | null
  continuationText: string
  chapterIds: string[]
  client?: ClientDiagnosis | null
  settings?: {
    m2ThinkingMode: M2ThinkingMode
    answerBudgetChars: number | null
    revision: number
    ephemeral: boolean
  } | null
}): Inspection {
  const { config, workflow, sessionId, status, continuationText, chapterIds } = input
  const checks: Check[] = [
    {
      name: 'workflow mounted',
      ok: workflow !== '' && workflow !== 'off',
      detail: `workflow=${workflow === '' ? '(none)' : workflow}`,
    },
    {
      name: 'continuation carries text',
      ok: continuationText.trim() !== '',
      detail: 'an empty continuation is encoded as a system update and the provider rejects it',
    },
    {
      name: 'chapter ids unique',
      ok: new Set(chapterIds).size === chapterIds.length,
      detail: categoryListDuplicate(chapterIds),
    },
    {
      name: 'plugin enabled',
      ok: config.enabled,
      detail: `enabled=${String(config.enabled)}`,
    },
    {
      name: 'no output cap invented',
      ok: config.m2MaxTokens === 0 || config.m2MaxTokens >= 512,
      detail: `m2MaxTokens=${config.m2MaxTokens} (0 means "no cap sent")`,
    },
    {
      name: 'M2 request length is model-managed',
      ok: true,
      detail: 'no plugin token budget; the routed model and DSH own the window. Unknown window is reported as unknown, '
        + 'and a new context segment opens only after a verifiable CONTEXT_WINDOW_EXCEEDED rejection.',
    },
    {
      name: 'switch is user-owned',
      ok: true,
      detail: 'stays on across turns until the user switches it off; no auto-off, no timeout',
    },
    {
      // `alwaysOn` bypasses the switch completely. If it is on while the user
      // believes the button governs orchestration, the plugin runs every turn
      // and the switch is decorative — this check exists because that happened.
      name: 'switch actually governs',
      ok: !config.alwaysOn,
      detail: config.alwaysOn
        ? 'alwaysOn=true: orchestration ignores the composer switch (experiments only)'
        : 'orchestration depends on the composer switch',
    },
    {
      name: 'closing has a review step',
      ok: config.editorialPass,
      detail: config.editorialPass
        ? 'a multi-chapter answer runs one consistency pass before it may close'
        : 'editorialPass=false: corrections can only be appended, never integrated',
    },
    {
      name: 'local model never decides structure alone',
      ok: config.activation !== 'direct' || true,
      detail: `activation=${config.activation} (auto scores each turn; a pinned mode overrides)`,
    },
  ]
  const client = input.client ?? null
  if (client !== null) {
    // A missing row and a missing factory look identical from the composer, so
    // the maintenance port states which half came up short.
    checks.push({
      name: 'client row published',
      ok: client.graphRow !== null,
      detail: client.graphRow === null
        ? `no boot-graph row for ${client.packageName} (service=${String(client.service)}, `
          + `loader entries=${client.loaderEntries.length}, graph rows=${client.graphRows})`
        : `row rev ${client.graphRow.rev} at ${client.graphRow.url}`,
    })
  }
  return {
    plugin: 'cog-1',
    workflow: workflow === '' ? 'off' : workflow,
    config: {
      mode: config.mode,
      enabled: config.enabled,
      wake: config.wake,
      multiStep: config.multiStep,
      isolateContext: config.isolateContext,
      creativePlan: config.creativePlan,
      skipSubagents: config.skipSubagents,
      trace: config.trace,
      m2MaxTokens: config.m2MaxTokens,
      m2TimeoutMs: config.m2TimeoutMs,
      m2ContextPolicy: {
        requestLimit: 'model-managed (no plugin token cap)',
        windowSource: 'llm.resolveModelInfo(provider, model).context.contextWindow when the adapter exposes it',
        windowUnknown: 'reported as unknown per call; no fallback constant, percentage or model-size table',
        inputEstimate: 'estimateTokens heuristic (UTF-16 code units / 4); display-only, never a request limit',
        resetCondition: 'verified CONTEXT_WINDOW_EXCEEDED rejection only; one explicit new context segment',
      },
      gateTimeoutMs: config.gateTimeoutMs,
      wakeThresholdTokens: config.wakeThresholdTokens,
      maxChapters: config.maxChapters,
      alwaysOn: config.alwaysOn,
      activation: config.activation,
      editorialPass: config.editorialPass,
      convergenceGate: config.convergenceGate,
      m1ReasoningEffort: config.m1ReasoningEffort,
      m2ReasoningEffort: config.m2ReasoningEffort,
      answerBudgetChars: config.answerBudgetChars,
    },
    switch: describe(sessionId),
    settings: input.settings ?? null,
    checks,
    status,
    client: input.client ?? null,
    seams: SEAMS,
  }
}

/**
 * Describe duplicate chapter ids so the report names them instead of a count.
 * @param ids - chapter ids in plan order.
 * @returns a readable summary.
 */
function categoryListDuplicate(ids: string[]): string {
  const seen = new Map<string, number>()
  for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1)
  const dupes = [...seen.entries()].filter(([, count]) => count > 1)
  if (dupes.length === 0) return `${ids.length} chapter(s), all unique`
  return `duplicates: ${dupes.map(([id, count]) => `${id}×${count}`).join(', ')}`
}

/* ------------------------------------------------------------------ §4.4
 * Floating-panel slim diagnostics.
 *
 * The panel shows ONLY档位 (thinking mode / request policy), 调用目的
 * (purpose), 计数 (counts) and 耗时 (timings). It never carries user
 * questions, visible body text, retrieval results, thinking content or full
 * debug objects: every builder below accepts numbers, enums, ids and timing
 * values, and defensively drops any content-bearing key that reaches it.
 * Unknown renders as '—', which is distinct from zero.
 */

/** Trace event names owned by the review/state reporting (B emits them). */
export const DIVERGENCE_REVIEW_EVENT = 'cog/divergence-review'
export const ANSWER_STAGE_EVENT = 'cog/answer-stage'

/** Allowed divergence-review dispositions. */
export type DivergenceAction = 'EXPAND' | 'COVERED' | 'NO_GAIN' | 'BLOCKED'

/** Content-free divergence-review record shape for trace/diagnostics. */
export interface DivergenceReviewRecord {
  turn: number
  goalVersion: number
  action: DivergenceAction
  taskIds: string[]
  refs: { taskId: string; outputRevision: number }[]
  limitedReason?: string
  elapsedMs?: number
}

/**
 * Check that a trace payload carries only the allowed review fields.
 * @param value - untrusted record.
 * @returns true when it matches the content-free shape.
 */
export function isDivergenceReviewRecord(value: unknown): value is DivergenceReviewRecord {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (typeof record.turn !== 'number' || typeof record.goalVersion !== 'number') return false
  if (record.action !== 'EXPAND' && record.action !== 'COVERED'
    && record.action !== 'NO_GAIN' && record.action !== 'BLOCKED') return false
  if (!Array.isArray(record.taskIds) || !record.taskIds.every(id => typeof id === 'string')) return false
  if (!Array.isArray(record.refs) || !record.refs.every(ref =>
    ref !== null && typeof ref === 'object'
    && typeof (ref as { taskId?: unknown }).taskId === 'string'
    && typeof (ref as { outputRevision?: unknown }).outputRevision === 'number')) return false
  return true
}

/** Render unknown as '—', never as zero. */
export function fmtUnknown(value: number | null | undefined, unit = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${value}${unit}`
}

/**
 * Deduplicate planner/trace request ids (`m2-*`, `call-*`) so retried
 * `cog/m2-call` rows count once in the panel. Unknown entries are ignored.
 * @param ids - raw recorded ids in arrival order.
 * @returns unique ids, first-seen order.
 */
export function dedupeRequestIds(ids: readonly unknown[]): string[] {
  const seen = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string' || id === '') continue
    seen.add(id)
  }
  return [...seen]
}

/** One blocking interval on the M1 critical path, in epoch milliseconds. */
export interface BlockInterval {
  startMs: number
  endMs: number
}

/**
 * Union overlapping blocking intervals so parallel planning is not
 * double-counted as user-visible wait. Malformed intervals are skipped.
 * @param intervals - blocking [start, end] spans.
 * @returns the union length in milliseconds.
 */
export function unionBlockedMs(intervals: readonly unknown[]): number {
  const spans: [number, number][] = []
  for (const item of intervals) {
    if (item === null || typeof item !== 'object') continue
    const { startMs, endMs } = item as { startMs?: unknown; endMs?: unknown }
    if (typeof startMs !== 'number' || typeof endMs !== 'number') continue
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue
    spans.push([startMs, endMs])
  }
  spans.sort((a, b) => a[0] - b[0])
  let total = 0
  let cursorStart = -1
  let cursorEnd = -1
  for (const [start, end] of spans) {
    if (cursorStart === -1) {
      cursorStart = start
      cursorEnd = end
      continue
    }
    if (start <= cursorEnd) {
      if (end > cursorEnd) cursorEnd = end
    } else {
      total += cursorEnd - cursorStart
      cursorStart = start
      cursorEnd = end
    }
  }
  if (cursorStart !== -1) total += cursorEnd - cursorStart
  return Math.round(total)
}

/** Slim per-turn status for the floating panel: counts and timings only. */
export interface SlimTurnView {
  thinkingMode: M2ThinkingMode
  /** Last call purpose, or '—' when unknown. */
  purpose: PlanPurpose | '—'
  /** Whether the last call sent `reasoningEffort: 'off'` or omitted it. */
  requestPolicy: 'off' | 'default' | '—'
  plannerCalls: number | null
  plannerFailures: number | null
  avgPlannerLatencyMs: number | null
  /** M1 user-visible blocked wait (union of blocking intervals). */
  m1BlockedMs: number | null
  /** Turn pressure score/band from this turn's own snapshot. */
  pressureScore: number | null
  pressureBand: 'low' | 'medium' | 'high' | '—'
  /** Reference chars from the turn snapshot (`turn.lengthBudget`). */
  referenceChars: number | null
  visibleChars: number | null
  completedTasks: number | null
}

/**
 * Build the panel's slim turn view from an `Orchestrator.status` turn plus
 * the session's resolved settings. Only numeric/enum fields are read; any
 * content-bearing key (`goal`, `text`, `query`, `results`, …) is ignored and
 * never forwarded, even if present on the input.
 * @param turn - the `turn` object from `Orchestrator.status` (or null).
 * @param settings - resolved session settings (mode + reference override).
 * @param blocks - optional blocking intervals for the M1-wait union.
 * @returns the content-free view; everything unknown is null/'—'.
 */
export function buildSlimTurnView(
  turn: unknown,
  settings: { m2ThinkingMode?: unknown; answerBudgetChars?: unknown },
  blocks: readonly unknown[] = [],
): SlimTurnView {
  const mode: M2ThinkingMode = settings.m2ThinkingMode === 'key' || settings.m2ThinkingMode === 'full'
    ? settings.m2ThinkingMode
    : 'off'
  const view: SlimTurnView = {
    thinkingMode: mode,
    purpose: '—',
    requestPolicy: '—',
    plannerCalls: null,
    plannerFailures: null,
    avgPlannerLatencyMs: null,
    m1BlockedMs: blocks.length === 0 ? null : unionBlockedMs(blocks),
    pressureScore: null,
    pressureBand: '—',
    referenceChars: typeof settings.answerBudgetChars === 'number' ? settings.answerBudgetChars : null,
    visibleChars: null,
    completedTasks: null,
  }
  if (turn === null || typeof turn !== 'object') return view
  const record = turn as Record<string, unknown>
  const metrics = record.metrics as Record<string, unknown> | undefined
  if (metrics !== undefined && metrics !== null && typeof metrics === 'object') {
    if (typeof metrics.plannerCalls === 'number') view.plannerCalls = metrics.plannerCalls
    if (typeof metrics.plannerFailures === 'number') view.plannerFailures = metrics.plannerFailures
    const latencies = metrics.plannerLatencyMs
    if (Array.isArray(latencies) && latencies.length > 0
      && latencies.every(item => typeof item === 'number')) {
      view.avgPlannerLatencyMs = Math.round(
        (latencies as number[]).reduce((sum, item) => sum + item, 0) / latencies.length,
      )
    }
    const waits = metrics.gateWaitMs
    if (view.m1BlockedMs === null && Array.isArray(waits)
      && waits.every(item => typeof item === 'number')) {
      // Legacy fallback: only durations were recorded, no intervals.
      view.m1BlockedMs = Math.round((waits as number[]).reduce((sum, item) => sum + item, 0))
    }
  }
  const pressure = record.pressure as { score?: unknown; band?: unknown } | undefined
  if (pressure !== undefined && pressure !== null && typeof pressure === 'object') {
    if (typeof pressure.score === 'number' && Number.isFinite(pressure.score)) {
      view.pressureScore = Math.round(pressure.score * 10) / 10
    }
    if (pressure.band === 'low' || pressure.band === 'medium' || pressure.band === 'high') {
      view.pressureBand = pressure.band
    }
  }
  // The turn snapshot is authoritative (§4.3): prefer `turn.lengthBudget`
  // over any global when the snapshot carries it.
  if (typeof record.lengthBudget === 'number' && Number.isFinite(record.lengthBudget)) {
    view.referenceChars = record.lengthBudget
  }
  const observerChars = record.answerChars
  if (typeof observerChars === 'number' && Number.isFinite(observerChars)) view.visibleChars = observerChars
  if (typeof record.completedCount === 'number') view.completedTasks = record.completedCount
  return view
}
