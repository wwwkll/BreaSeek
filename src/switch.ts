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
  if (value) on.add(sessionId)
  else {
    on.delete(sessionId)
    armed.delete(sessionId)
  }
  notify()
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
export function describe(sessionId: string): { on: boolean; armedTurn: number | null } {
  return {
    on: isOn(sessionId),
    armedTurn: armed.get(sessionId) ?? null,
  }
}

/**
 * Turn every session off, for shutdown paths and tests.
 */
export function reset(): void {
  on.clear()
  armed.clear()
}

/**
 * The switch state as persisted data.
 * @returns the sessions currently switched on.
 */
export function snapshot(): string[] {
  return [...on]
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
  for (const value of values) {
    if (typeof value === 'string' && value !== '') on.add(value)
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

/** Receives the switch state after every change. */
export type SwitchListener = (value: { on: string[] }) => void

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
  const value = { on: snapshot() }
  for (const listener of listeners) {
    try {
      listener(value)
    } catch {
      /* a listener must not be able to break the user's switch */
    }
  }
}

