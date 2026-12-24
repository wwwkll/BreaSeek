/**
 * Coding mode V1 local SQLite store.
 *
 * `node:sqlite` is loaded lazily from `open()`, so ordinary chat never touches
 * SQLite. The database lives outside the project under the user's DSH data
 * directory (`~/.dsh/storages/cog1-dev.sqlite` by default); no database, index
 * or marker is written into the user's repository.
 *
 * The schema is the same design as `docs/06-研发模式V1/coding-mode-v1.sql`.
 * `user_version` guards upgrades: an unknown/newer version is refused instead
 * of being modified. A store that cannot be opened is reported to the caller;
 * the dev controller must fall back to session-local work, not crash the turn.
 */
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.ts'

const require = createRequire(import.meta.url)

/** Standard per-user database path. `DSH_HOME` is honored like the host does. */
export function defaultCodingDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== ''
    ? env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(home, 'storages', 'cog1-dev.sqlite')
}

export type TaskState = 'open' | 'done' | 'cancelled' | 'interrupted'
export type WaitReason = 'needs_user' | 'permission' | 'interrupted'
export type StageKind = 'investigate' | 'implement' | 'verify' | 'fix'
export type StageState = 'ready' | 'running' | 'reported' | 'accepted' | 'superseded' | 'cancelled' | 'interrupted'

export interface ProjectRow {
  pid: string
  kind: 'git' | 'dir'
  identityKey: string
}

export interface WorkspaceRow {
  wid: string
  pid: string
  rootKey: string
}

export interface TaskRow {
  tid: string
  ownerKey: string
  turnKey: string
  epoch: number
  planRev: number
  inputSeq: number
  state: TaskState
  waitReason: WaitReason | null
  resumeSid: string | null
}

export interface StageRow {
  tid: string
  sid: string
  planRev: number
  kind: StageKind
  state: StageState
  brief: any
  report: any | null
}

export interface TaskInputRow {
  iid: string
  tid: string
  seq: number | null
  turnKey: string
  epoch: number
  source: 'user' | 'plugin'
  kind: 'goal' | 'interjection' | 'continue'
  body: string
  receivedAt: number
  landingEpoch: number | null
}

export interface ObservationInput {
  tid: string
  sid: string
  wid: string
  eid: string
  eventKey: string
  kind: 'read' | 'change' | 'test' | 'instruction' | 'other'
  outcome: 'ok' | 'failed' | 'skipped' | 'unknown'
  note: string
  sampledAt: number
  files?: { relpath: string; digest: string }[]
}

export interface FileStateRow {
  wid: string
  relpath: string
  digest: string | null
  checkedAt: number
}

export interface OpenStoreOptions {
  /** Database file, or `:memory:` for tests. Defaults to `defaultCodingDatabasePath()`. */
  path?: string
  clock?: () => number
}

/** Throw with a stable prefix so callers can distinguish schema problems. */
export class CodingStoreError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'CodingStoreError'
    this.code = code
  }
}

const TASK_FIELDS: Record<string, string> = {
  state: 'state',
  waitReason: 'wait_reason',
  resumeSid: 'resume_sid',
  epoch: 'epoch',
  planRev: 'plan_rev',
  inputSeq: 'input_seq',
  turnKey: 'turn_key',
}

function asTask(row: any): TaskRow {
  return {
    tid: row.tid,
    ownerKey: row.owner_key,
    turnKey: row.turn_key,
    epoch: row.epoch,
    planRev: row.plan_rev,
    inputSeq: row.input_seq,
    state: row.state,
    waitReason: row.wait_reason ?? null,
    resumeSid: row.resume_sid ?? null,
  }
}

function asStage(row: any): StageRow {
  return {
    tid: row.tid,
    sid: row.sid,
    planRev: row.plan_rev,
    kind: row.kind,
    state: row.state,
    brief: JSON.parse(row.brief_json),
    report: row.report_json === null ? null : JSON.parse(row.report_json),
  }
}

function asInput(row: any): TaskInputRow {
  return {
    iid: row.iid,
    tid: row.tid,
    seq: row.seq ?? null,
    turnKey: row.turn_key,
    epoch: row.epoch,
    source: row.source,
    kind: row.kind,
    body: row.body,
    receivedAt: row.received_at,
    landingEpoch: row.landing_epoch ?? null,
  }
}

let savepointCounter = 0

/** One opened coding-mode database. All methods are synchronous. */
export class CodingStore {
  readonly path: string
  readonly db: any
  private readonly clock: () => number
  private depth = 0
  private closed = false

  private constructor(db: any, path: string, clock: () => number) {
    this.db = db
    this.path = path
    this.clock = clock
  }

  /**
   * Open (and if needed initialize) the database. A file's parent directory is
   * created under the user's data directory; `:memory:` is for tests only.
   */
  static async open(options: OpenStoreOptions = {}): Promise<CodingStore> {
    const path = options.path ?? defaultCodingDatabasePath()
    let sqlite: any
    try {
      sqlite = require('node:sqlite')
    } catch (error) {
      throw new CodingStoreError('unavailable', 'node:sqlite is unavailable: ' + String((error as Error)?.message ?? error))
    }
    if (typeof sqlite?.DatabaseSync !== 'function') {
      throw new CodingStoreError('unavailable', 'node:sqlite does not expose DatabaseSync')
    }
    if (path !== ':memory:') {
      try { mkdirSync(dirname(path), { recursive: true }) } catch (error) {
        throw new CodingStoreError('path', 'cannot create database directory: ' + String((error as Error)?.message ?? error))
      }
    }
    let db: any
    try {
      db = new sqlite.DatabaseSync(path)
    } catch (error) {
      throw new CodingStoreError('open', 'cannot open coding database: ' + String((error as Error)?.message ?? error))
    }
    try {
      db.exec('PRAGMA foreign_keys = ON;')
      try { db.exec('PRAGMA busy_timeout = 5000;') } catch { /* best effort */ }
      if (path !== ':memory:') {
        try { db.exec('PRAGMA journal_mode = WAL;') } catch { /* best effort */ }
      }
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
      if (version === 0) {
        db.exec(SCHEMA_SQL)
      } else if (version === SCHEMA_VERSION) {
        const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row: any) => String(row.name)))
        for (const table of ['project', 'workspace', 'task', 'task_scope', 'stage', 'task_input', 'observation', 'observed_file', 'file_state', 'knowledge', 'evidence_ref']) {
          if (!names.has(table)) {
            throw new CodingStoreError('schema', `coding database is missing table ${table}; refusing to modify it`)
          }
        }
      } else {
        throw new CodingStoreError('version', `unsupported coding database schema version ${version} (expected ${SCHEMA_VERSION})`)
      }
      return new CodingStore(db, path, options.clock ?? (() => Date.now()))
    } catch (error) {
      try { db.close() } catch { /* already closed */ }
      if (error instanceof CodingStoreError) throw error
      throw new CodingStoreError('schema', 'coding database schema setup failed: ' + String((error as Error)?.message ?? error))
    }
  }

  /** Close the connection; repeated calls are harmless. */
  close(): void {
    if (this.closed) return
    this.closed = true
    try { this.db.close() } catch { /* already closed */ }
  }

  /** Current time from the injected clock. */
  now(): number {
    return this.clock()
  }

  /**
   * Run `fn` in one short write transaction. Nested calls use savepoints so a
   * controller can group several store helpers without losing atomicity.
   */
  transaction<T>(fn: () => T): T {
    const outer = this.depth === 0
    const savepoint = outer ? '' : `cog_sp_${++savepointCounter}`
    try {
      this.db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
      this.depth += 1
      const result = fn()
      this.depth -= 1
      this.db.exec(outer ? 'COMMIT' : `RELEASE ${savepoint}`)
      return result
    } catch (error) {
      this.depth = Math.max(0, this.depth - 1)
      try { this.db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`) } catch { /* preserve original */ }
      throw error
    }
  }

  /** Find or register a project by its normalized identity key. */
  ensureProject(kind: 'git' | 'dir', identityKey: string): ProjectRow {
    if (typeof identityKey !== 'string' || identityKey.trim() === '') throw new CodingStoreError('input', 'empty project identity')
    const existing = this.db.prepare('SELECT pid, kind, identity_key FROM project WHERE kind=? AND identity_key=?').get(kind, identityKey)
    if (existing !== undefined) return { pid: existing.pid, kind: existing.kind, identityKey: existing.identity_key }
    const pid = `p-${globalThis.crypto.randomUUID()}`
    this.db.prepare('INSERT INTO project(pid,kind,identity_key) VALUES (?,?,?)').run(pid, kind, identityKey)
    return { pid, kind, identityKey }
  }

  /** Find or register a working tree under a project. */
  ensureWorkspace(pid: string, rootKey: string): WorkspaceRow {
    if (typeof rootKey !== 'string' || rootKey.trim() === '') throw new CodingStoreError('input', 'empty workspace root')
    const existing = this.db.prepare('SELECT wid, pid, root_key FROM workspace WHERE pid=? AND root_key=?').get(pid, rootKey)
    if (existing !== undefined) return { wid: existing.wid, pid: existing.pid, rootKey: existing.root_key }
    const wid = `w-${globalThis.crypto.randomUUID()}`
    this.db.prepare('INSERT INTO workspace(wid,pid,root_key) VALUES (?,?,?)').run(wid, pid, rootKey)
    return { wid, pid, rootKey }
  }

  /** Bind a workspace to a task's visible scope. */
  bindScope(tid: string, wid: string): void {
    this.db.prepare('INSERT OR IGNORE INTO task_scope(tid,wid) VALUES (?,?)').run(tid, wid)
  }

  /** Create a task. At most one unfinished task per owner is enforced by SQLite. */
  createTask(input: {
    tid?: string
    ownerKey: string
    turnKey: string
    epoch?: number
    planRev?: number
    state?: TaskState
    waitReason?: WaitReason | null
    resumeSid?: string | null
  }): TaskRow {
    if (!input.ownerKey || !input.turnKey) throw new CodingStoreError('input', 'ownerKey and turnKey are required')
    const tid = input.tid ?? `t-${globalThis.crypto.randomUUID()}`
    this.db.prepare(`INSERT INTO task(tid,owner_key,turn_key,epoch,plan_rev,input_seq,state,wait_reason,resume_sid)
      VALUES (?,?,?,?,?,0,?,?,?)`).run(
      tid, input.ownerKey, input.turnKey, input.epoch ?? 1, input.planRev ?? 0,
      input.state ?? 'open', input.waitReason ?? null, input.resumeSid ?? null,
    )
    return this.getTask(tid)!
  }

  /** Read one task. */
  getTask(tid: string): TaskRow | undefined {
    const row = this.db.prepare('SELECT * FROM task WHERE tid=?').get(tid)
    return row === undefined ? undefined : asTask(row)
  }

  /** The single open/interrupted task for a session, if any. */
  getUnfinishedTask(ownerKey: string): TaskRow | undefined {
    const row = this.db.prepare("SELECT * FROM task WHERE owner_key=? AND state IN ('open','interrupted')").get(ownerKey)
    return row === undefined ? undefined : asTask(row)
  }

  /** All unfinished tasks (startup reconciliation scans this list). */
  listUnfinishedTasks(): TaskRow[] {
    return this.db.prepare("SELECT * FROM task WHERE state IN ('open','interrupted') ORDER BY rowid").all().map(asTask)
  }

  /** Update selected task columns. State/wait/revision invariants stay in SQL. */
  updateTask(tid: string, patch: Partial<Pick<TaskRow, 'state' | 'waitReason' | 'resumeSid' | 'epoch' | 'planRev' | 'inputSeq' | 'turnKey'>>): TaskRow {
    const sets: string[] = []
    const values: unknown[] = []
    for (const [key, column] of Object.entries(TASK_FIELDS)) {
      if (!(key in patch)) continue
      sets.push(`${column}=?`)
      values.push((patch as Record<string, unknown>)[key] ?? null)
    }
    if (sets.length === 0) return this.getTask(tid)!
    values.push(tid)
    this.db.prepare(`UPDATE task SET ${sets.join(',')} WHERE tid=?`).run(...values)
    return this.getTask(tid)!
  }

  /** Create a stage (a dispatched piece of work) under a task. */
  createStage(input: {
    sid?: string
    tid: string
    planRev: number
    kind: StageKind
    brief: unknown
    state?: StageState
    report?: unknown
  }): StageRow {
    const sid = input.sid ?? `s-${globalThis.crypto.randomUUID()}`
    this.db.prepare(`INSERT INTO stage(tid,sid,plan_rev,kind,state,brief_json,report_json)
      VALUES (?,?,?,?,?,?,?)`).run(
      input.tid, sid, input.planRev, input.kind, input.state ?? 'ready',
      JSON.stringify(input.brief), input.report === undefined ? null : JSON.stringify(input.report),
    )
    return this.getStage(input.tid, sid)!
  }

  /** Read one stage. */
  getStage(tid: string, sid: string): StageRow | undefined {
    const row = this.db.prepare('SELECT * FROM stage WHERE tid=? AND sid=?').get(tid, sid)
    return row === undefined ? undefined : asStage(row)
  }

  /** All stages of a task in insertion order. */
  listStages(tid: string): StageRow[] {
    return this.db.prepare('SELECT * FROM stage WHERE tid=? ORDER BY rowid').all(tid).map(asStage)
  }

  /** Update a stage's state and/or report. */
  updateStage(tid: string, sid: string, patch: { state?: StageState; report?: unknown; brief?: unknown }): StageRow {
    const sets: string[] = []
    const values: unknown[] = []
    if (patch.state !== undefined) { sets.push('state=?'); values.push(patch.state) }
    if (patch.report !== undefined) { sets.push('report_json=?'); values.push(patch.report === null ? null : JSON.stringify(patch.report)) }
    if (patch.brief !== undefined) { sets.push('brief_json=?'); values.push(JSON.stringify(patch.brief)) }
    if (sets.length > 0) {
      values.push(tid, sid)
      this.db.prepare(`UPDATE stage SET ${sets.join(',')} WHERE tid=? AND sid=?`).run(...values)
    }
    return this.getStage(tid, sid)!
  }

  /**
   * Append a real user message to the task input ledger and increment
   * `task.input_seq` in the same transaction. `landingEpoch` is set only when
   * the caller has already processed it (e.g. the opening goal lands in epoch 1).
   */
  appendUserInput(tid: string, body: string, options: { kind?: 'goal' | 'interjection'; landingEpoch?: number | null; receivedAt?: number } = {}): TaskInputRow {
    if (typeof body !== 'string' || body.trim() === '') throw new CodingStoreError('input', 'task input body must be non-empty')
    return this.transaction(() => {
      const task = this.getTask(tid)
      if (task === undefined) throw new CodingStoreError('input', 'task does not exist')
      const seq = task.inputSeq + 1
      const iid = `i-${globalThis.crypto.randomUUID()}`
      const kind = options.kind ?? 'interjection'
      const landing = options.landingEpoch === undefined ? null : options.landingEpoch
      this.db.prepare(`INSERT INTO task_input(iid,tid,seq,turn_key,epoch,source,kind,body,received_at,landing_epoch)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
        iid, tid, seq, task.turnKey, task.epoch, 'user', kind, body,
        options.receivedAt ?? this.now(), landing,
      )
      this.updateTask(tid, { inputSeq: seq })
      return this.getInput(iid)!
    })
  }

  /**
   * Record a Continue control input without incrementing `input_seq` and
   * without changing `turn_key`/`epoch`. It is a plugin record, not a user
   * message; callers must still validate the resume conditions.
   */
  appendContinueInput(tid: string, receivedAt?: number): TaskInputRow {
    return this.transaction(() => {
      const task = this.getTask(tid)
      if (task === undefined) throw new CodingStoreError('input', 'task does not exist')
      const iid = `i-${globalThis.crypto.randomUUID()}`
      this.db.prepare(`INSERT INTO task_input(iid,tid,seq,turn_key,epoch,source,kind,body,received_at,landing_epoch)
        VALUES (?,?,NULL,?,?,'plugin','continue',?,?,?)`).run(
        iid, tid, task.turnKey, task.epoch, '用户点击继续', receivedAt ?? this.now(), task.epoch,
      )
      return this.getInput(iid)!
    })
  }

  /** Read one input record. */
  getInput(iid: string): TaskInputRow | undefined {
    const row = this.db.prepare('SELECT * FROM task_input WHERE iid=?').get(iid)
    return row === undefined ? undefined : asInput(row)
  }

  /** Real user inputs that have not yet been processed into a target epoch. */
  pendingUserInputs(tid: string): TaskInputRow[] {
    return this.db.prepare('SELECT * FROM task_input WHERE tid=? AND source=\'user\' AND landing_epoch IS NULL ORDER BY seq').all(tid).map(asInput)
  }

  /** All inputs for a task in insertion order (matches the conversation order). */
  listInputs(tid: string): TaskInputRow[] {
    return this.db.prepare('SELECT * FROM task_input WHERE tid=? ORDER BY rowid').all(tid).map(asInput)
  }

  /** Mark pending user inputs as processed at `epoch`. */
  landUserInputs(tid: string, epoch: number): number {
    const result = this.db.prepare('UPDATE task_input SET landing_epoch=? WHERE tid=? AND source=\'user\' AND landing_epoch IS NULL AND epoch<=?').run(epoch, tid, epoch)
    return Number(result.changes)
  }

  /**
   * Insert one observation and its file bindings. Duplicate `(tid, sid,
   * event_key)` or `(tid, wid, eid)` rows are ignored and return false, so
   * replayed/compacted tool events cannot be double counted.
   */
  insertObservation(input: ObservationInput): boolean {
    return this.transaction(() => {
      const result = this.db.prepare(`INSERT OR IGNORE INTO observation(tid,sid,wid,eid,event_key,kind,outcome,note,sampled_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
        input.tid, input.sid, input.wid, input.eid, input.eventKey, input.kind, input.outcome, input.note, input.sampledAt,
      )
      if (Number(result.changes) === 0) return false
      for (const file of input.files ?? []) {
        if (typeof file.relpath !== 'string' || file.relpath === '' || typeof file.digest !== 'string' || file.digest === '') continue
        this.db.prepare('INSERT OR IGNORE INTO observed_file(tid,wid,eid,relpath,digest) VALUES (?,?,?,?,?)').run(
          input.tid, input.wid, input.eid, file.relpath, file.digest,
        )
      }
      return true
    })
  }

  /**
   * Update an observation created before its tool result returned. Used to turn
   * an `unknown` attempt into `ok`/`failed`; an unreturned call stays unknown so
   * a restarted Continue can refuse to guess what happened.
   */
  updateObservation(tid: string, wid: string, eid: string, patch: { outcome?: 'ok' | 'failed' | 'skipped' | 'unknown'; note?: string }): boolean {
    const sets: string[] = []
    const values: unknown[] = []
    if (patch.outcome !== undefined) { sets.push('outcome=?'); values.push(patch.outcome) }
    if (patch.note !== undefined) { sets.push('note=?'); values.push(patch.note) }
    if (sets.length === 0) return false
    values.push(tid, wid, eid)
    const result = this.db.prepare(`UPDATE observation SET ${sets.join(',')} WHERE tid=? AND wid=? AND eid=?`).run(...values)
    return Number(result.changes) > 0
  }

  /** Attach one observed file binding to an existing observation. */
  insertObservedFile(tid: string, wid: string, eid: string, relpath: string, digest: string): boolean {
    if (typeof relpath !== 'string' || relpath === '' || typeof digest !== 'string' || digest === '') return false
    const result = this.db.prepare('INSERT OR IGNORE INTO observed_file(tid,wid,eid,relpath,digest) VALUES (?,?,?,?,?)').run(tid, wid, eid, relpath, digest)
    return Number(result.changes) > 0
  }

  /** Observations for one stage, oldest first. */
  listObservations(tid: string, sid: string): {
    eid: string; wid: string; eventKey: string; kind: string; outcome: string; note: string; sampledAt: number
  }[] {
    return this.db.prepare('SELECT * FROM observation WHERE tid=? AND sid=? ORDER BY rowid').all(tid, sid)
      .map((row: any) => ({
        eid: row.eid, wid: row.wid, eventKey: row.event_key, kind: row.kind, outcome: row.outcome, note: row.note, sampledAt: row.sampled_at,
      }))
  }

  /** The newest task for an owner, including finished/cancelled ones (for clearer Continue reasons). */
  latestTask(ownerKey: string): TaskRow | undefined {
    const row = this.db.prepare('SELECT * FROM task WHERE owner_key=? ORDER BY rowid DESC LIMIT 1').get(ownerKey)
    return row === undefined ? undefined : asTask(row)
  }

  /** Observed files for one observation. */
  observedFiles(tid: string, wid: string, eid: string): { relpath: string; digest: string }[] {
    return this.db.prepare('SELECT relpath,digest FROM observed_file WHERE tid=? AND wid=? AND eid=? ORDER BY relpath').all(tid, wid, eid)
      .map((row: any) => ({ relpath: row.relpath, digest: row.digest }))
  }

  /** Update the recent file-state cache. A null digest means the file is not reliably known. */
  setFileState(wid: string, relpath: string, digest: string | null, checkedAt = this.now()): void {
    this.db.prepare(`INSERT INTO file_state(wid,relpath,digest,checked_at) VALUES (?,?,?,?)
      ON CONFLICT(wid,relpath) DO UPDATE SET digest=excluded.digest, checked_at=excluded.checked_at`).run(wid, relpath, digest, checkedAt)
  }

  /** Read the recent file-state cache. */
  getFileState(wid: string, relpath: string): FileStateRow | undefined {
    const row = this.db.prepare('SELECT * FROM file_state WHERE wid=? AND relpath=?').get(wid, relpath)
    return row === undefined ? undefined : { wid: row.wid, relpath: row.relpath, digest: row.digest ?? null, checkedAt: row.checked_at }
  }
}
