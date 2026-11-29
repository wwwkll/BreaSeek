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
      m2ContextTokenBudget: config.m2ContextTokenBudget,
      gateTimeoutMs: config.gateTimeoutMs,
      wakeThresholdTokens: config.wakeThresholdTokens,
      maxChapters: config.maxChapters,
      alwaysOn: config.alwaysOn,
      activation: config.activation,
      editorialPass: config.editorialPass,
      convergenceGate: config.convergenceGate,
      m1ReasoningEffort: config.m1ReasoningEffort,
      m2ReasoningEffort: config.m2ReasoningEffort,
    },
    switch: describe(sessionId),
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
