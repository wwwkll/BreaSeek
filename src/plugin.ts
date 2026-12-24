/**
 * COG-1 Host plugin entry.
 *
 * This file is deliberately thin: it validates configuration, asks the workflow
 * seam for a strategy, and wires generic surfaces around it. Replacing the
 * orchestration itself means editing `src/workflows.ts`, not this file.
 *
 * Registered surfaces:
 * 1. the dynamic `cog-1:executor` system-prompt section owned by the workflow;
 * 2. the workflow's runtime observations;
 * 3. `cog1_status` — the plan, gate, decisions and metrics;
 * 4. `cog1_inspect` — the maintenance port: what is mounted, the switch state,
 *    the invariant checks, and where each replaceable seam lives;
 * 5. the `/cog1` command that the composer toggle drives.
 *
 * The user-visible answer still comes entirely from the native Agent Loop.
 */
import { Config, resolveConfig } from './config.ts'
import { Orchestrator, RUNTIME_BUILD } from './orchestrator.ts'
import { SerialOrchestrator } from './serial.ts'
import { Tracer } from './trace.ts'
import { describe, effectiveMode, hydrate, hydrateModes, hydrateSettingsTable, getSessionSettings, markSettingsPersisted, requestFor, resetSessionSettings, selectMode, selectedMode, snapshotModes, snapshotSettingsTable, subscribe, subscribeSettings, updateSessionSettings } from './switch.ts'
import type { SessionMode } from './switch.ts'
import { bindWorkflows, createWorkflow } from './workflows.ts'
import type { Workflow } from './workflows.ts'
import { inspect } from './diagnostics.ts'
import type { ClientDiagnosis } from './diagnostics.ts'
import { internalControl, textOf } from './util.ts'
import { registerSvgFigureTool } from './figure.ts'
import { registerChartTool } from './chart.ts'
import { registerWebImageTool } from './web-image.ts'
import { VisualDraftStore } from './visual-draft.ts'
import { DevController } from './dev/controller.ts'
import { resolveSessionWorkspace } from './dev/scope.ts'
import { readWorkspaceFileViaHost } from './dev/material-host.ts'

export const name = 'cog-1'
export { Config }

/**
 * Services the plugin needs at activation.
 * `commands` is required by the per-turn switch: without it `ctx.commands` is
 * undefined and the composer toggle's `/cog1` calls resolve to nothing.
 */
export const inject = ['llm', 'systemPrompt', 'tools', 'commands']

/** Section order: after the plan policy, before the team policy. */
const SECTION_ORDER = 550

/** This package's name: the Loader entry name and the Client boot-graph row id. */
const CLIENT_PACKAGE = '@local/cog-1'

/**
 * Build stamp of the loaded Host half.
 *
 * Host-side plugin code is read once at process start, so "did my edit load?"
 * is a real question with no visible answer otherwise. Bump this whenever the
 * behaviour changes; `cog1_inspect` reports it.
 */
const BUILD = RUNTIME_BUILD

/** The Client package that declares the composer slots this plugin registers into. */
const CONVERSATION_PACKAGE = '@deepseek-ai/dsh-client-ui-conversation'

/**
 * Build a read-only tool that returns JSON.
 * @param name - tool name.
 * @param description - model-facing description.
 * @param read - produces the payload.
 * @returns a ToolDefinition accepted by `ctx.tools.register`.
 */
function jsonTool(
  name: string,
  description: string,
  read: (agent: unknown) => unknown,
): Record<string, unknown> {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }],
    },
    execute: async (_args: unknown, exec: { agent?: unknown }) => JSON.stringify(read(exec.agent), null, 2),
  }
}

/**
 * Activate COG-1.
 * @param ctx - the plugin context.
 * @param rawConfig - the validated Loader row configuration.
 */
export function apply(ctx: any, rawConfig: any): void {
  const config = resolveConfig(rawConfig ?? {})

  /** Diagnostics go to the Host log; the tools are the user-facing view. */
  const log = (message: string, ...args: unknown[]): void => {
    try {
      if (config.debug) ctx.logger?.info?.(`cog-1: ${message}`, ...args)
      else ctx.logger?.debug?.(`cog-1: ${message}`, ...args)
    } catch {
      /* logging must never break orchestration */
    }
  }

  if (!config.enabled) {
    log('disabled by configuration')
    return
  }

  const tracer = new Tracer(config.trace, config.traceDir, config.traceRetentionDays)
  // The composer switch is also the trace switch: a session BreaSeek never
  // orchestrates must not grow a passive M1 transcript. `alwaysOn` experiments
  // are intentionally traced without the toggle.
  tracer.setSessionFilter((sessionId) => effectiveMode(sessionId, config) !== 'off')
  bindWorkflows({ Orchestrator, SerialOrchestrator })
  const workflow: Workflow | undefined = createWorkflow(config.mode, ctx, config, log, tracer)

  if (workflow === undefined) {
    log('mode=off: the session runs as a plain single model')
    // Keep the baseline observable without planning, injecting or steering.
    const observer = new Orchestrator(ctx, { ...config, enabled: false }, log, tracer)
    ctx.effect(() => observer.attach(), 'cog-1: read-only baseline observations')
  } else {
    ctx.effect(() => workflow.attach(), `cog-1: ${workflow.name} observations`)

    ctx.effect(() => ctx.systemPrompt.section({
      name: 'cog-1:executor',
      order: SECTION_ORDER,
      text: (context: { agent?: unknown }) => {
        if (context.agent === undefined) return ''
        try { return workflow.sectionText(context.agent, context) } catch { return '' }
      },
    }), `cog-1: ${workflow.name} prompt section`)

    if (typeof workflow.extraListeners === 'function') {
      ctx.effect(() => workflow.extraListeners?.(ctx) ?? (() => {}), `cog-1: ${workflow.name} listeners`)
    }
  }

  // Coding mode V1 (dev): a separate controller owns the dev stage loop while
  // the research workflow above stays mounted for research turns. Both are
  // gated by the per-session three-state mode; neither injects in the other.
  const dev = new DevController(ctx, config, log, {
    resolveScope: async (agent: unknown) => {
      const result = await resolveSessionWorkspace(ctx, agent)
      if (!result.ok) throw new Error(result.error)
      return result.scope
    },
    readMaterialText: (agent: unknown, relpath: string, signal?: AbortSignal) =>
      readWorkspaceFileViaHost(ctx.tools, agent, relpath, signal),
  })
  ctx.effect(() => dev.attach(), 'cog-1: coding mode controller')
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'cog-1:coding',
    order: SECTION_ORDER + 1,
    text: (context: { agent?: unknown }) => {
      if (context.agent === undefined) return ''
      try { return dev.sectionText(context.agent) } catch { return '' }
    },
  }), 'cog-1: coding mode prompt section')

  const statusOf = (agent: unknown): Record<string, unknown> => workflow === undefined
    ? { plugin: 'cog-1', workflow: 'off', enabled: true, orchestrated: false }
    : workflow.status(agent)

  /**
   * The last step the Client half reported through `/cog1 client …`.
   *
   * The Client cannot query the Host and the Host cannot see the page, so a
   * missing composer switch used to be unobservable from either side. The
   * Client sends its own progress through the one channel it already owns — the
   * switch command — and this record makes that progress readable here.
   */
  let lastClientReport: { at: string; step: string } | null = null

  /**
   * How the switch state reached storage, for the maintenance port.
   *
   * `memory-only` is a real state, not an error: the plugin still works, it just
   * cannot survive a Host restart.
   */
  let switchPersistence = 'pending'

  /**
   * Whether the independent `settings` table round-tripped through storage.
   * When storage is unavailable the panel settings stay memory-only and the
   * maintenance port reports them as "仅本次运行有效" (ephemeral).
   */
  let settingsPersistence = 'pending'

  /**
   * Client settings-channel assessment (RESEARCH-DELIVERY-PLAN §4.4, verified
   * 2026-12-12 against DSH 0.2.2-rc.5 docs + installed sources):
   *
   * - NOT available: no per-session authorized bidirectional Host↔Client
   *   settings/state channel exists for this plugin. The only Client-callable
   *   Host path is `session.command()` (slash commands): it cannot read back
   *   settings or live diagnostics, and every call lands in the visible
   *   transcript. No `wire.view` projection is declared by this plugin and no
   *   remote-command bridge is reachable from its Client context
   *   (`ctx`: `slots` + `uiConversation` + `sessions` only).
   * - Consequence: the floating panel writes through `/cog1 set …` and
   *   `/cog1 reset`; Apply/Reset are live, values reach the Host and take
   *   effect from the next turn, but the Client cannot read them back. The
   *   panel therefore shows local values, never claims a value was saved, and
   *   keeps diagnostics folded. See `client.js` (`SettingsPanel`).
   */
  const settingsComms = {
    bidirectional: false,
    panelMode: 'command-write',
    readBack: 'unconfirmed',
    reason: 'session.command() carries panel writes (transcript-visible, no read-back); '
      + 'no per-session authorized settings/state channel verified (dsh 0.2.2-rc.5)',
  }

  // The switch is the user's decision, so it has to outlive this process. The
  // Host is authoritative and the composer button only mirrors it; persisting
  // here removes the failure mode where the page shows "on" while the Host has
  // already forgotten, and the turns run un-orchestrated with no visible cause.
  ctx.effect(() => {
    let unit: any = null
    let previousModes: Record<string, SessionMode> = snapshotModes()
    let previousSettingsIds: string[] = []
    let stopped = false

    const openStorage = async () => {
      try {
        const storage = typeof (ctx as any).get === 'function'
          ? ((ctx as any).get('storage') ?? (ctx as any).storage)
          : (ctx as any).storage
        if (storage === undefined || storage === null) {
          switchPersistence = 'memory-only'
          settingsPersistence = 'memory-only'
          return
        }
        // The JSON backend owns the `kv` facet; the hub has no mounted data
        // forms, so the facet comes from the backend registry, not `form()`.
        let facet: any
        const registry = storage.backend
        if (registry !== undefined && typeof registry.get === 'function') {
          for (const name of ['json', 'kv']) {
            try {
              const backend = registry.get(name)
              if (backend !== undefined && backend !== null && backend.kv !== undefined) {
                facet = backend.kv
                break
              }
            } catch { facet = undefined }
          }
        }
        if (facet === undefined) {
          try {
            const form = storage.form('kv')
            if (form !== undefined && typeof form.open === 'function') facet = form
          } catch { facet = undefined }
        }
        if (facet === undefined || typeof facet.open !== 'function') {
          switchPersistence = 'memory-only'
          settingsPersistence = 'memory-only'
          return
        }
        // The `settings` table is independent from `switch`: a settings row is
        // keyed by session id and never mixed into the switch record, and a
        // closed session's settings row is deleted rather than moved into
        // `switch`. An older unit that only has `switch` loads with an absent
        // `settings` table, which is treated as empty (upgrade-compatible).
        unit = await facet.open({ name: 'cog1', version: 1, tables: ['switch', 'settings'], hasGlobal: false })
        const loaded = await unit.loadAll()
        const table = loaded?.tables?.switch
        if (table !== null && typeof table === 'object') {
          hydrate(Object.keys(table))
          hydrateModes(table)
        }
        previousModes = snapshotModes()
        switchPersistence = 'storage'
        try {
          const settingsTable = loaded?.tables?.settings
          if (settingsTable !== null && typeof settingsTable === 'object') {
            hydrateSettingsTable(settingsTable)
            previousSettingsIds = Object.keys(snapshotSettingsTable())
          }
          settingsPersistence = 'storage'
        } catch {
          settingsPersistence = 'memory-only (settings table unreadable)'
        }
      } catch (error) {
        switchPersistence = 'memory-only (' + String((error as Error)?.message ?? error) + ')'
        if (settingsPersistence === 'pending') settingsPersistence = switchPersistence
      }
    }
    void openStorage()

    const unsubscribe = subscribe((value) => {
      if (stopped) return
      const next = value.modes
      // Rows in the existing `switch` table now carry {on, mode}: research is
      // on, while explicit off/dev rows are retained so a restart cannot let
      // alwaysOn silently turn them back into research.
      const changed = Object.entries(next).filter(([id, mode]) => previousModes[id] !== mode)
      const removed = Object.keys(previousModes).filter((id) => !(id in next))
      previousModes = { ...next }
      if (unit === null) return
      void (async () => {
        try {
          for (const [id, mode] of changed) await unit.putRecord('switch', id, { on: mode === 'research', mode })
          for (const id of removed) await unit.deleteRecord('switch', id)
        } catch {
          // Memory stays authoritative; the next change writes the whole state
          // again rather than losing the user's choice.
        }
      })()
    })

    const unsubscribeSettings = subscribeSettings(() => {
      if (stopped) return
      if (unit === null) return
      const rows = snapshotSettingsTable()
      const ids = Object.keys(rows)
      const removed = previousSettingsIds.filter((id) => !ids.includes(id))
      previousSettingsIds = [...ids]
      void (async () => {
        try {
          for (const [id, row] of Object.entries(rows)) await unit.putRecord('settings', id, row)
          for (const id of removed) await unit.deleteRecord('settings', id)
          for (const id of ids) markSettingsPersisted(id)
        } catch {
          // Memory stays authoritative; a failed write keeps the ephemeral mark.
        }
      })()
    })

    return () => {
      stopped = true
      unsubscribe()
      unsubscribeSettings()
      if (unit !== null && typeof unit.close === 'function') {
        try { void unit.close() } catch { /* shutting down */ }
      }
    }
  }, 'cog-1: switch persistence')


  /**
   * Read the Host-visible half of the Client row.
   *
   * `client-modules` composes one boot-graph row per enabled Loader entry that
   * declares `dsh.client` with `platform: 'web'`. A missing row is silent on the
   * Host and a missing factory is silent in the page, so this probe states
   * which of the two happened instead of guessing. Never throws.
   * @returns the diagnosis, always serializable.
   */
  const clientOf = (): ClientDiagnosis => {
    const report: ClientDiagnosis = {
      packageName: CLIENT_PACKAGE,
      service: false,
      loaderEntries: [],
      graphRows: 0,
      graphRow: null,
      hasConversationRow: false,
      batches: [],
      clientPath: null,
      baseline: null,
      error: null,
    }
    try {
      const loader = (ctx as any).loader
      if (loader !== undefined && typeof loader.entries === 'function') {
        for (const entry of loader.entries()) {
          if (String(entry?.options?.name ?? '') !== CLIENT_PACKAGE) continue
          report.loaderEntries.push({
            id: String(entry?.options?.id ?? ''),
            disabled: entry?.disabled === true,
            fiber: entry?.fiber === undefined ? null : String(entry.fiber?.state ?? 'ready'),
          })
        }
      }
      const modules = (ctx as any).get === undefined
        ? (ctx as any).clientModules
        : ((ctx as any).get('clientModules') ?? (ctx as any).clientModules)
      if (modules === undefined || modules === null) return report
      report.service = true
      const graph = typeof modules.graph === 'function' ? modules.graph() : undefined
      const rows: any[] = graph !== undefined && Array.isArray(graph.entries) ? graph.entries : []
      report.graphRows = rows.length
      const row = rows.find((candidate) => candidate?.id === CLIENT_PACKAGE) ?? null
      report.hasConversationRow = rows.some((candidate) => candidate?.id === CONVERSATION_PACKAGE)
      if (row !== null) {
        report.graphRow = {
          id: String(row.id),
          url: String(row.url ?? ''),
          rev: String(row.rev ?? ''),
          inject: Array.isArray(row.inject) ? row.inject.map((item: unknown) => String(item)) : [],
          immediately: row.immediately === true,
        }
      }
      const batches: any[] = graph !== undefined && Array.isArray(graph.batches) ? graph.batches : []
      report.batches = batches.map((batch) => {
        const carried: unknown[] = Array.isArray(batch?.entries) ? batch.entries : []
        return {
          phase: String(batch?.phase ?? ''),
          hit: row !== null && carried.some((item: unknown) => String(item) === CLIENT_PACKAGE
            || String(item).includes(CLIENT_PACKAGE)),
        }
      })
      if (typeof modules.clientPath === 'function') {
        const path: unknown = modules.clientPath(CLIENT_PACKAGE)
        report.clientPath = path === undefined || path === null ? null : String(path)
      }
      if (typeof modules.artifactBaseline === 'function') {
        const baseline: any = modules.artifactBaseline(CLIENT_PACKAGE)
        report.baseline = baseline === undefined || baseline === null
          ? null
          : { mtimeMs: Math.round(Number(baseline.mtimeMs) || 0), size: Number(baseline.size) || 0 }
      }
      return report
    } catch (error) {
      report.error = String((error as Error)?.message ?? error)
      return report
    }
  }

  /** The maintenance-port payload; never throws into the turn. */
  const inspectOf = (agent: unknown): Record<string, unknown> => {
    try {
      const status = statusOf(agent) as Record<string, any>
      const chapters = Array.isArray(status?.turn?.chapters) ? status.turn.chapters : []
      const sessionId = String((agent as { id?: string })?.id ?? '')
      const sessionSettings = getSessionSettings(sessionId)
      return {
        ...inspect({
          config,
          workflow: workflow === undefined ? 'off' : workflow.name,
          sessionId,
          status,
          continuationText: textOf(internalControl(0, 1).content),
          chapterIds: chapters.map((chapter: { id?: string }) => String(chapter?.id ?? '')),
          client: clientOf(),
          settings: {
            m2ThinkingMode: sessionSettings.m2ThinkingMode,
            answerBudgetChars: sessionSettings.answerBudgetChars ?? null,
            revision: sessionSettings.revision,
            ephemeral: settingsPersistence !== 'storage' || sessionSettings.ephemeral,
          },
        }) as unknown as Record<string, unknown>,
        clientReport: lastClientReport,
        coding: dev.status(agent),
        mode: {
          selected: selectedMode(sessionId) ?? null,
          effective: effectiveMode(sessionId, config),
          switch: describe(sessionId),
          persistence: switchPersistence,
          configured: config.mode,
          alwaysOn: config.alwaysOn,
        },
        switchPersistence,
        settingsPersistence,
        settingsComms,
        build: BUILD,
      }
    } catch (error) {
      return { plugin: 'cog-1', error: String((error as Error)?.message ?? error) }
    }
  }

  try {
    ctx.tools.register(jsonTool(
      'cog1_status',
      'Report this session\'s COG-1 state: the current chapter plan, planning-gate state, '
        + 'planner decisions, and per-turn latency, token, and prompt-cache metrics. Read-only.',
      statusOf,
    ))
  } catch (error) {
    log('status tool registration skipped: %s', String((error as Error)?.message ?? error))
  }

  try {
    ctx.tools.register(jsonTool(
      'cog1_inspect',
      'Maintenance port for COG-1: which workflow is mounted, the per-turn switch state, '
        + 'invariant checks, and the file behind each replaceable seam. Read-only.',
      inspectOf,
    ))
  } catch (error) {
    log('inspect tool registration skipped: %s', String((error as Error)?.message ?? error))
  }

  const visualDrafts = new VisualDraftStore()
  try {
    registerChartTool(ctx, undefined, visualDrafts)
  } catch (error) {
    log('chart tool registration skipped: %s', String((error as Error)?.message ?? error))
  }

  try {
    registerSvgFigureTool(ctx, visualDrafts)
  } catch (error) {
    log('figure tool registration skipped: %s', String((error as Error)?.message ?? error))
  }

  try {
    registerWebImageTool(ctx)
  } catch (error) {
    log('web image tool registration skipped: %s', String((error as Error)?.message ?? error))
  }

  // The composer toggle reaches this row through a slash command, because that
  // is the one Client-callable path to a plugin-owned operation. Registration
  // must not be silent: an unknown command name makes every toggle click
  // resolve to nothing, which is invisible from the UI.
  const commands = (ctx as any).commands
  if (commands === undefined || typeof commands.register !== 'function') {
    log('switch command unavailable: the commands service is not injected')
  } else {
    ctx.effect(() => commands.register({
      name: 'cog1',
      description: 'Select per-session mode (off, research, dev), resume an interrupted dev task, or inspect COG-1 state.',
      input: { hint: 'on | off | mode off|research|dev|status | continue | status | state | inspect | set thinking <mode> [budget <chars>] | reset | client <step>' },
      handler: async (invocation: { agent?: { id?: string }; rawInput?: string }) => {
        const sessionId = String(invocation.agent?.id ?? '')
        const argument = String(invocation.rawInput ?? '').trim().toLowerCase()
        if (argument === 'mode' || argument.startsWith('mode ')) {
          const target = argument.slice('mode'.length).trim()
          if (target === '' || target === 'status') {
            const selected = selectedMode(sessionId) ?? null
            return {
              kind: 'success',
              text: JSON.stringify({
                selected,
                mode: selected ?? 'off',
                effective: effectiveMode(sessionId, config),
                workflow: workflow === undefined ? 'off' : workflow.name,
                persistence: switchPersistence,
                configured: config.mode,
              }),
            }
          }
          if (target !== 'off' && target !== 'research' && target !== 'dev') {
            return { kind: 'error', text: 'usage: /cog1 mode off|research|dev|status' }
          }
          if (config.mode === 'off' && target !== 'off') {
            return { kind: 'error', text: 'COG-1 is disabled by configuration (mode=off); only /cog1 mode off applies.' }
          }
          selectMode(sessionId, target as SessionMode)
          const effective = effectiveMode(sessionId, config)
          if (effective !== target) {
            return { kind: 'error', text: `mode ${target} did not take effect (effective=${effective}); check plugin configuration.` }
          }
          const label = target === 'research' ? '研究模式' : target === 'dev' ? '开发模式' : '关闭'
          return {
            kind: 'success',
            text: target === 'off'
              ? 'COG-1 已关闭：本会话下一回合按普通模式运行。'
              : `COG-1 已切到${label}：下一回合生效；本回合已开始的流程不改变。`,
          }
        }
        if (argument === 'continue') {
          const outcome = await dev.requestContinue(invocation.agent)
          return { kind: outcome.ok ? 'success' : 'error', text: outcome.text }
        }
        if (argument === 'client' || argument.startsWith('client ')) {
          // The Client half's only readable channel. Treated as a report, never
          // as a switch change: a broken Client must not move the switch.
          const step = String(invocation.rawInput ?? '').trim().slice('client'.length).trim() || 'loaded'
          lastClientReport = { at: new Date().toISOString(), step }
          return { kind: 'success', text: 'ok' }
        }
        if (argument === 'state') {
          // Machine-readable face used by the toggle. Keep the old fields and
          // add the resolved three-state mode.
          const state = describe(sessionId)
          return { kind: 'success', text: JSON.stringify({
            ...state,
            effective: effectiveMode(sessionId, config),
            workflow: workflow === undefined ? 'off' : workflow.name,
            coding: dev.status(invocation.agent),
            settings: getSessionSettings(sessionId),
          }) }
        }
        if (argument === 'inspect') {
          return { kind: 'success', text: JSON.stringify(inspectOf(invocation.agent)) }
        }
        if (argument === 'set' || argument.startsWith('set ')) {
          // Panel writes travel through the only Client-callable channel.
          // Pair tokens so one command can change both fields atomically.
          const tokens = argument.split(/\s+/).slice(1)
          const patch: { m2ThinkingMode?: string; answerBudgetChars?: number } = {}
          for (let index = 0; index < tokens.length; index += 2) {
            const key = tokens[index]
            const value = tokens[index + 1]
            if (value === undefined) {
              return { kind: 'error', text: 'usage: /cog1 set thinking off|key|full | /cog1 set budget <2000-200000>' }
            }
            if (key === 'thinking') patch.m2ThinkingMode = value
            else if (key === 'budget') patch.answerBudgetChars = Number(value)
            else {
              return { kind: 'error', text: 'usage: /cog1 set thinking off|key|full | /cog1 set budget <2000-200000>' }
            }
          }
          if (Object.keys(patch).length === 0) {
            return { kind: 'error', text: 'usage: /cog1 set thinking off|key|full | /cog1 set budget <2000-200000>' }
          }
          const outcome = updateSessionSettings(sessionId, patch)
          return outcome.ok
            ? { kind: 'success', text: 'COG-1 settings applied for the next turn.' }
            : { kind: 'error', text: outcome.error }
        }
        if (argument === 'reset') {
          resetSessionSettings(sessionId)
          return { kind: 'success', text: 'COG-1 settings reset: pressure reference inherits the configured value.' }
        }
        if (argument === '' || argument === 'status') {
          const state = describe(sessionId)
          const selected = selectedMode(sessionId) ?? null
          return {
            kind: 'success',
            text: `COG-1 mode: ${effectiveMode(sessionId, config)}`
              + ` (selected=${selected ?? 'none'}; configured=${config.mode}; workflow=${workflow === undefined ? 'off' : workflow.name}; persistence=${switchPersistence})`
              + (state.armedTurn === null ? '' : `; last orchestrated turn ${state.armedTurn}`),
          }
        }
        if (argument !== 'on' && argument !== 'off') {
          return { kind: 'error', text: 'usage: /cog1 on | off | mode off|research|dev|status | continue | status | state | inspect | set … | reset' }
        }
        const on = requestFor(sessionId, argument === 'on')
        return {
          kind: 'success',
          text: on
            ? 'COG-1 研究模式已开启：本会话后续每回合走 BreaSeek 编排，直到你切换或关闭。'
            : 'COG-1 已关闭：本会话按普通模式运行。',
        }
      },
    }), 'cog-1: per-turn switch command')
  }

  log('active (%s; build=%s; wake=%d tokens, gate=%dms fast=%dms, planner=%s/%s)',
    workflow === undefined ? 'off' : workflow.name,
    BUILD,
    config.wakeThresholdTokens,
    config.gateTimeoutMs,
    config.gateFastPathMs,
    config.m2Provider || 'session provider',
    config.m2Model || 'session model')
}
