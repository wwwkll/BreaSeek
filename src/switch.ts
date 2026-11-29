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

