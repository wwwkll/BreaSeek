/**
 * Per-session orchestration switch.
 *
 * The user owns this switch: turning it on keeps COG-1 active for every
 * following turn of that session until the user turns it off again. There is no
 * auto-off and no timeout — a switch that silently stops working is worse than
 * no switch at all, because the user cannot tell whether a slow or plain answer
 * was their choice.
 *
 * The state lives in Host memory and is per session: arming one conversation
 * never changes another. It is not persisted, so a restart returns every
 * session to off and the button starts from a known state.
 *
 * `alwaysOn` (see `CogConfig`) bypasses this module entirely for experiments:
 * when it is set, every orchestrated session is active without a switch.
 */

import type { M2ThinkingMode } from './planner.ts'

/** Sessions the user has switched on. */
const on = new Set<string>()

/** The turn number each session last started while switched on. */
const armed = new Map<string, number>()

/**
 * Three-state per-session mode: off, research (the existing BreaSeek flow), or
 * dev (the coding-mode flow). `on` remains the research gate the existing
 * orchestrator reads, so selecting dev clears it immediately.
 */
export type SessionMode = 'off' | 'research' | 'dev'

/** Explicit selections. Sessions with no entry fall back to legacy `on` or alwaysOn. */
const modes = new Map<string, SessionMode>()

/** A mode change event, used by the dev controller to cancel future work. */
export interface ModeChange {
  sessionId: string
  mode: SessionMode
  previous: SessionMode | undefined
}

const modeListeners = new Set<(change: ModeChange) => void>()

/**
 * Observe mode changes so the dev controller can cancel future dispatch the
 * moment a session leaves dev mode. Does not fire for legacy switch mutations,
 * which only select research or off through `requestFor`.
 * @param listener - receives the new mode and the previous selection.
 * @returns the unsubscriber.
 */
export function subscribeModes(listener: (change: ModeChange) => void): () => void {
  modeListeners.add(listener)
  return () => {
    modeListeners.delete(listener)
  }
}

/** Notify mode observers; a failing listener must not break the switch. */
function notifyModes(change: ModeChange): void {
  for (const listener of modeListeners) {
    try {
      listener(change)
    } catch {
      /* a listener must not be able to break the user's mode */
    }
  }
}

/**
 * The user's explicit mode for a session, or undefined when they never chose.
 * A session restored from the legacy switch table counts as explicit research.
 * @param sessionId - session identity.
 * @returns the selection, or undefined when absent.
 */
export function selectedMode(sessionId: string): SessionMode | undefined {
  const stored = modes.get(sessionId)
  if (stored !== undefined) return stored
  return on.has(sessionId) ? 'research' : undefined
}

/**
 * Select one session's mode. Research keeps the legacy switch on; off and dev
 * clear it and drop any armed turn so a running research flow cannot continue.
 * @param sessionId - session identity.
 * @param mode - requested mode.
 * @returns the selected mode.
 */
export function selectMode(sessionId: string, mode: SessionMode): SessionMode {
  if (mode !== 'off' && mode !== 'research' && mode !== 'dev') {
    throw new Error('invalid session mode: ' + String(mode))
  }
  const previous = selectedMode(sessionId)
  modes.set(sessionId, mode)
  if (mode === 'research') on.add(sessionId)
  else {
    on.delete(sessionId)
    armed.delete(sessionId)
  }
  notifyModes({ sessionId, mode, previous })
  notify()
  return mode
}

/**
 * Resolve the mode that applies to a session under the current configuration.
 * `config.mode = off` and a disabled plugin win; an explicit selection wins
 * over alwaysOn; alwaysOn is only the research-only fallback for sessions
 * that never chose. Dev therefore requires an explicit selection.
 * @param sessionId - session identity.
 * @param config - validated plugin configuration.
 * @returns the effective mode.
 */
export function effectiveMode(
  sessionId: string,
  config: { enabled?: boolean; mode?: string; alwaysOn?: boolean },
): SessionMode {
  if (config.enabled === false) return 'off'
  if (config.mode === 'off') return 'off'
  const selected = selectedMode(sessionId)
  if (selected !== undefined) return selected
  return config.alwaysOn === true ? 'research' : 'off'
}

/**
 * Whether the existing research workflow owns this session.
 * @param sessionId - session identity.
 * @param config - validated plugin configuration.
 * @returns true only for research mode.
 */
export function researchActive(
  sessionId: string,
  config: { enabled?: boolean; mode?: string; alwaysOn?: boolean },
): boolean {
  return effectiveMode(sessionId, config) === 'research'
}

/**
 * Whether the user has switched COG-1 on for a session.
 * @param sessionId - session identity.
 * @returns the switch value.
 */
export function isOn(sessionId: string): boolean {
  return on.has(sessionId)
}

/**
 * Set the switch the user owns.
 * @param sessionId - session identity.
 * @param value - whether COG-1 stays on for this session.
 * @returns the value now in force.
 */
export function requestFor(sessionId: string, value: boolean): boolean {
  selectMode(sessionId, value ? 'research' : 'off')
  return value
}

/**
 * Record that a turn started under the switch. The switch itself is untouched:
 * it stays on until the user turns it off.
 * @param sessionId - session identity.
 * @param turn - the starting turn number.
 * @returns whether this turn is orchestrated.
 */
export function claimTurn(sessionId: string, turn: number): boolean {
  if (!on.has(sessionId)) return false
  armed.set(sessionId, turn)
  return true
}

/**
 * Whether a running turn started with the switch on.
 * @param sessionId - session identity.
 * @param turn - the turn asking.
 * @returns whether that turn is orchestrated.
 */
export function isArmed(sessionId: string, turn: number): boolean {
  return armed.get(sessionId) === turn
}

/**
 * Forget which turn last started, without changing the user's switch.
 * @param sessionId - session identity.
 * @param turn - the turn that ended.
 */
export function releaseTurn(sessionId: string, turn: number): void {
  if (armed.get(sessionId) === turn) armed.delete(sessionId)
}

/**
 * Describe the switch for one session.
 * @param sessionId - session identity.
 * @returns the switch value and the turn currently orchestrated, if any.
 */
export function describe(sessionId: string): { on: boolean; mode: SessionMode; armedTurn: number | null } {
  return {
    on: isOn(sessionId),
    mode: selectedMode(sessionId) ?? 'off',
    armedTurn: armed.get(sessionId) ?? null,
  }
}

/**
 * Turn every session off, for shutdown paths and tests.
 */
export function reset(): void {
  on.clear()
  armed.clear()
  modes.clear()
}

/**
 * The switch state as persisted data.
 * @returns the sessions currently switched on.
 */
export function snapshot(): string[] {
  return [...on]
}

/**
 * The mode table as persistable data: every explicit selection, including off
 * and dev, plus legacy on sessions treated as research. Stored in the existing
 * `switch` table as `{on, mode}` rows so no schema or storage migration is
 * needed.
 * @returns rows safe to `putRecord`.
 */
export function snapshotModes(): Record<string, SessionMode> {
  const result: Record<string, SessionMode> = {}
  for (const id of on) result[id] = 'research'
  for (const [id, mode] of modes) result[id] = mode
  return result
}

/**
 * Adopt persisted state at activation.
 *
 * The user owns this switch, so it has to outlive the Host process: without
 * this, a restart silently returns every session to off while the composer
 * button still shows "on" from its own memory, and the following turns run
 * un-orchestrated with no visible reason.
 * @param values - session ids read back from storage.
 */
export function hydrate(values: readonly string[]): void {
  on.clear()
  armed.clear()
  modes.clear()
  for (const value of values) {
    if (typeof value === 'string' && value !== '') on.add(value)
  }
}

/**
 * Adopt persisted mode rows at activation. Rows live in the same `switch`
 * table so old data and storage migrations are untouched: `{on:true}` from an
 * earlier build is research, `{on:true,mode:'research'}` is research, and
 * `{on:false,mode:'off'|'dev'}` records an explicit off/dev choice. Call after
 * `hydrate(Object.keys(table))`, which initially treats every key as on.
 * @param table - rows read back from storage.
 */
export function hydrateModes(table: unknown): void {
  if (table === null || typeof table !== 'object') return
  modes.clear()
  const seen = new Set<string>()
  for (const [id, row] of Object.entries(table as Record<string, unknown>)) {
    if (typeof id !== 'string' || id === '' || row === null || typeof row !== 'object') continue
    const candidate = row as { mode?: unknown; on?: unknown }
    let mode: SessionMode | undefined
    if (candidate.mode === 'off' || candidate.mode === 'research' || candidate.mode === 'dev') mode = candidate.mode
    else if (candidate.on === true) mode = 'research'
    else if (candidate.on === false) mode = 'off'
    if (mode === undefined) continue
    seen.add(id)
    modes.set(id, mode)
    if (mode === 'research') on.add(id)
    else {
      on.delete(id)
      armed.delete(id)
    }
  }
  // Drop rows hydrate() marked on but hydrateModes() could not interpret.
  for (const id of [...on]) {
    if (!seen.has(id)) on.delete(id)
  }
}

/** Per-session debug settings for the DSH floating panel
 * (RESEARCH-DELIVERY-PLAN §4.4). This store is independent from the
 * orchestration switch above: clearing or restoring settings never touches
 * the switch, and a closed session's record is never written into the
 * `switch` table.
 *
 * Values are session-scoped in memory first. The Host may mirror them into
 * the independent `settings` storage table (see `src/plugin.ts`); when no
 * persistence is available the record stays memory-only and is reported as
 * "仅本次运行有效" (ephemeral). Defaults: thinking `off`, no pressure-base
 * override (inherit the configured `answerBudgetChars`).
 */
export interface SessionSettings {
  /** Session the record belongs to. */
  sessionId: string
  /** M2 thinking mode for this session; `off` by default. */
  m2ThinkingMode: M2ThinkingMode
  /**
   * Pressure reference override in visible characters, or `undefined` to
   * inherit the configured `answerBudgetChars`. Always within 2000–200000
   * when set; out-of-range values are rejected, never clamped silently.
   */
  answerBudgetChars: number | undefined
  /** Monotonic revision for conflict detection across windows. */
  revision: number
  /** True while the record is memory-only (no storage round-trip yet). */
  ephemeral: boolean
}

/** Session settings keyed by session id. */
const settings = new Map<string, SessionSettings>()

/** Settings listeners, mirroring the switch `subscribe` contract. */
export type SettingsListener = (value: { sessions: string[] }) => void

const settingsListeners = new Set<SettingsListener>()

/** Notify settings observers; a failing listener never breaks settings. */
function notifySettings(): void {
  const value = { sessions: [...settings.keys()] }
  for (const listener of settingsListeners) {
    try {
      listener(value)
    } catch {
      /* a listener must not be able to break the user's settings */
    }
  }
}

/**
 * Observe settings changes so they can be written back to storage.
 * @param listener - called with the sessions holding overrides.
 * @returns the unsubscriber.
 */
export function subscribeSettings(listener: SettingsListener): () => void {
  settingsListeners.add(listener)
  return () => {
    settingsListeners.delete(listener)
  }
}

const THINKING_MODES: readonly string[] = ['off', 'key', 'full']

/**
 * Whether a value is a valid thinking mode.
 * @param value - untrusted input.
 * @returns true for `off`, `key` or `full`.
 */
export function isThinkingMode(value: unknown): value is M2ThinkingMode {
  return value === 'off' || value === 'key' || value === 'full'
}

/**
 * Read one session's settings, creating the default record on first use.
 * The default is `off` with no pressure override; sessions never share a
 * record object, so one session can never mutate another's settings.
 * @param sessionId - session identity.
 * @returns a copy of the session's settings.
 */
export function getSessionSettings(sessionId: string): SessionSettings {
  const existing = settings.get(sessionId)
  if (existing !== undefined) return { ...existing }
  return { sessionId, m2ThinkingMode: 'off', answerBudgetChars: undefined, revision: 0, ephemeral: true }
}

/**
 * The thinking-mode override for one session, if it set one.
 * Used by the planner so `plan()` resolves per session without touching
 * shared config. Returns `undefined` when the session follows the legacy
 * global `m2ReasoningEffort` (default `off`).
 * @param sessionId - session identity.
 * @returns the override, or `undefined` to inherit.
 */
export function getSessionThinkingMode(sessionId: string): M2ThinkingMode | undefined {
  const existing = settings.get(sessionId)
  if (existing === undefined) return undefined
  return existing.m2ThinkingMode
}

/**
 * Save one session's settings with optimistic revision checking.
 * Two windows editing the same session refresh first: a stale
 * `expectedRevision` is rejected with the current record instead of
 * overwriting the fresher value.
 * @param sessionId - session identity.
 * @param patch - fields to change; unknown fields are ignored.
 * @param expectedRevision - when given, must equal the current revision.
 * @returns the saved record, or the conflict with the current revision.
 */
export function updateSessionSettings(
  sessionId: string,
  patch: { m2ThinkingMode?: unknown; answerBudgetChars?: unknown },
  expectedRevision?: number,
): { ok: true; settings: SessionSettings } | { ok: false; error: string; current: SessionSettings } {
  const current = getSessionSettings(sessionId)
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    return { ok: false, error: `revision conflict: expected ${expectedRevision}, current is ${current.revision}; refresh first`, current }
  }
  const next: SessionSettings = { ...current, sessionId }
  if (patch.m2ThinkingMode !== undefined) {
    if (!isThinkingMode(patch.m2ThinkingMode)) {
      return { ok: false, error: `m2ThinkingMode must be one of ${THINKING_MODES.join('|')} (got ${JSON.stringify(patch.m2ThinkingMode)})`, current }
    }
    next.m2ThinkingMode = patch.m2ThinkingMode
  }
  if (patch.answerBudgetChars !== undefined && patch.answerBudgetChars !== null) {
    const value = patch.answerBudgetChars
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 2000 || value > 200000) {
      return { ok: false, error: `answerBudgetChars must be an integer between 2000 and 200000 (got ${JSON.stringify(value)})`, current }
    }
    next.answerBudgetChars = value
  } else if (patch.answerBudgetChars === null) {
    next.answerBudgetChars = undefined
  }
  next.revision = current.revision + 1
  settings.set(sessionId, { ...next })
  notifySettings()
  return { ok: true, settings: { ...next } }
}

/**
 * Clear one session's overrides back to the inherited configuration.
 * Only this session's record is touched; the orchestration switch keeps its
 * value, and no global default changes.
 * @param sessionId - session identity.
 * @returns the reset record.
 */
export function resetSessionSettings(sessionId: string): SessionSettings {
  const current = getSessionSettings(sessionId)
  const next: SessionSettings = {
    sessionId,
    m2ThinkingMode: 'off',
    answerBudgetChars: undefined,
    revision: current.revision + 1,
    ephemeral: current.ephemeral,
  }
  settings.set(sessionId, { ...next })
  notifySettings()
  return { ...next }
}

/**
 * Mark one session's record as persisted (a storage round-trip succeeded).
 * Memory remains authoritative; this only clears the "仅本次运行有效" mark.
 * @param sessionId - session identity.
 */
export function markSettingsPersisted(sessionId: string): void {
  const existing = settings.get(sessionId)
  if (existing === undefined || !existing.ephemeral) return
  settings.set(sessionId, { ...existing, ephemeral: false })
}

/**
 * The settings table as persistable data (one row per session with an
 * override record). Sessions without an explicit record are omitted.
 * @returns rows safe to `putRecord`.
 */
export function snapshotSettingsTable(): Record<string, { m2ThinkingMode: M2ThinkingMode; answerBudgetChars?: number; revision: number }> {
  const table: Record<string, { m2ThinkingMode: M2ThinkingMode; answerBudgetChars?: number; revision: number }> = {}
  for (const [id, record] of settings) {
    table[id] = record.answerBudgetChars === undefined
      ? { m2ThinkingMode: record.m2ThinkingMode, revision: record.revision }
      : { m2ThinkingMode: record.m2ThinkingMode, answerBudgetChars: record.answerBudgetChars, revision: record.revision }
  }
  return table
}

/**
 * Adopt persisted settings at activation, ignoring malformed rows so an old
 * or corrupt table can never break the switch or the session.
 * @param table - rows read back from storage.
 */
export function hydrateSettingsTable(table: unknown): void {
  if (table === null || typeof table !== 'object') return
  for (const [id, row] of Object.entries(table as Record<string, unknown>)) {
    if (typeof id !== 'string' || id === '') continue
    if (row === null || typeof row !== 'object') continue
    const candidate = row as { m2ThinkingMode?: unknown; answerBudgetChars?: unknown; revision?: unknown }
    if (!isThinkingMode(candidate.m2ThinkingMode)) continue
    let budget: number | undefined
    if (candidate.answerBudgetChars !== undefined) {
      if (typeof candidate.answerBudgetChars !== 'number'
        || !Number.isInteger(candidate.answerBudgetChars)
        || candidate.answerBudgetChars < 2000
        || candidate.answerBudgetChars > 200000) continue
      budget = candidate.answerBudgetChars
    }
    const revision = typeof candidate.revision === 'number' && Number.isInteger(candidate.revision) && candidate.revision >= 0
      ? candidate.revision
      : 0
    settings.set(id, { sessionId: id, m2ThinkingMode: candidate.m2ThinkingMode, answerBudgetChars: budget, revision, ephemeral: false })
  }
}

/**
 * Forget one session's settings record (session closed). Never touches the
 * orchestration switch.
 * @param sessionId - session identity.
 */
export function forgetSessionSettings(sessionId: string): void {
  if (settings.delete(sessionId)) notifySettings()
}

/** Receives the switch and mode state after every change. */
export type SwitchListener = (value: { on: string[]; modes: Record<string, SessionMode> }) => void

const listeners = new Set<SwitchListener>()

/**
 * Observe switch changes so they can be written back to storage.
 * @param listener - called with the new state.
 * @returns the unsubscriber.
 */
export function subscribe(listener: SwitchListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Notify observers; a persistence failure must never break the switch. */
function notify(): void {
  const value = { on: snapshot(), modes: snapshotModes() }
  for (const listener of listeners) {
    try {
      listener(value)
    } catch {
      /* a listener must not be able to break the user's switch */
    }
  }
}

