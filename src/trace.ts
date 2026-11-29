/**
 * Experiment trace: append-only JSONL evidence for an orchestrated session.
 *
 * The tracer records the facts a COG-1 acceptance run needs (model selection per
 * step, first-token time per attempt, planner request timing and usage, plan
 * versions, gate waits). A session whose composer switch is off is not traced:
 * otherwise an ordinary coding turn would be duplicated as a large passive M1
 * log even though BreaSeek never orchestrated it. `sessionFilter` is the
 * authoritative gate; the plugin connects it to the per-session switch.
 */
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_DIR = dirname(dirname(fileURLToPath(import.meta.url)))

/** One recorded fact. */
export interface TraceRecord {
  ts: number
  kind: string
  [field: string]: unknown
}

/** Per-session JSONL writer. */
export class Tracer {
  private readonly enabled: boolean
  private readonly directory: string
  private readonly retentionDays: number
  private readonly seen = new Set<string>()
  private sessionFilter: (sessionId: string) => boolean = () => true

  constructor(enabled: boolean, directory: string, retentionDays = 7) {
    this.enabled = enabled
    this.directory = directory === '' ? join(PLUGIN_DIR, 'traces') : directory
    this.retentionDays = retentionDays
    if (this.enabled) {
      try {
        mkdirSync(this.directory, { recursive: true })
        this.prune()
      } catch {
        /* a read-only profile must not break the turn */
      }
    }
  }

  /**
   * Only trace sessions the user actually armed. A disabled session must not
   * grow a passive M1 transcript merely because the plugin is installed.
   * @param filter - predicate over durable session ids.
   */
  setSessionFilter(filter: (sessionId: string) => boolean): void {
    this.sessionFilter = filter
  }

  /** Where this tracer writes. */
  get path(): string {
    return this.directory
  }

  /**
   * Append one record for a session.
   * @param sessionId - durable session identity.
   * @param kind - event kind.
   * @param fields - event payload.
   */
  record(sessionId: string, kind: string, fields: Record<string, unknown> = {}): void {
    if (!this.enabled) return
    try {
      if (!this.sessionFilter(sessionId)) return
    } catch {
      /* an unreadable switch state must not create a trace */
      return
    }
    // Identity fields come last so a payload field named `kind` cannot
    // masquerade as the event kind in the exported log.
    const line = JSON.stringify({ ...fields, ts: Date.now(), kind, sessionId }, redactDiagnostic)
    try {
      appendFileSync(join(this.directory, `${sanitize(sessionId)}.jsonl`), `${line}\n`, 'utf8')
    } catch {
      /* tracing is best effort */
    }
  }

  /**
   * Record a fact once per key, so repeated listener calls cannot inflate a metric.
   * @param key - dedupe key.
   * @param sessionId - durable session identity.
   * @param kind - event kind.
   * @param fields - event payload.
   */
  once(key: string, sessionId: string, kind: string, fields: Record<string, unknown> = {}): void {
    if (!this.enabled) return
    // Do not burn the one-shot key while the session is unarmed: if the user
    // turns the switch on later, the build/config fact must still be written.
    try {
      if (!this.sessionFilter(sessionId)) return
    } catch {
      return
    }
    if (this.seen.has(key)) return
    this.seen.add(key)
    this.record(sessionId, kind, fields)
  }

  /**
   * Delete trace files older than `retentionDays`. Best effort: a locked or
   * unreadable file is skipped, never allowed to break the turn. `0` disables
   * retention, and non-JSONL files are never touched.
   */
  private prune(): void {
    if (this.retentionDays <= 0) return
    const cutoff = Date.now() - this.retentionDays * 24 * 60 * 60 * 1000
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch {
      return
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const path = join(this.directory, name)
      try {
        if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true })
      } catch {
        /* best effort; a file in use stays for the next run */
      }
    }
  }
}

/** Redact credentials while retaining usage counters and ordinary evidence. */
export function redactDiagnostic(key: string, value: unknown): unknown {
  if (/^(api[_-]?key|access[_-]?token|refresh[_-]?token|password|authorization|secret|credentials?)$/i.test(key)) return '[REDACTED]'
  if (typeof value !== 'string') return value
  return value.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|password|secret)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[REDACTED]')
}

/** Keep a session id usable as a file name. */
function sanitize(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
}
