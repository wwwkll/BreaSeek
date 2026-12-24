/**
 * Coding mode V1 controller: the program-owned stage loop.
 *
 * M1 stays on the native Agent Loop and owns tools. This controller only:
 * - claims a dev turn before M1 starts and asks M2 for the first assignment;
 * - records M1's public handoff and actual tool evidence;
 * - asks M2 once for a stage review, then either steers the next stage or ends;
 * - persists tasks/stages through the local SQLite store.
 *
 * Prompt assembly happens before `agent/pre-step` (verified in G0), so the
 * static M1.BASE lives in the system-prompt section and the per-stage notice is
 * appended to the step's messages. Next stages use `agent.steer` inside
 * `agent/turn-stopping`; no tool set is reused after a step releases it.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { StreamObserver } from '../observer.ts'
import { Planner } from '../planner.ts'
import { internalControl, textOf } from '../util.ts'
import { effectiveMode, subscribeModes } from '../switch.ts'
import type { CogConfig } from '../config.ts'
import type { SessionMode } from '../switch.ts'
import { CodingStore } from './store.ts'
import type { StageKind, StageRow, TaskRow, WaitReason } from './store.ts'
import { acceptResult, checkReply, makeM1, makeM2 } from './prompts.ts'
import { PROMPT_BLOCKS } from './prompt-text.ts'
import {
  exportKnowledgeMarkdown, knowledgeTopic, publishProjectKnowledge, publishStageKnowledge, querySharedKnowledge,
} from './knowledge.ts'
import { AdviceGate, acceptAdvice, adviceData, scopeOutsideSignal, writeConflictSignal } from './advice.ts'
import type { AdviceSignal } from './advice.ts'
import { collectTaskMetrics, writeTaskMetrics } from './metrics.ts'
import type { M2CallMetric, MetricsHints, TaskMetricsRecord } from './metrics.ts'
import { collectFileMaterials } from './material-runtime.ts'
import type { ReadMaterialResult } from './material-runtime.ts'
import { materialWindow, materialsReady } from './materials.ts'

export interface WorkspaceInfo {
  kind: 'git' | 'dir'
  identityKey: string
  rootKey: string
  root: string
  topLevel?: string
}

export interface DevPlanner {
  plan(request: any): Promise<any>
}

export interface DevControllerOptions {
  /** Resolve the session's authorized workspace (wired to scope.ts in plugin.ts). */
  resolveScope: (agent: any) => WorkspaceInfo | Promise<WorkspaceInfo>
  /** Test hooks: memory store and scripted M2. */
  openStore?: () => Promise<CodingStore>
  planner?: DevPlanner
  clock?: () => number
  maxStartMs?: number
  maxReviewMs?: number
  /** Set false in non-knowledge tests so archive M2 calls do not consume scripted replies. */
  archiveKnowledge?: boolean
  /** Policy-checked reader for explicit user-mentioned files (plugin wires ctx.tools.execute). */
  readMaterialText?: (agent: any, relpath: string, signal?: AbortSignal) => Promise<ReadMaterialResult>
}

interface ToolAttempt {
  name: string
  args: any
  /** Pre-created observation id; an unreturned call stays `unknown` for restart checks. */
  eid?: string
  kind?: 'read' | 'change' | 'test' | 'other'
  rel?: string
  note?: string
}

interface ToolCapture extends ToolAttempt {
  callId: string
  isError: boolean
  result: any
}

interface DevTurn {
  turn: number
  sessionId: string
  ownerKey: string
  agent: any
  workspace: WorkspaceInfo & { pid: string; wid: string }
  task: TaskRow
  stage?: StageRow
  assignment?: any
  planRev: number
  epoch: number
  inputSeq: number
  request: string
  observer: StreamObserver
  pendingCalls: Map<string, ToolAttempt>
  captures: ToolCapture[]
  final: boolean
  fallback: boolean
  fallbackUsed: boolean
  abort: AbortController
  requestId: string
  /** Filled once the first notice/fallback is built; only used by tests/diagnostics. */
  notice?: string
  fallbackNotice: (turn: DevTurn) => string
  /** Keep the task as-is when M1 falls back because restart state is unknown. */
  preserveTask?: boolean
  /** Evidence-gated advice state, lazily created per stage. */
  adviceSignals?: AdviceSignal[]
  adviceGate?: AdviceGate
  /** Last observed read/change digest per relpath, for write-conflict signals. */
  reads?: Map<string, { eid: string; digest: string }>
  /** Explicit-file material snapshot for this task (G6 partial). */
  materialDocs?: any[]
  materialView?: any
  /** Blocks already read in this task, so a later decision does not re-fetch them. */
  materialSeen?: Map<string, Set<string>>
  /** Last committed assistant text from `session/event`, used when stream frames are absent. */
  sessionText?: string
}

interface PendingResume {
  ownerKey: string
  workspace: WorkspaceInfo & { pid: string; wid: string }
  task: TaskRow
  stage: StageRow
  assignment: any
  request: string
  final: boolean
  notice: string
  materialDocs?: any[]
  materialView?: any
}

export interface DevStatus {
  active: boolean
  turn: number | null
  stage: StageKind | null
  state: string | null
  fallback: boolean
}

const TEXT = (value: any): string => {
  try { return textOf(value ?? '').trim() } catch { return '' }
}

function humanText(messages: any[]): string {
  if (!Array.isArray(messages)) return ''
  const parts: string[] = []
  for (const message of messages) {
    if (message?.source?.kind !== 'user') continue
    const text = TEXT(message.content)
    if (text !== '') parts.push(text)
  }
  return parts.join('\n\n')
}

function parseReply(text: string): any | undefined {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed)
  const body = fenced ? fenced[1].trim() : trimmed
  try { return JSON.parse(body) } catch { return undefined }
}

/** Normalized short id for a user/business message; only used for turn_key. */
function turnKey(seq: number): string {
  return `turn-${seq}-${globalThis.crypto.randomUUID()}`
}

export class DevController {
  private readonly ctx: any
  private readonly config: CogConfig
  private readonly log: (message: string, ...args: unknown[]) => void
  private readonly options: DevControllerOptions
  private readonly active = new Map<any, DevTurn>()
  private readonly pendingResume = new Map<any, PendingResume>()
  private readonly continuing = new Set<string>()
  private readonly pendingArchives = new Set<Promise<void>>()
  private readonly metricsHints = new Map<string, MetricsHints>()
  private readonly planner: DevPlanner
  private store: CodingStore | undefined
  private storeFailure: string | undefined
  private offs: (() => void)[] = []

  constructor(ctx: any, config: CogConfig, log: (message: string, ...args: unknown[]) => void, options: DevControllerOptions) {
    this.ctx = ctx
    this.config = config
    this.log = log
    this.options = options
    this.planner = options.planner ?? new Planner(ctx, config, log)
  }

  /** Attach listeners; returns the disposer. */
  attach(): () => void {
    this.offs = [
      this.ctx.on('agent/pre-step', async (payload: any, next: () => Promise<any>) => this.onPreStep(payload, next)),
      this.ctx.on('agent/assistant-stream', (payload: any) => this.onStream(payload)),
      // Headless/direct drivers do not publish `agent/assistant-stream`; the
      // committed `assistant/message` session event still carries the final text.
      this.ctx.on('session/event', (session: any, event: any) => {
        try { this.onSessionEvent(session, event) } catch { /* observation must not break the session */ }
      }),
      this.ctx.on('tools/pre-execute', async (exec: any, next: () => Promise<any>) => {
        try { await this.onToolAttempt(exec) } catch { /* evidence must not alter policy */ }
        return next()
      }),
      this.ctx.on('tools/result', (exec: any, result: any) => this.onToolResult(exec, result)),
      this.ctx.on('agent/turn-stopping', async (payload: any) => {
        try { await this.onTurnStopping(payload) } catch (error) { this.log('coding turn-stopping failed: %s', String((error as Error)?.message ?? error)) }
      }),
    ]
    this.offs.push(subscribeModes(change => {
      if (change.previous === 'dev' && change.mode !== 'dev') {
        // Leaving dev cancels future/in-flight work immediately. The current
        // turn keeps running natively; this controller never injects again.
        void this.cancelSession(change.sessionId, 'mode-changed')
      }
    }))
    return () => {
      for (const off of this.offs.splice(0)) { try { off() } catch { /* already disposed */ } }
      for (const agent of [...this.active.keys()]) void this.cancelTurn(agent, 'controller-disposed')
      try { this.store?.close() } catch { /* already closed */ }
      this.store = undefined
    }
  }

  /** Static M1 prompt for the dev mode section, or '' outside dev. */
  sectionText(agent: any): string {
    return this.isActive(agent) ? PROMPT_BLOCKS['M1.BASE'] : ''
  }

  /** Status snapshot for diagnostics/status tools. */
  status(agent: any): DevStatus {
    const turn = this.active.get(agent)
    if (turn === undefined) return { active: false, turn: null, stage: null, state: null, fallback: false }
    return {
      active: true,
      turn: turn.turn,
      stage: turn.assignment?.kind ?? null,
      state: turn.fallback ? 'fallback' : turn.stage?.state ?? null,
      fallback: turn.fallback,
    }
  }

  /** Test/diagnostic access to the lazy store. */
  async getStore(): Promise<CodingStore> {
    if (this.store !== undefined) return this.store
    if (this.storeFailure !== undefined) throw new Error(this.storeFailure)
    try {
      const store = this.options.openStore !== undefined
        ? await this.options.openStore()
        : await CodingStore.open({ clock: this.options.clock })
      this.store = store
      return store
    } catch (error) {
      this.storeFailure = String((error as Error)?.message ?? error)
      throw error
    }
  }

  /** Cancel one session's active turn and any unfinished task it owns. */
  async cancelSession(sessionId: string, reason: string): Promise<void> {
    for (const [agent, turn] of [...this.active]) {
      if (turn.sessionId === sessionId) await this.cancelTurn(agent, reason)
    }
    for (const [agent, pending] of [...this.pendingResume]) {
      if (pending.ownerKey === 'cog1:' + sessionId) this.pendingResume.delete(agent)
    }
    try {
      const store = await this.getStore()
      const task = store.getUnfinishedTask('cog1:' + sessionId)
      if (task !== undefined) {
        store.transaction(() => {
          for (const stage of store.listStages(task.tid)) {
            if (stage.state === 'running' || stage.state === 'reported' || stage.state === 'ready') {
              store.updateStage(task.tid, stage.sid, { state: 'cancelled' })
            }
          }
          store.updateTask(task.tid, { state: 'cancelled', waitReason: null, resumeSid: null })
        })
      }
    } catch (error) {
      this.log('coding cancel without store: %s', String((error as Error)?.message ?? error))
    }
  }

  /** Per-owner lock file next to the database: lets a restarted process tell whether another live instance may own a task. */
  private lockPath(ownerKey: string): string | undefined {
    const path = this.store?.path
    if (!path || path === ':memory:') return undefined
    return join(dirname(path), `cog1-dev-${createHash('sha1').update(ownerKey).digest('hex').slice(0, 16)}.lock`)
  }

  private writeOwnerLock(ownerKey: string): void {
    const path = this.lockPath(ownerKey)
    if (path === undefined) return
    try { writeFileSync(path, JSON.stringify({ pid: process.pid, ownerKey, at: Date.now() })) } catch { /* best effort */ }
  }

  private clearOwnerLock(ownerKey: string): void {
    const path = this.lockPath(ownerKey)
    if (path === undefined) return
    try { if (existsSync(path)) unlinkSync(path) } catch { /* best effort */ }
  }

  /** True only when another live process holds the owner lock; a dead pid is stale. */
  private otherInstanceAlive(ownerKey: string): boolean {
    const path = this.lockPath(ownerKey)
    if (path === undefined || !existsSync(path)) return false
    try {
      const info = JSON.parse(readFileSync(path, 'utf8'))
      const pid = Number(info?.pid)
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
      try { process.kill(pid, 0); return true } catch (error) { return (error as any)?.code === 'EPERM' }
    } catch { return false }
  }

  /**
   * A task left open with a running/reported stage by a previous process becomes
   * interrupted. Skipped while this process has an active turn/pending resume or
   * another live instance holds the owner lock.
   */
  async reconcileOwner(ownerKey: string): Promise<void> {
    if ([...this.active.values()].some(turn => turn.ownerKey === ownerKey)) return
    if ([...this.pendingResume.values()].some(item => item.ownerKey === ownerKey)) return
    if (this.otherInstanceAlive(ownerKey)) return
    const store = await this.getStore()
    const task = store.getUnfinishedTask(ownerKey)
    if (task === undefined || task.state !== 'open') return
    const stages = store.listStages(task.tid)
    const running = stages.find(stage => stage.state === 'running')
    const reported = stages.find(stage => stage.state === 'reported')
    const candidate = running ?? reported
    if (candidate === undefined) return
    store.transaction(() => {
      if (running !== undefined) store.updateStage(task.tid, running.sid, { state: 'interrupted' })
      store.updateTask(task.tid, { state: 'interrupted', waitReason: 'interrupted', resumeSid: candidate.sid })
    })
  }

  /** True when the interrupted task has an unreturned write/test call whose effect is unknown. */
  private hasUnknownEffect(tid: string, sid: string | null): boolean {
    const store = this.store
    if (store === undefined || sid === null) return false
    return store.listObservations(tid, sid).some(obs => obs.outcome === 'unknown' && (obs.kind === 'change' || obs.kind === 'test'))
  }

  private isActive(agent: any): boolean {
    const sid = this.sessionId(agent)
    if (sid === '') return false
    if (this.skip(agent)) return false
    return effectiveMode(sid, this.config) === 'dev'
  }

  private sessionId(agent: any): string {
    return String(agent?.id ?? agent?.session?.id ?? '')
  }

  private skip(agent: any): boolean {
    if (!this.config.skipSubagents) return false
    try {
      const subagents = this.ctx.get?.('subagents')
      if (subagents === undefined) return false
      return subagents.rootOf(agent) !== agent
    } catch { return false }
  }

  private async onPreStep(payload: any, next: () => Promise<any>): Promise<any> {
    const decision = await next()
    if (decision?.kind === 'reject') return decision
    const agent = payload.agent
    if (agent === undefined) return decision
    // A Continue resumes an already-created stage; the follow-up message already
    // carries M1.RESTORE or the next assignment, so no M2.START is run here.
    const resuming = this.pendingResume.get(agent)
    if (resuming !== undefined) {
      this.pendingResume.delete(agent)
      if (payload.step === 1 && this.isActive(agent)) {
        const turn = await this.resumeTurn(resuming, agent, payload)
        if (turn !== null) {
          this.active.set(agent, turn)
          return decision
        }
      }
    }
    const current = this.active.get(agent)
    if (current !== undefined && current.turn === payload.turn) {
      // Same turn, later step: a new real user message is an interjection. Record
      // it, invalidate old M2 results and append M1.INTERJECT before M1 continues.
      let result: any = decision
      const human = humanText(decision.messages)
      if (human !== '') {
        try {
          const notice = await this.recordInterjection(agent, current, human)
          if (notice !== '') {
            result = { ...result, messages: [...result.messages, internalControl(0, 1, notice, 'COG-1 coding interjection')] }
          }
        } catch (error) {
          this.log('coding interjection failed: %s', String((error as Error)?.message ?? error))
        }
      }
      // Evidence-gated supervision: only a concrete program signal reaches M2.
      try {
        const hint = await this.maybeAdvise(agent, current)
        if (hint !== '') {
          result = { ...result, messages: [...result.messages, internalControl(0, 1, hint, 'COG-1 coding hint')] }
        }
      } catch (error) {
        this.log('coding advice skipped: %s', String((error as Error)?.message ?? error))
      }
      return result
    }
    // A different turn while an old dev turn is still tracked: cancel it first.
    if (current !== undefined) await this.cancelTurn(agent, 'superseded-by-new-turn')
    if (payload.step !== 1 || !this.isActive(agent)) return decision
    const goal = humanText(decision.messages)
    if (goal === '') return decision
    let turn: DevTurn
    try {
      turn = await this.beginTurn(agent, payload, goal, decision.messages)
    } catch (error) {
      this.log('coding start failed: %s', String((error as Error)?.message ?? error))
      return decision
    }
    this.active.set(agent, turn)
    const noticeId = `cog-coding-${turn.turn}-${turn.requestId}`
    return {
      ...decision,
      messages: [...decision.messages, internalControl(0, 1, turn.notice ?? turn.fallbackNotice(turn), noticeId)],
    } as any
  }

  /** Reattach a turn that a Continue follow-up has already prepared. */
  private async resumeTurn(pending: PendingResume, agent: any, payload: any): Promise<DevTurn | null> {
    const store = this.store
    if (store === undefined) return null
    const task = store.getTask(pending.task.tid)
    if (task === undefined || task.state !== 'open') return null
    const liveStage = store.getStage(task.tid, pending.stage.sid)
    if (liveStage === undefined || liveStage.state !== 'running') return null
    this.writeOwnerLock(pending.ownerKey)
    const turn: DevTurn = {
      turn: payload.turn,
      sessionId: this.sessionId(agent),
      ownerKey: pending.ownerKey,
      agent,
      workspace: pending.workspace,
      task,
      stage: liveStage,
      assignment: pending.assignment,
      planRev: task.planRev,
      epoch: task.epoch,
      inputSeq: task.inputSeq,
      request: pending.request,
      observer: new StreamObserver(),
      pendingCalls: new Map(),
      captures: [],
      final: pending.final,
      fallback: false,
      fallbackUsed: false,
      abort: new AbortController(),
      requestId: `m2-${globalThis.crypto.randomUUID()}`,
      notice: pending.notice,
      fallbackNotice: () => '',
    }
    turn.fallbackNotice = () => this.fallbackNotice(turn)
    turn.materialDocs = pending.materialDocs
    turn.materialView = pending.materialView
    if (pending.materialView !== undefined) this.rememberMaterialView(turn, pending.materialView)
    return turn
  }

  /** Record a mid-turn real user message and return the M1.INTERJECT notice. */
  private async recordInterjection(agent: any, turn: DevTurn, human: string): Promise<string> {
    const store = this.store
    if (store === undefined) return ''
    const input = store.appendUserInput(turn.task.tid, human, { kind: 'interjection' })
    const task = store.getTask(turn.task.tid)!
    turn.task = task
    turn.inputSeq = task.inputSeq
    const pending = store.pendingUserInputs(task.tid)
    const ledger = this.ledgerFor(turn, [], pending)
    return makeM1({
      op: 'interject', devMode: true,
    }, {
      newInputs: pending.map(row => ({ seq: row.seq, text: row.body })),
      ledger,
    })!.notice
  }

  /** Build M2-facing facts from persisted successful observations of one stage. */
  private factsFromObservations(tid: string, sid: string): { id: string; wid: string; kind: string; note: string; location?: string; status: string }[] {
    const store = this.store
    if (store === undefined) return []
    const facts: any[] = []
    for (const obs of store.listObservations(tid, sid)) {
      if (obs.outcome !== 'ok' || obs.kind === 'other') continue
      const files = store.observedFiles(tid, obs.wid, obs.eid)
      facts.push({ id: obs.eid, wid: obs.wid, kind: obs.kind, note: obs.note, location: files[0]?.relpath, status: obs.outcome })
    }
    return facts
  }

  /** Collect explicit file materials; no reader configured means no material snapshot. */
  private async collectMaterials(agent: any, workspaceRoot: string, texts: string[], signal?: AbortSignal): Promise<any[]> {
    if (this.options.readMaterialText === undefined) return []
    const text = texts.filter(part => typeof part === 'string' && part.trim() !== '').join('\n')
    if (text.trim() === '') return []
    try {
      const collected = await collectFileMaterials({
        text, workspaceRoot,
        readText: (relpath, readSignal) => this.options.readMaterialText!(agent, relpath, readSignal ?? signal),
        signal,
      })
      if (collected.gaps.length > 0) this.log('coding material gaps: %s', collected.gaps.join('; '))
      return collected.docs
    } catch (error) {
      this.log('coding material collection skipped: %s', String((error as Error)?.message ?? error))
      return []
    }
  }

  /** Remember already-delivered passages per document so later windows prefetch them. */
  private rememberMaterialView(turn: DevTurn, view: any): void {
    if (view === null || typeof view !== 'object' || !Array.isArray(view.docs)) return
    const seen = turn.materialSeen ?? new Map<string, Set<string>>()
    turn.materialSeen = seen
    for (const doc of view.docs) {
      const set = seen.get(String(doc.id)) ?? new Set<string>()
      for (const passage of doc.passages ?? []) set.add(String(passage.id))
      seen.set(String(doc.id), set)
    }
  }

  /** All real user inputs of a task, for rebuilding explicit-file materials on resume. */
  private materialTextsFor(tid: string, fallback = ''): string[] {
    try {
      const bodies = (this.store?.listInputs(tid) ?? []).filter(input => input.source === 'user').map(input => input.body)
      if (bodies.length > 0) return bodies
    } catch { /* fall through */ }
    return fallback === '' ? [] : [fallback]
  }

  /** Build an M1-facing material view for a resumed stage (only when fully ready). */
  private materialViewFor(input: {
    ownerKey: string; tid: string; epoch: number; sid: string; planRev: number
    docs: any[]; seen?: Map<string, Set<string>>; onlyIfReady?: boolean
  }): any | undefined {
    if (input.docs.length === 0) return undefined
    try {
      const current = {
        devMode: true, stopped: false, expired: false, revoked: false, op: 'start',
        ownerKey: input.ownerKey, tid: input.tid, epoch: input.epoch, sid: input.sid,
        planRev: input.planRev, sourceRev: 0, decisionId: `m1mat-${globalThis.crypto.randomUUID()}`,
      }
      const docs = input.docs.map(doc => ({
        ...doc,
        initial: [...new Set([...(doc.initial ?? []), ...(input.seen?.get(String(doc.id)) ?? [])])],
      }))
      const window = materialWindow(current, docs, {
        objectiveKnown: true, requirementSource: 'selected', usedDecisions: new Set<string>(),
      })
      const view = window.view(current)
      if (input.onlyIfReady === true && !materialsReady(view)) return undefined
      return view
    } catch (error) {
      this.log('coding resume material view skipped: %s', String((error as Error)?.message ?? error))
      return undefined
    }
  }

  /**
   * Run one start/review M2 decision with material-window support. A valid
   * `need_materials` gets exactly one batch from already-authorized passages and
   * one retry within the same deadline; callers reject a final need_materials.
   * `materialWindow`'s owner is per-decision; a retry reuses the same window so
   * the read budget cannot reset.
   */
  private async planWithMaterials(agent: any, turn: DevTurn, input: {
    op: 'start' | 'review'; event: any; baseData: any; allow: any; deadlineMs: number
    docs: any[]; epoch: number; planRev: number; sid: string; signal?: AbortSignal
  }): Promise<{ outcome: any; reply: any; view: any; allow: any }> {
    const startedAt = Date.now()
    const docs = input.docs
    let outcome: any
    let reply: any
    let view: any
    let allow: any = input.allow
    let window: any
    let current: any
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const remainingMs = input.deadlineMs - (Date.now() - startedAt)
      if (remainingMs < 150) break
      if (docs.length > 0 && attempt === 0) {
        try {
          current = {
            devMode: true, stopped: false, expired: false, revoked: false, op: input.op,
            ownerKey: turn.ownerKey, tid: turn.task.tid, epoch: input.epoch, sid: input.sid,
            planRev: input.planRev, sourceRev: 0, decisionId: `mat-${globalThis.crypto.randomUUID()}`,
          }
          // Prefetch blocks already read earlier in this task, plus each doc's
          // initial blocks; unread blocks still require a need_materials batch.
          const windowDocs = docs.map(doc => ({
            ...doc,
            initial: [...new Set([...(doc.initial ?? []), ...(turn.materialSeen?.get(String(doc.id)) ?? [])])],
          }))
          window = materialWindow(current, windowDocs, {
            objectiveKnown: true, requirementSource: 'selected', usedDecisions: new Set<string>(),
          })
          view = window.view(current)
        } catch (error) {
          this.log('coding material window skipped: %s', String((error as Error)?.message ?? error))
          window = undefined
          current = undefined
          view = undefined
        }
      }
      const data = docs.length > 0 && view !== undefined ? { ...input.baseData, materials: view } : input.baseData
      if (docs.length > 0 && view !== undefined) {
        // M2.DOCUMENT asks the planner to carry clause locations into the
        // assignment; accept D*/B* material refs alongside real evidence ids.
        const materialRefs = (view.docs ?? []).flatMap((doc: any) => [
          String(doc.id),
          ...(doc.passages ?? []).map((passage: any) => String(passage.id)),
          ...(doc.unread ?? []).map((block: any) => String(block.id)),
        ])
        allow = {
          ...input.allow, materials: view,
          evidenceIds: [...new Set([...(input.allow.evidenceIds ?? []), ...materialRefs])],
        }
      } else {
        allow = input.allow
      }
      const packet = makeM2(input.event, data, { remainingMs })
      if (packet === null) { outcome = { ok: false, reason: 'planning deadline exhausted' }; reply = undefined; break }
      outcome = await this.callM2(agent, packet, input.signal, turn.task.tid)
      reply = outcome?.ok === true ? parseReply(outcome.text) : undefined
      if (reply?.decision !== 'need_materials') break
      if (window === undefined || current === undefined || !checkReply(input.op, reply, allow)) break
      try {
        view = window.read(current, reply)
      } catch (error) {
        this.log('coding material read rejected: %s', String((error as Error)?.message ?? error))
        break
      }
    }
    if (view !== undefined) this.rememberMaterialView(turn, view)
    return { outcome: outcome ?? { ok: false, reason: 'planning deadline exhausted' }, reply, view, allow }
  }

  /** Controller-side timing/usage hints; persisted metrics are built from DB + these. */
  private metricsFor(tid: string): MetricsHints {
    let hints = this.metricsHints.get(tid)
    if (hints === undefined) {
      hints = { m2Calls: [], fallbacks: 0 }
      this.metricsHints.set(tid, hints)
    }
    if (hints.m2Calls === undefined) hints.m2Calls = []
    return hints
  }

  private recordM2(tid: string | undefined, op: string, outcome: any, startedAt: number): void {
    if (tid === undefined) return
    const hints = this.metricsFor(tid)
    const call: M2CallMetric = {
      op, ok: outcome?.ok === true, durationMs: Math.max(0, Date.now() - startedAt),
      ...(outcome?.usage === undefined || outcome?.usage === null ? {} : { usage: outcome.usage }),
      ...(outcome?.ok === true || outcome?.reason === undefined ? {} : { reason: String(outcome.reason) }),
    }
    hints.m2Calls!.push(call)
  }

  private noteFallback(tid: string): void {
    const hints = this.metricsFor(tid)
    hints.fallbacks = Number(hints.fallbacks ?? 0) + 1
  }

  /** Persist a metrics JSON record under the user-data directory (no project writes). */
  private finalizeMetrics(tid: string, doneAt?: number): void {
    const store = this.store
    if (store === undefined) return
    try {
      const task = store.getTask(tid)
      if (task === undefined) return
      const hints = this.metricsFor(tid)
      if (doneAt !== undefined) hints.doneAt = doneAt
      const record = collectTaskMetrics(store, tid, hints)
      const file = writeTaskMetrics(store, record)
      if (file !== undefined) this.log('coding metrics written: %s', file)
    } catch (error) {
      this.log('coding metrics skipped: %s', String((error as Error)?.message ?? error))
    }
  }

  /** Read-only metrics record for diagnostics/tests (does not write a file). */
  metricsRecord(tid: string): TaskMetricsRecord | undefined {
    const store = this.store
    if (store === undefined || store.getTask(tid) === undefined) return undefined
    return collectTaskMetrics(store, tid, this.metricsFor(tid))
  }

  /** Current-stage facts from completed tool captures (for pre-step advice before persistence). */
  private liveFacts(turn: DevTurn): any[] {
    const facts: any[] = []
    for (const capture of turn.captures) {
      if (capture.isError || capture.eid === undefined) continue
      const kind = capture.kind ?? this.toolKind(capture)
      if (kind === 'other') continue
      facts.push({
        id: capture.eid, wid: turn.workspace.wid, kind,
        note: (capture.note ?? capture.name).slice(0, 240), location: capture.rel, status: 'ok',
      })
    }
    return facts
  }

  /**
   * Ask M2.ADVISE only when the program saw a concrete signal. Returns a
   * ready-to-append M1.HINT notice, or '' (no call / silent / stale / malformed).
   */
  private async maybeAdvise(agent: any, turn: DevTurn): Promise<string> {
    if (turn.fallback || turn.stage === undefined || turn.assignment === undefined) return ''
    const store = this.store
    if (store === undefined) return ''
    const before = store.getTask(turn.task.tid)
    if (before === undefined || before.state !== 'open' || before.inputSeq !== turn.inputSeq) return ''
    const facts = this.liveFacts(turn)
    const ids = facts.map(fact => String(fact.id))
    const signals = (turn.adviceSignals ?? []).filter(signal =>
      signal.evidenceIds.length > 0 && signal.evidenceIds.every(id => ids.includes(id)))
    if (signals.length === 0) return ''
    if (turn.adviceGate === undefined) turn.adviceGate = new AdviceGate()
    const signal = signals.find(item => turn.adviceGate!.take(item))
    if (signal === undefined) return ''
    const shared = this.sharedFor(turn.workspace)
    const packet = makeM2({ op: 'advise', devMode: true }, adviceData({
      workspaceRoot: turn.workspace.root,
      assignment: turn.assignment,
      signal,
      facts,
      gaps: [],
      shared,
    }))
    if (packet === null) return ''
    const outcome = await this.callM2(agent, packet, undefined, turn.task.tid)
    const reply = outcome?.ok === true ? parseReply(outcome.text) : undefined
    const accepted = acceptAdvice(reply, ids)
    if (accepted === null || 'decision' in accepted) return ''
    // Stale checks after the await: a newer real user message, a different stage
    // or a superseded turn invalidates the hint; nothing is delivered.
    const live = store.getTask(turn.task.tid)
    if (live === undefined || live.state !== 'open' || live.inputSeq !== turn.inputSeq) return ''
    if (this.active.get(agent) !== turn || turn.stage === undefined) return ''
    if (store.getStage(turn.task.tid, turn.stage.sid)?.state !== 'running') return ''
    turn.adviceGate.delivered()
    return makeM1({ op: 'hint', devMode: true }, {
      hint: accepted.text,
      facts: [...facts, ...this.sharedFacts(shared, turn.workspace.wid)],
    })!.notice
  }

  /** Ready-to-use shared knowledge for this workspace (project + current workspace stage results). */
  private sharedFor(workspace: WorkspaceInfo & { pid: string; wid: string }): any[] {
    const store = this.store
    if (store === undefined) return []
    try {
      return querySharedKnowledge(store, { pid: workspace.pid, wid: workspace.wid })
    } catch (error) {
      this.log('coding shared knowledge query skipped: %s', String((error as Error)?.message ?? error))
      return []
    }
  }

  /** M1 sees shared knowledge as read-only knowledge facts (with their short ids). */
  private sharedFacts(shared: any[], wid: string): any[] {
    return shared.slice(0, 8).map((item: any) => ({
      id: String(item.id), wid, kind: 'knowledge',
      note: `${item.topic}: ${item.body}`.slice(0, 240),
      location: item.applicable, status: 'shared',
    }))
  }

  /** Evidence ids from the accepted stage that actually bind a file version. */
  private eligibleEvidence(tid: string, sid: string): string[] {
    const store = this.store
    if (store === undefined) return []
    const ids: string[] = []
    for (const obs of store.listObservations(tid, sid)) {
      if (obs.outcome !== 'ok' || (obs.kind !== 'read' && obs.kind !== 'change' && obs.kind !== 'test')) continue
      const files = store.observedFiles(tid, obs.wid, obs.eid)
      if (files.length === 0) continue
      // Only evidence whose observed version is still current can be published.
      const current = files.every(file => {
        const state = store.getFileState(obs.wid, file.relpath)
        return state !== undefined && state.digest !== null && state.digest === file.digest
      })
      if (current) ids.push(obs.eid)
    }
    return ids
  }

  /** Queue background capture/curate/export for an accepted stage; never blocks the next stage. */
  private queueArchive(turn: DevTurn, accepted: { sid: string; assignment: any; text: string; facts: any[] }): void {
    if (this.options.archiveKnowledge === false) return
    const promise = this.archiveAccepted(turn, accepted)
      .catch(error => this.log('coding knowledge archive failed: %s', String((error as Error)?.message ?? error)))
      .finally(() => this.pendingArchives.delete(promise))
    this.pendingArchives.add(promise)
  }

  /** Wait for background knowledge work (used by tests and shutdown diagnostics). */
  async flushArchives(): Promise<void> {
    await Promise.allSettled([...this.pendingArchives])
  }

  private async archiveAccepted(turn: DevTurn, accepted: { sid: string; assignment: any; text: string; facts: any[] }): Promise<void> {
    const store = this.store
    if (store === undefined) return
    const { pid, wid } = turn.workspace
    const eligible = this.eligibleEvidence(turn.task.tid, accepted.sid)
    if (eligible.length === 0) return
    // Archive is allowed after acceptance even if a new stage/epoch has started,
    // but never after the task was cancelled or left dev mode.
    const live = store.getTask(turn.task.tid)
    if (live === undefined || (live.state !== 'open' && live.state !== 'done')) return
    const goal = String(accepted.assignment?.goal ?? turn.request ?? '')
    const topic = knowledgeTopic(goal)
    const facts = accepted.facts
    const handoff = {
      summary: accepted.text === '' ? 'M1 未留下公开交接文字。' : accepted.text,
      checked: [], unverified: [], evidenceIds: eligible,
    }
    const capturePacket = makeM2({ op: 'capture', devMode: true }, {
      topic, wid, handoff, facts,
    })
    if (capturePacket === null) return
    const captureOutcome = await this.callM2(turn.agent, capturePacket, undefined, turn.task.tid)
    const captureReply = captureOutcome?.ok === true ? parseReply(captureOutcome.text) : undefined
    if (captureReply === undefined || !checkReply('capture', captureReply, { topic, evidenceIds: eligible, devMode: true })) {
      this.log('coding capture skipped: %s', String(captureOutcome?.ok === true ? 'invalid capture reply' : captureOutcome?.reason ?? 'unknown'))
      return
    }
    if (!Array.isArray(captureReply.items) || captureReply.items.length === 0) return
    const items = captureReply.items.filter((item: any) =>
      Array.isArray(item.evidenceIds) && item.evidenceIds.length > 0 && item.evidenceIds.every((id: string) => eligible.includes(id)))
    if (items.length === 0) return
    let stageResult: any
    try {
      stageResult = publishStageKnowledge(store, {
        pid, wid, tid: turn.task.tid, sid: accepted.sid, topic, items, now: this.options.clock?.() ?? Date.now(),
      })
    } catch (error) {
      this.log('coding stage knowledge publish skipped: %s', String((error as Error)?.message ?? error))
      return
    }
    // Long-term project experience: curate only with the current stage facts and
    // the prior project knowledge for the same topic.
    let projectPublished = false
    try {
      const priorRows = store.db.prepare(
        "SELECT topic, body, applicable, rev FROM knowledge_head WHERE pid=? AND local_key='' AND topic=? AND status='published' ORDER BY rev DESC LIMIT 1",
      ).all(pid, topic) as any[]
      const prior = priorRows.map(row => ({
        id: `k:project:${row.topic}@${row.rev}`, topic: row.topic, body: row.body, applicable: row.applicable,
        evidenceIds: (store.db.prepare("SELECT eid FROM evidence_ref WHERE pid=? AND local_key='' AND topic=? AND rev=?").all(pid, row.topic, row.rev) as any[]).map(row2 => String(row2.eid)),
      }))
      const shared = items.map((item: any, index: number) => ({
        id: `k:stage:${topic}@${index}`, topic: item.topic, body: item.body, applicable: item.applicable, evidenceIds: item.evidenceIds,
      }))
      const curatePacket = makeM2({ op: 'curate', devMode: true }, { topic, wid, prior, shared, facts })
      if (curatePacket !== null) {
        const curateOutcome = await this.callM2(turn.agent, curatePacket, undefined, turn.task.tid)
        const curateReply = curateOutcome?.ok === true ? parseReply(curateOutcome.text) : undefined
        if (curateReply !== undefined && checkReply('curate', curateReply, { topic, evidenceIds: eligible, devMode: true }) && curateReply.decision === 'propose') {
          try {
            publishProjectKnowledge(store, {
              pid, wid, tid: turn.task.tid, sid: accepted.sid, topic, item: curateReply.item, now: this.options.clock?.() ?? Date.now(),
            })
            projectPublished = true
          } catch (error) {
            this.log('coding project knowledge publish skipped: %s', String((error as Error)?.message ?? error))
          }
        }
      }
    } catch (error) {
      this.log('coding knowledge curate skipped: %s', String((error as Error)?.message ?? error))
    }
    const outDir = store.path !== undefined && store.path !== ':memory:' ? join(dirname(store.path), 'knowledge') : undefined
    if (outDir !== undefined) {
      try { exportKnowledgeMarkdown(store, { pid, outDir, now: this.options.clock?.() ?? Date.now() }) } catch (error) {
        this.log('coding knowledge export skipped: %s', String((error as Error)?.message ?? error))
      }
    }
    this.log('coding knowledge archived: topic=%s stageItems=%d project=%s', topic, items.length, String(projectPublished))
  }

  /**
   * Handle `/cog1 continue` from the command handler. Returns a clear rejection
   * reason when any condition fails; only a fully validated interrupted task is
   * resumed without creating a new task, epoch, turn_key or input_seq.
   */
  async requestContinue(agent: any): Promise<{ ok: boolean; text: string }> {
    const sessionId = this.sessionId(agent)
    if (sessionId === '') return { ok: false, text: '当前会话没有可用标识，无法继续研发任务。' }
    if (effectiveMode(sessionId, this.config) !== 'dev') {
      return { ok: false, text: '当前会话未开启开发模式，没有可继续的研发任务。' }
    }
    if (this.skip(agent)) return { ok: false, text: '子代理会话不运行研发模式，无法继续。' }
    const ownerKey = 'cog1:' + sessionId
    if (this.continuing.has(ownerKey)) return { ok: false, text: '正在处理上一次继续请求，请稍候。' }
    this.continuing.add(ownerKey)
    try {
      const store = await this.getStore()
      // A task left open by a dead process is first parked as interrupted; a live
      // other instance is detected by the owner lock and never touched.
      await this.reconcileOwner(ownerKey)
      if ([...this.active.values()].some(turn => turn.ownerKey === ownerKey)) {
        return { ok: false, text: '研发任务正在运行，无需继续；请等待当前回合结束。' }
      }
      if (this.otherInstanceAlive(ownerKey)) {
        return { ok: false, text: '可能有另一个实例仍在运行该任务，无法确认原执行状态，暂不继续。' }
      }
      const task = store.getUnfinishedTask(ownerKey)
      if (task === undefined) {
        const latest = store.latestTask(ownerKey)
        if (latest !== undefined && (latest.state === 'done' || latest.state === 'cancelled')) {
          return { ok: false, text: '上一个研发任务已结束或已取消，不能继续；请直接发送新的需求。' }
        }
        return { ok: false, text: '当前没有可继续的研发任务。' }
      }
      if (task.state === 'open') {
        if (task.waitReason === 'needs_user') return { ok: false, text: '任务正在等待用户回应，请直接回答或补充，不能用“继续”绕过。' }
        if (task.waitReason === 'permission') return { ok: false, text: '任务因权限阻塞，请先授权或给出新的决定，不能用“继续”绕过。' }
        return { ok: false, text: '任务当前不在中断状态（可能仍在运行或等待处理），不能继续。' }
      }
      if (task.state !== 'interrupted' || task.waitReason !== 'interrupted') {
        return { ok: false, text: '当前任务不是可继续的中断状态。' }
      }
      if (task.resumeSid === null) return { ok: false, text: '任务缺少可恢复的阶段记录，保留中断，不能继续。' }
      const stage = store.getStage(task.tid, task.resumeSid)
      if (stage === undefined) return { ok: false, text: '恢复点阶段记录缺失，保留中断，不能继续。' }
      if (stage.state !== 'interrupted' && stage.state !== 'reported') {
        return { ok: false, text: '恢复点不是中断或待复核阶段，不能继续。' }
      }
      const pending = store.pendingUserInputs(task.tid)
      if (pending.length > 0) {
        return { ok: false, text: '还有尚未处理的用户新消息，请直接发送消息，不要用“继续”代替。' }
      }
      if (this.hasUnknownEffect(task.tid, stage.sid)) {
        return { ok: false, text: '存在未返回结果的写入或检查，无法确认原实例的实际状态；保留中断，请先核对文件后再试。' }
      }
      if (effectiveMode(sessionId, this.config) !== 'dev') {
        return { ok: false, text: '开发模式已关闭，不能继续研发任务。' }
      }
      const workspace = await this.resolveWorkspace(agent)
      const project = store.ensureProject(workspace.kind, workspace.identityKey)
      const ws = store.ensureWorkspace(project.pid, workspace.rootKey)
      const bound: WorkspaceInfo & { pid: string; wid: string } = { ...workspace, pid: project.pid, wid: ws.wid }
      const assignment = stage.brief?.assignment ?? stage.brief
      const final = !Array.isArray(assignment?.remaining) || assignment.remaining.length === 0

      if (stage.state === 'reported') {
        return await this.resumeReported(agent, sessionId, ownerKey, bound, task, stage, assignment, final)
      }

      // Interrupted execution: keep the old record, create a fresh sid with the
      // same brief/kind/planRev, and wake M1 with M1.RESTORE. No M2.START call.
      let nextStage: StageRow | undefined
      store.transaction(() => {
        nextStage = store.createStage({
          tid: task.tid, planRev: task.planRev, kind: stage.kind, brief: stage.brief, state: 'running',
        })
        store.appendContinueInput(task.tid)
        store.updateTask(task.tid, { state: 'open', waitReason: null, resumeSid: null })
      })
      const task2 = store.getTask(task.tid)!
      const goal = this.goalFor(task.tid, task2.turnKey)
      const facts = this.factsFromObservations(task.tid, stage.sid)
      const shared = this.sharedFor(bound)
      const materialDocs = await this.collectMaterials(agent, bound.root, this.materialTextsFor(task.tid, goal))
      const materialView = this.materialViewFor({
        ownerKey, tid: task.tid, epoch: task2.epoch, sid: nextStage!.sid, planRev: task2.planRev,
        docs: materialDocs, onlyIfReady: true,
      })
      const notice = makeM1({
        op: 'restore', devMode: true, init: false, final,
      }, {
        ledger: this.ledgerFor({
          request: goal, workspace: bound, assignment, task: task2, ownerKey, sessionId, turn: 0, agent,
          observer: new StreamObserver(), pendingCalls: new Map(), captures: [], planRev: task2.planRev, epoch: task2.epoch,
          inputSeq: task2.inputSeq, final, fallback: false, fallbackUsed: false, abort: new AbortController(),
          requestId: '', fallbackNotice: () => '',
        } as any, facts, []),
        assignment, facts: [...facts, ...this.sharedFacts(shared, bound.wid)], gaps: [], pending: [],
        ...(materialView === undefined ? {} : { materials: materialView }),
      })!.notice
      this.pendingResume.set(agent, {
        ownerKey, workspace: bound, task: task2, stage: nextStage!, assignment, request: goal, final, notice,
        materialDocs, materialView,
      })
      try {
        agent.followup?.(internalControl(0, 1, notice, 'COG-1 coding resume'))
      } catch (error) {
        this.pendingResume.delete(agent)
        store.transaction(() => {
          store.updateStage(task.tid, nextStage!.sid, { state: 'cancelled' })
          store.updateTask(task.tid, { state: 'interrupted', waitReason: 'interrupted', resumeSid: stage.sid })
        })
        return { ok: false, text: '唤醒当前会话失败：' + String((error as Error)?.message ?? error) }
      }
      return { ok: true, text: '已请求继续：恢复原阶段，不新建任务；结果以会话记录为准。' }
    } catch (error) {
      return { ok: false, text: '继续失败：' + String((error as Error)?.message ?? error) }
    } finally {
      this.continuing.delete(ownerKey)
    }
  }

  /** Resume a stage whose report was already saved: rerun review once, wake M1 only for new work. */
  private async resumeReported(
    agent: any, sessionId: string, ownerKey: string,
    workspace: WorkspaceInfo & { pid: string; wid: string },
    task: TaskRow, stage: StageRow, assignment: any, final: boolean,
  ): Promise<{ ok: boolean; text: string }> {
    const store = this.store!
    const report = stage.report !== null && typeof stage.report === 'object' ? stage.report : {}
    const text = typeof report.text === 'string' ? report.text : ''
    const goal = this.goalFor(task.tid, task.turnKey)
    const facts = this.factsFromObservations(task.tid, stage.sid)
    const shared = this.sharedFor(workspace)
    const materialDocs = await this.collectMaterials(agent, workspace.root, this.materialTextsFor(task.tid, goal))
    store.transaction(() => {
      store.appendContinueInput(task.tid)
      store.updateTask(task.tid, { state: 'open', waitReason: null, resumeSid: null })
    })
    const current = store.getTask(task.tid)!
    const turn: DevTurn = {
      turn: 0, sessionId, ownerKey, agent, workspace, task: current, stage, assignment,
      planRev: current.planRev, epoch: current.epoch, inputSeq: current.inputSeq, request: goal,
      observer: new StreamObserver(), pendingCalls: new Map(), captures: [], final, fallback: false, fallbackUsed: false,
      abort: new AbortController(), requestId: `m2-${globalThis.crypto.randomUUID()}`, fallbackNotice: () => '',
      materialDocs,
    }
    const event = { op: 'review', devMode: true, changed: false, final, init: false, recovered: true }
    const data = {
      request: goal,
      corrections: [],
      ledger: this.ledgerFor(turn, facts, []),
      facts,
      gaps: [],
      shared,
      activeTopics: [],
      newInputs: [],
      assignment,
      handoff: {
        summary: text === '' ? 'M1 未留下公开交接文字。' : text,
        checked: [], unverified: [], evidenceIds: facts.map(fact => fact.id),
      },
    }
    const allowBase = {
      workspaceIds: [workspace.wid],
      kinds: ['investigate', 'implement', 'fix', 'verify'],
      evidenceIds: facts.map(fact => fact.id),
      delivered: text !== '',
      actionable: Array.isArray(assignment?.remaining) ? assignment.remaining : [],
      stageMet: true,
      newAction: true,
      devMode: true,
    }
    const planned = await this.planWithMaterials(agent, turn, {
      op: 'review', event, baseData: data, allow: allowBase,
      deadlineMs: this.options.maxReviewMs ?? 3000, docs: materialDocs,
      epoch: current.epoch, planRev: current.planRev, sid: stage.sid, signal: turn.abort.signal,
    })
    const outcome = planned.outcome
    const reply = planned.reply
    this.fillWorkspace(reply, workspace.wid)
    turn.materialView = planned.view
    // A real user message arriving during the review takes priority: the stale
    // review result must not advance the task or overwrite that input.
    const live = store.getTask(task.tid)
    if (live === undefined || live.inputSeq !== current.inputSeq) {
      if (live !== undefined && live.state === 'open' && live.inputSeq === current.inputSeq) {
        store.updateTask(task.tid, { state: 'interrupted', waitReason: 'interrupted', resumeSid: stage.sid })
      }
      return { ok: false, text: '复核期间收到新的用户消息，本次继续结果已失效；请直接处理新消息。' }
    }
    if (live.state !== 'open') return { ok: false, text: '任务状态已改变，本次继续结果已失效。' }
    const valid = outcome?.ok === true && reply !== undefined && reply.decision !== 'need_materials' &&
      checkReply('review', reply, planned.allow)
    if (!valid) {
      // Keep the original interrupted state untouched; the report is still there
      // for a later Continue attempt.
      store.transaction(() => {
        store.updateTask(task.tid, { state: 'interrupted', waitReason: 'interrupted', resumeSid: stage.sid })
      })
      return { ok: false, text: '复核仍失败或超时，任务保持中断，可稍后重试继续。' }
    }
    if (reply.decision === 'finish') {
      store.transaction(() => {
        store.updateStage(task.tid, stage.sid, { state: 'accepted', report: { ...report, review: reply } })
        store.updateTask(task.tid, { state: 'done', waitReason: null, resumeSid: null })
      })
      this.queueArchive(turn, { sid: stage.sid, assignment, text, facts })
      this.finalizeMetrics(task.tid, this.options.clock?.() ?? Date.now())
      return { ok: true, text: '继续完成：复核确认任务已交付，任务结束。' }
    }
    if (reply.decision === 'needs_user') {
      store.transaction(() => {
        store.updateStage(task.tid, stage.sid, { state: 'accepted', report: { ...report, review: reply } })
        store.updateTask(task.tid, { state: 'open', waitReason: 'needs_user', resumeSid: null })
      })
      this.queueArchive(turn, { sid: stage.sid, assignment, text, facts })
      return { ok: true, text: '继续完成：复核认为需要用户回应，请直接回复。' }
    }
    // next / revise: create the next stage and wake M1 with the assignment notice.
    const nextAssignment = reply.next
    const target = reply.target === 'changed' ? 'changed' : 'same'
    const epoch = target === 'changed' ? current.epoch + 1 : current.epoch
    const planRev = current.planRev + 1
    let nextStage: StageRow | undefined
    store.transaction(() => {
      store.updateStage(task.tid, stage.sid, { state: 'accepted', report: { ...report, review: reply } })
      store.updateTask(task.tid, { epoch, planRev })
      nextStage = store.createStage({
        tid: task.tid, planRev, kind: nextAssignment.kind, brief: { assignment: nextAssignment, goal }, state: 'running',
      })
    })
    this.queueArchive(turn, { sid: stage.sid, assignment, text, facts })
    const updated = store.getTask(task.tid)!
    const nextFinal = nextAssignment.remaining.length === 0
    const notice = makeM1({
      op: 'assign', devMode: true, first: false, changed: target === 'changed', final: nextFinal,
    }, {
      assignment: nextAssignment, facts: [...facts, ...this.sharedFacts(shared, workspace.wid)], gaps: [],
      ledger: this.ledgerFor({ ...turn, assignment: nextAssignment, epoch, planRev, final: nextFinal, task: updated } as any, facts, []),
      ...(planned.view === undefined ? {} : { materials: planned.view }),
    })!.notice
    this.pendingResume.set(agent, {
      ownerKey, workspace, task: updated, stage: nextStage!, assignment: nextAssignment,
      request: goal, final: nextFinal, notice,
      materialDocs, materialView: planned.view,
    })
    try {
      agent.followup?.(internalControl(0, 1, notice, 'COG-1 coding continue next stage'))
    } catch (error) {
      this.pendingResume.delete(agent)
      store.transaction(() => {
        store.updateStage(task.tid, nextStage!.sid, { state: 'cancelled' })
        store.updateTask(task.tid, { state: 'interrupted', waitReason: 'interrupted', resumeSid: stage.sid })
      })
      return { ok: false, text: '唤醒当前会话失败：' + String((error as Error)?.message ?? error) }
    }
    return { ok: true, text: '继续完成：复核通过并已派发下一阶段。' }
  }

  /** A material-only answer may need no workspace; bind the current one so M1 keeps its scope. */
  private fillWorkspace(reply: any, wid: string): void {
    if (reply === null || typeof reply !== 'object') return
    for (const key of ['assignment', 'next']) {
      const assignment = reply[key]
      if (assignment !== null && typeof assignment === 'object' && Array.isArray(assignment.workspaceIds) && assignment.workspaceIds.length === 0) {
        assignment.workspaceIds = [wid]
      }
    }
  }

  /** Build the M1 fallback notice with the remaining list (never an empty message). */
  private fallbackNotice(turn: DevTurn): string {
    const pending = turn.assignment?.remaining?.length
      ? turn.assignment.remaining
      : turn.assignment?.acceptance?.length ? turn.assignment.acceptance : ['完成用户原始需求']
    return makeM1({ op: 'fallback', devMode: true }, {
      ledger: this.ledgerFor(turn, [], []),
      facts: [],
      pending,
    })!.notice
  }

  private async beginTurn(agent: any, payload: any, goal: string, messages: any[] = []): Promise<DevTurn> {
    const sessionId = this.sessionId(agent)
    const ownerKey = 'cog1:' + sessionId
    const opening = Array.isArray(messages) ? messages.find((message: any) => message?.source?.kind === 'user' && typeof message?.id === 'string' && message.id !== '') : undefined
    const openingKey = opening !== undefined ? String(opening.id) : turnKey(1)
    const workspace = await this.resolveWorkspace(agent)
    const store = await this.getStore()
    const project = store.ensureProject(workspace.kind, workspace.identityKey)
    const ws = store.ensureWorkspace(project.pid, workspace.rootKey)
    const bound: WorkspaceInfo & { pid: string; wid: string } = { ...workspace, pid: project.pid, wid: ws.wid }
    const now = this.options.clock?.() ?? Date.now()
    // A task left by a dead process is parked as interrupted before we decide
    // whether this message is an interjection on an open task or a resume.
    await this.reconcileOwner(ownerKey)
    let task = store.getUnfinishedTask(ownerKey)
    let pending: any[] = []
    let hadStage = false
    let blockedRestart = false
    if (task === undefined) {
      task = store.transaction(() => {
        const created = store.createTask({ ownerKey, turnKey: openingKey })
        store.bindScope(created.tid, ws.wid)
        store.appendUserInput(created.tid, goal, { kind: 'goal', landingEpoch: 1, receivedAt: now })
        return store.getTask(created.tid)!
      })
    } else {
      hadStage = store.listStages(task.tid).length > 0
      const priorSid = task.resumeSid
      store.transaction(() => {
        store.bindScope(task!.tid, ws.wid)
        store.appendUserInput(task!.tid, goal, { kind: 'interjection', receivedAt: now })
      })
      task = store.getTask(task.tid)!
      pending = store.pendingUserInputs(task.tid)
      if (task.state === 'interrupted') {
        // A real user message is not Continue: never replay the old stage by
        // text. If a write/test result is unknown, keep the task parked and let
        // M1 answer autonomously without touching the stored state.
        if (this.hasUnknownEffect(task.tid, priorSid)) {
          blockedRestart = true
        } else {
          store.updateTask(task.tid, { state: 'open', waitReason: null, resumeSid: null })
          task = store.getTask(task.tid)!
        }
      }
    }
    const metricsHints = this.metricsFor(task.tid)
    if (metricsHints.openedAt === undefined) metricsHints.openedAt = now
    const turn: DevTurn = {
      turn: payload.turn,
      sessionId,
      ownerKey,
      agent,
      workspace: bound,
      task,
      planRev: task.planRev,
      epoch: task.epoch,
      inputSeq: task.inputSeq,
      request: goal,
      observer: new StreamObserver(),
      pendingCalls: new Map(),
      captures: [],
      final: true,
      fallback: false,
      fallbackUsed: false,
      abort: new AbortController(),
      requestId: `m2-${globalThis.crypto.randomUUID()}`,
      fallbackNotice: () => '',
    }
    turn.fallbackNotice = () => this.fallbackNotice(turn)
    this.writeOwnerLock(ownerKey)
    if (blockedRestart) {
      // Keep the interrupted task and its unknown-effect evidence untouched.
      turn.fallback = true
      turn.fallbackUsed = true
      turn.preserveTask = true
      this.log('coding start fallback: interrupted task has unknown write/test outcome; keeping it parked')
      return turn
    }
    const shared = this.sharedFor(bound)
    // Use the controller's own turn abort signal: the pre-step payload signal can
    // be scoped to the waterfall and abort M2 calls before the provider answers.
    const materialDocs = await this.collectMaterials(agent, bound.root, [goal, ...pending.map(input => input.body)], turn.abort.signal)
    turn.materialDocs = materialDocs
    const event = { op: 'start', devMode: true, changed: pending.length > 0, first: !hadStage, init: false }
    const data = {
      request: goal,
      corrections: [],
      ledger: this.ledgerFor(turn, [], pending),
      facts: [],
      gaps: [],
      shared,
      activeTopics: [],
      newInputs: pending.map(input => ({ seq: input.seq, text: input.body })),
    }
    const allowBase = {
      workspaceIds: [bound.wid], kinds: ['investigate', 'implement', 'fix', 'verify'], evidenceIds: [], devMode: true,
    }
    const planned = await this.planWithMaterials(agent, turn, {
      op: 'start', event, baseData: data, allow: allowBase,
      deadlineMs: this.options.maxStartMs ?? 4000, docs: materialDocs,
      epoch: task.epoch, planRev: task.planRev, sid: 'pending', signal: turn.abort.signal,
    })
    const outcome = planned.outcome
    let reply: any = planned.reply
    this.fillWorkspace(reply, bound.wid)
    if (outcome?.ok !== true || reply === undefined || reply.decision === 'need_materials' || !checkReply('start', reply, planned.allow)) {
      turn.fallback = true
      turn.fallbackUsed = true
      turn.fallbackNotice = () => this.fallbackNotice(turn)
      this.noteFallback(task.tid)
      this.log('coding start fallback: %s', String(outcome?.ok === true ? 'invalid start reply' : outcome?.reason ?? 'unknown'))
      return turn
    }
    const liveTask = store.getTask(task.tid)!
    if (liveTask.inputSeq !== turn.inputSeq || liveTask.state !== 'open') {
      // A real user message arrived while M2 was planning: the old start result
      // is stale and must not create a stage, bump planRev or steer M1.
      turn.fallback = true
      turn.fallbackUsed = true
      this.noteFallback(task.tid)
      this.log('coding start fallback: stale start reply after new user input')
      return turn
    }
    const target = reply.target === 'changed' ? 'changed' : 'same'
    const assignment = reply.assignment
    const epoch = target === 'changed' ? task.epoch + 1 : task.epoch
    const planRev = task.planRev + 1
    let stage: StageRow | undefined
    store.transaction(() => {
      store.updateTask(task!.tid, { epoch, planRev })
      if (target === 'changed') {
        for (const old of store.listStages(task!.tid)) {
          if (old.state === 'running' || old.state === 'ready' || old.state === 'reported') store.updateStage(task!.tid, old.sid, { state: 'superseded' })
        }
      }
      store.landUserInputs(task!.tid, epoch)
      stage = store.createStage({ tid: task!.tid, planRev, kind: assignment.kind as StageKind, brief: { assignment, goal }, state: 'running' })
    })
    turn.task = store.getTask(task.tid)!
    turn.epoch = epoch
    turn.planRev = planRev
    turn.inputSeq = turn.task.inputSeq
    turn.stage = stage!
    turn.assignment = assignment
    turn.final = assignment.remaining.length === 0
    turn.materialView = planned.view
    turn.notice = makeM1({
      op: 'assign', devMode: true, first: !hadStage, changed: target === 'changed', final: turn.final,
    }, {
      assignment, facts: this.sharedFacts(shared, bound.wid), gaps: [], ledger: this.ledgerFor(turn, [], pending),
      ...(planned.view === undefined ? {} : { materials: planned.view }),
    })!.notice
    turn.fallbackNotice = () => this.fallbackNotice(turn)
    return turn
  }

  private async resolveWorkspace(agent: any): Promise<WorkspaceInfo> {
    const scope = await this.options.resolveScope(agent)
    if (scope === null || typeof scope !== 'object' || !scope.root || !scope.rootKey || !scope.identityKey) {
      throw new Error('workspace scope unavailable')
    }
    return scope
  }

  /** Original task goal from the user input ledger; turn_key is only a storage key. */
  private goalFor(tid: string, fallback: string): string {
    try {
      const goal = this.store?.listInputs(tid).find(input => input.kind === 'goal')
      if (goal !== undefined && goal.body.trim() !== '') return goal.body
    } catch { /* fall through */ }
    return fallback
  }

  private ledgerFor(turn: DevTurn, facts: any[], pending: any[]): any {
    return {
      goal: turn.request,
      scope: [turn.workspace.wid],
      constraints: turn.assignment?.constraints ?? [],
      criteria: turn.assignment?.acceptance ?? [],
      unresolved: turn.assignment?.remaining ?? [],
      completed: [],
      blocked: pending.length > 0 ? ['有尚未处理的用户新消息'] : [],
    }
  }

  private async callM2(agent: any, packet: any, signal: AbortSignal | undefined, tid?: string): Promise<any> {
    const startedAt = Date.now()
    const selected = agent?.model?.current?.() ?? {}
    // `agent.model.current()` can be empty in headless/early turns; the session
    // options carry the same route and are the same fallback the research path uses.
    const provider = this.config.m2Provider !== '' ? this.config.m2Provider : (selected?.provider ?? agent?.options?.provider)
    const model = this.config.m2Model !== '' ? this.config.m2Model : (selected?.model ?? agent?.options?.model)
    if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') {
      const unavailable = { ok: false, reason: 'no M2 model route available' }
      this.recordM2(tid, String(packet.op ?? 'unknown'), unavailable, startedAt)
      return unavailable
    }
    // Coding-mode request-level effort: planning asks for light thinking, archive
    // and advice are explicitly off. A provider may reject an effort (DeepSeek
    // accepts off/high/max, not low); then degrade once to `off` (or provider
    // default) instead of turning every coding start into M1 fallback.
    const desiredEffort = packet.intent === 'light' ? 'low' : 'off'
    try {
      const planOnce = (effort: string | undefined) => this.planner.plan({
        system: packet.system,
        messages: packet.messages,
        provider,
        model,
        signal,
        sessionId: this.sessionId(agent),
        op: 'coding-' + packet.op,
        timeoutMs: packet.timeoutMs,
        purpose: 'plan',
        reasoningEffort: effort,
      })
      const unsupported = (result: any) => result?.ok !== true &&
        /UNSUPPORTED_REASONING_EFFORT|does not support reasoning effort/i.test(String(result?.reason ?? ''))
      let outcome = await planOnce(desiredEffort)
      if (unsupported(outcome)) {
        // DeepSeek accepts off/high/max but not low: keep the no-thinking intent
        // for planning instead of falling back to M1 on every start.
        const fallbackEffort = desiredEffort === 'off' ? undefined : 'off'
        this.log('coding M2 effort %s rejected by provider; retrying with %s', desiredEffort, fallbackEffort ?? 'provider default')
        outcome = await planOnce(fallbackEffort)
        if (unsupported(outcome) && fallbackEffort !== undefined) outcome = await planOnce(undefined)
      }
      if (outcome?.ok !== true) {
        const failed = { ok: false, reason: String(outcome?.reason ?? 'M2 failed') }
        this.recordM2(tid, String(packet.op ?? 'unknown'), failed, startedAt)
        return failed
      }
      // Planner.plan returns { ok, reply: { text, latencyMs, usage, finish } };
      // tests may inject the flatter { ok, text } shape.
      const reply = (outcome as any).reply
      const text = reply !== undefined && reply !== null ? String(reply.text ?? '') : String((outcome as any).text ?? '')
      const success = { ok: true, text, usage: reply?.usage, latencyMs: reply?.latencyMs }
      this.recordM2(tid, String(packet.op ?? 'unknown'), success, startedAt)
      return success
    } catch (error) {
      const failed = { ok: false, reason: String((error as Error)?.message ?? error) }
      this.recordM2(tid, String(packet.op ?? 'unknown'), failed, startedAt)
      return failed
    }
  }

  private onStream(payload: any): void {
    const turn = this.active.get(payload?.agent)
    if (turn === undefined) return
    const frame = payload.frame
    if (frame?.turn !== undefined && frame.turn !== undefined && frame.turn !== turn.turn) return
    try { turn.observer.feed(frame, Date.now()) } catch { /* observation must not break M1 */ }
  }

  /** Capture committed assistant text when the host does not publish stream frames. */
  private onSessionEvent(session: any, event: any): void {
    if (event?.type !== 'assistant/message') return
    const sid = String(session?.id ?? '')
    for (const turn of this.active.values()) {
      const sameSession = turn.agent?.session === session || (sid !== '' && String(turn.sessionId) === sid)
      if (!sameSession) continue
      const data = event.data ?? {}
      if (data.turn !== undefined && Number(data.turn) !== Number(turn.turn)) continue
      const content = data.message?.content
      if (!Array.isArray(content)) continue
      const text = content
        .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
        .map((block: any) => block.text as string)
        .join('')
        .trim()
      // Tool-call-only steps have no text; keep the last real text and let the
      // final assistant message overwrite it.
      if (text !== '') turn.sessionText = text
    }
  }

  private async onToolAttempt(exec: any): Promise<void> {
    const agent = exec?.agent
    if (agent === undefined || !this.active.has(agent)) return
    const callId = String(exec?.callId ?? '')
    if (callId === '') return
    // Programmatic material reads reuse the host tool pipeline (and therefore
    // fire tools/*); they are not M1 evidence and must not pollute the stage.
    if (callId.startsWith('cog1-material-')) return
    const turn = this.active.get(agent)!
    const name = String(exec?.name ?? '')
    const args = exec?.arguments
    const kind = this.toolKind({ name, args } as any)
    const rawPath = args?.path ?? args?.file_path ?? args?.target_file ?? args?.file ?? args?.dir ?? args?.directory
    const rel = this.relpath(turn.workspace.root, rawPath)
    const note = (rel !== undefined ? `${name} ${rel}` : name).slice(0, 240)
    let eid: string | undefined
    const store = this.store
    if (store !== undefined && turn.stage !== undefined) {
      eid = `e-${globalThis.crypto.randomUUID()}`
      try {
        // Record the attempt before execution. If the process dies or the call
        // never returns, this stays `unknown`; Continue then refuses to guess.
        const inserted = store.insertObservation({
          tid: turn.task.tid, sid: turn.stage.sid, wid: turn.workspace.wid, eid,
          eventKey: `${callId}:${kind}:0`, kind, outcome: 'unknown', note,
          sampledAt: this.options.clock?.() ?? Date.now(), files: [],
        })
        if (!inserted) eid = undefined
      } catch (error) {
        this.log('coding observation attempt skipped: %s', String((error as Error)?.message ?? error))
        eid = undefined
      }
    }
    // G6 signals: only concrete, evidence-bearing events reach M2.ADVISE.
    if (kind === 'change') {
      const outside = scopeOutsideSignal({ name, rawPath, rel, eid })
      if (outside !== undefined) (turn.adviceSignals ??= []).push(outside)
      if (rel !== undefined) {
        const prior = turn.reads?.get(rel)
        if (prior !== undefined) {
          const conflict = writeConflictSignal({ rel, prior, currentDigest: this.digest(turn.workspace.root, rel) })
          if (conflict !== undefined) (turn.adviceSignals ??= []).push(conflict)
        }
      }
    }
    turn.pendingCalls.set(callId, { name, args, eid, kind, rel, note })
  }

  private onToolResult(exec: any, result: any): void {
    const agent = exec?.agent
    if (agent === undefined) return
    const turn = this.active.get(agent)
    if (turn === undefined) return
    const callId = String(exec?.callId ?? '')
    if (callId === '') return
    if (callId.startsWith('cog1-material-')) return
    const attempt = turn.pendingCalls.get(callId) ?? { name: String(exec?.name ?? ''), args: exec?.arguments }
    turn.pendingCalls.delete(callId)
    const isError = result?.isError === true
    const store = this.store
    if (attempt.eid !== undefined && store !== undefined && turn.stage !== undefined) {
      try {
        store.updateObservation(turn.task.tid, turn.workspace.wid, attempt.eid, { outcome: isError ? 'failed' : 'ok' })
        if (!isError && attempt.rel !== undefined) {
          const digest = this.digest(turn.workspace.root, attempt.rel)
          if (digest !== undefined) {
            store.insertObservedFile(turn.task.tid, turn.workspace.wid, attempt.eid, attempt.rel, digest)
            store.setFileState(turn.workspace.wid, attempt.rel, digest, this.options.clock?.() ?? Date.now())
            // Remember the version M1 just saw/wrote, for later write-conflict checks.
            const kind = attempt.kind ?? this.toolKind(attempt as any)
            if (attempt.eid !== undefined && (kind === 'read' || kind === 'change')) {
              (turn.reads ??= new Map()).set(attempt.rel, { eid: attempt.eid, digest })
            }
          }
        }
      } catch (error) {
        this.log('coding observation result skipped: %s', String((error as Error)?.message ?? error))
      }
    }
    turn.captures.push({ callId, ...attempt, isError, result })
  }

  private isTestCommand(name: string, args: any): boolean {
    const command = String(args?.command ?? args?.cmd ?? '')
    if (name !== 'pwsh' && name !== 'bash' && name !== 'shell') return false
    return /\b(test|node\s+test|vitest|jest|pytest|tsc|build|lint|npm\s+run|pnpm\s+(test|build|lint))\b/i.test(command)
  }

  private toolKind(capture: { name: string; args: any }): 'read' | 'change' | 'test' | 'other' {
    const name = capture.name
    if (['read', 'read_image', 'grep', 'glob', 'list_dir', 'list_directory', 'ls'].includes(name)) return 'read'
    if (['write', 'edit', 'apply_patch', 'create_file', 'delete_file', 'move_file'].includes(name)) return 'change'
    if (this.isTestCommand(name, capture.args)) return 'test'
    return 'other'
  }

  private relpath(root: string, path: any): string | undefined {
    if (typeof path !== 'string' || path.trim() === '') return undefined
    const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path)
    const rel = relative(root, absolute)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
    return rel.split(sep).join('/')
  }

  private digest(root: string, relpath: string): string | undefined {
    try {
      const full = resolve(root, relpath)
      const stat = statSync(full)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return undefined
      return createHash('sha256').update(readFileSync(full)).digest('hex').slice(0, 32)
    } catch { return undefined }
  }

  /** Persist this stage's captured tool events and return M2-facing facts. */
  private captureEvidence(turn: DevTurn): { id: string; wid: string; kind: string; note: string; location?: string; status: string }[] {
    const store = this.store
    if (store === undefined || turn.stage === undefined) return []
    const facts: any[] = []
    for (const capture of turn.captures) {
      const kind = capture.kind ?? this.toolKind(capture)
      const outcome = capture.isError ? 'failed' : 'ok'
      const args = capture.args ?? {}
      const rawPath = args.path ?? args.file_path ?? args.target_file ?? args.file ?? args.dir ?? args.directory
      const rel = capture.rel ?? this.relpath(turn.workspace.root, rawPath)
      let eid = capture.eid
      if (eid === undefined) {
        // Store was unavailable at attempt time (or this capture was replayed):
        // insert once now. If the attempt was already recorded, onToolResult
        // updated its outcome and file binding.
        eid = `e-${globalThis.crypto.randomUUID()}`
        const files: { relpath: string; digest: string }[] = []
        if (rel !== undefined) {
          const digest = this.digest(turn.workspace.root, rel)
          if (digest !== undefined) files.push({ relpath: rel, digest })
        }
        const note = (capture.note ?? (rel !== undefined ? `${capture.name} ${rel}` : capture.name)).slice(0, 240)
        try {
          store.insertObservation({
            tid: turn.task.tid, sid: turn.stage.sid, wid: turn.workspace.wid, eid,
            eventKey: `${capture.callId}:${kind}:0`, kind, outcome, note,
            sampledAt: this.options.clock?.() ?? Date.now(), files,
          })
        } catch (error) {
          this.log('coding evidence insert skipped: %s', String((error as Error)?.message ?? error))
          continue
        }
        for (const file of files) {
          try { store.setFileState(turn.workspace.wid, file.relpath, file.digest, this.options.clock?.() ?? Date.now()) } catch { /* cache only */ }
        }
      }
      if (outcome === 'ok' && kind !== 'other') {
        facts.push({
          id: eid, wid: turn.workspace.wid, kind,
          note: (capture.note ?? (rel !== undefined ? `${capture.name} ${rel}` : capture.name)).slice(0, 240),
          location: rel, status: outcome,
        })
      }
    }
    return facts
  }

  private async onTurnStopping(payload: any): Promise<void> {
    const agent = payload?.agent
    if (agent === undefined) return
    const turn = this.active.get(agent)
    if (turn === undefined || turn.turn !== payload.turn) return
    if (payload.signal?.aborted) {
      await this.cancelTurn(agent, 'user-stopped')
      return
    }
    if (!this.isActive(agent)) {
      await this.cancelTurn(agent, 'mode-left')
      return
    }
    const store = this.store ?? await this.getStore().catch(() => undefined)
    if (store === undefined) { this.active.delete(agent); return }
    const streamed = turn.observer.deliveredAnswer.trim()
    const text = streamed !== '' ? streamed : String(turn.sessionText ?? '').trim()
    const facts = this.captureEvidence(turn)
    const task = store.getTask(turn.task.tid)
    if (task === undefined) { this.active.delete(agent); return }
    const m1Hints = this.metricsFor(task.tid)
    if (turn.observer.usage !== undefined) m1Hints.m1Usage = { ...turn.observer.usage }
    if (turn.pendingCalls.size > 0 && turn.stage !== undefined) {
      // A tool call started but never returned. Do not review or finish: park
      // the task as interrupted; Continue will refuse if a write/test outcome
      // is unknown.
      store.transaction(() => {
        store.updateStage(task.tid, turn.stage!.sid, { state: 'interrupted', report: { text, facts, unreturned: [...turn.pendingCalls.keys()] } })
        store.updateTask(task.tid, { state: 'interrupted', waitReason: 'interrupted', resumeSid: turn.stage!.sid })
      })
      this.clearOwnerLock(turn.ownerKey)
      this.active.delete(agent)
      return
    }
    if (turn.fallback) {
      if (turn.preserveTask) {
        // Interrupted task with unknown write/test outcome: leave it exactly as
        // it was for a later explicit check/Continue.
        this.clearOwnerLock(turn.ownerKey)
        this.active.delete(agent)
        return
      }
      // Start fallback has no stage; review fallback already accepted its stage.
      if (turn.stage !== undefined) {
        store.updateStage(task.tid, turn.stage.sid, { state: 'accepted', report: { text, fallback: true } })
        store.updateTask(task.tid, text !== '' ? { state: 'done', waitReason: null, resumeSid: null } : { state: 'cancelled', waitReason: null, resumeSid: null })
      } else {
        store.updateTask(task.tid, { state: 'cancelled', waitReason: null, resumeSid: null })
      }
      if (text !== '') this.finalizeMetrics(task.tid, this.options.clock?.() ?? Date.now())
      this.clearOwnerLock(turn.ownerKey)
      this.active.delete(agent)
      return
    }
    if (turn.stage === undefined || turn.assignment === undefined) { this.active.delete(agent); return }
    store.updateStage(task.tid, turn.stage.sid, { state: 'reported', report: { text, facts } })
    const pending = store.pendingUserInputs(task.tid)
    const ledger = this.ledgerFor(turn, facts, pending)
    const shared = this.sharedFor(turn.workspace)
    const handoff = {
      summary: text === '' ? 'M1 未留下公开交接文字。' : text,
      checked: [],
      unverified: [],
      evidenceIds: facts.map(fact => fact.id),
    }
    const goalText = this.goalFor(task.tid, turn.request)
    const materialDocs = await this.collectMaterials(agent, turn.workspace.root, [goalText, ...pending.map(input => input.body)], turn.abort.signal)
    turn.materialDocs = materialDocs
    const event = { op: 'review', devMode: true, changed: pending.length > 0, final: turn.final, init: false }
    const data = {
      request: turn.request,
      corrections: [],
      ledger,
      facts,
      gaps: [],
      shared,
      activeTopics: [],
      newInputs: pending.map(input => ({ seq: input.seq, text: input.body })),
      assignment: turn.assignment,
      handoff,
    }
    const remaining = Array.isArray(turn.assignment.remaining) ? turn.assignment.remaining : []
    const allowBase = {
      workspaceIds: [turn.workspace.wid],
      kinds: ['investigate', 'implement', 'fix', 'verify'],
      evidenceIds: facts.map(fact => fact.id),
      delivered: text !== '',
      actionable: remaining,
      stageMet: true,
      newAction: true,
      devMode: true,
    }
    const planned = await this.planWithMaterials(agent, turn, {
      op: 'review', event, baseData: data, allow: allowBase,
      deadlineMs: this.options.maxReviewMs ?? 3000, docs: materialDocs,
      epoch: turn.epoch, planRev: turn.planRev, sid: turn.stage.sid, signal: turn.abort.signal,
    })
    const outcome = planned.outcome
    let reply: any = planned.reply
    this.fillWorkspace(reply, turn.workspace.wid)
    turn.materialView = planned.view
    const current = store.getTask(task.tid)!
    const sent = {
      ownerKey: turn.ownerKey, tid: task.tid, epoch: turn.epoch, planRev: turn.planRev, sid: turn.stage.sid,
      requestId: turn.requestId, inputSeq: turn.inputSeq, evidenceRev: facts.length,
    }
    const now = {
      devMode: true, cancelled: false, expired: false,
      // The pending inputs were included in this very review request; the result
      // is stale only if a newer input arrived after the request was built.
      inputsCurrent: current.inputSeq === turn.inputSeq,
      requestId: turn.requestId, ownerKey: turn.ownerKey, tid: task.tid, epoch: current.epoch,
      planRev: current.planRev, sid: turn.stage.sid, inputSeq: current.inputSeq, evidenceRev: facts.length,
      open: current.state === 'open', acceptedSid: turn.stage.sid, acceptedSnapshot: 'report', baseRev: 0,
    }
    const valid = outcome?.ok === true && reply !== undefined && reply.decision !== 'need_materials' &&
      checkReply('review', reply, planned.allow) &&
      acceptResult('review', sent, now)
    if (!valid) {
      if (current.inputSeq !== turn.inputSeq) {
        // A newer real user message arrived while M2 was reviewing. The stale
        // review must not steer or finish; the next user turn handles that
        // input, and the reported stage remains available for it.
        this.clearOwnerLock(turn.ownerKey)
        this.active.delete(agent)
        return
      }
      this.log('coding review fallback: %s', String(outcome?.ok === true ? 'invalid or stale review reply' : outcome?.reason ?? 'unknown'))
      await this.enterFallback(agent, turn, facts)
      return
    }
    const target = reply.target === 'changed' ? 'changed' : 'same'
    if (reply.decision === 'finish') {
      store.transaction(() => {
        store.updateStage(task.tid, turn.stage!.sid, { state: 'accepted', report: { text, review: reply } })
        store.updateTask(task.tid, { state: 'done', waitReason: null, resumeSid: null })
        if (pending.length > 0) store.landUserInputs(task.tid, target === 'changed' ? current.epoch + 1 : current.epoch)
      })
      this.queueArchive(turn, { sid: turn.stage!.sid, assignment: turn.assignment, text, facts })
      this.finalizeMetrics(task.tid, this.options.clock?.() ?? Date.now())
      this.clearOwnerLock(turn.ownerKey)
      this.active.delete(agent)
      return
    }
    if (reply.decision === 'needs_user') {
      store.transaction(() => {
        store.updateStage(task.tid, turn.stage!.sid, { state: 'accepted', report: { text, review: reply } })
        store.updateTask(task.tid, { state: 'open', waitReason: 'needs_user', resumeSid: null })
        if (pending.length > 0) store.landUserInputs(task.tid, current.epoch)
      })
      this.queueArchive(turn, { sid: turn.stage!.sid, assignment: turn.assignment, text, facts })
      this.clearOwnerLock(turn.ownerKey)
      this.active.delete(agent)
      return
    }
    if (reply.decision === 'next' || reply.decision === 'revise') {
      const next = reply.next
      const epoch = target === 'changed' ? current.epoch + 1 : current.epoch
      const planRev = current.planRev + 1
      const acceptedSid = turn.stage!.sid
      const acceptedAssignment = turn.assignment
      let nextStage: StageRow | undefined
      store.transaction(() => {
        store.updateStage(task.tid, turn.stage!.sid, { state: 'accepted', report: { text, review: reply } })
        if (target === 'changed') {
          for (const old of store.listStages(task.tid)) {
            if (old.sid !== turn.stage!.sid && (old.state === 'running' || old.state === 'ready')) store.updateStage(task.tid, old.sid, { state: 'superseded' })
          }
        }
        store.updateTask(task.tid, { epoch, planRev })
        if (pending.length > 0) store.landUserInputs(task.tid, epoch)
        nextStage = store.createStage({ tid: task.tid, planRev, kind: next.kind as StageKind, brief: { assignment: next, goal: turn.request }, state: 'running' })
      })
      this.queueArchive(turn, { sid: acceptedSid, assignment: acceptedAssignment, text, facts })
      const updated = store.getTask(task.tid)!
      turn.task = updated
      turn.epoch = epoch
      turn.planRev = planRev
      turn.inputSeq = updated.inputSeq
      turn.stage = nextStage!
      turn.assignment = next
      turn.final = next.remaining.length === 0
      turn.observer.reset()
      turn.captures = []
      turn.pendingCalls.clear()
      turn.adviceSignals = []
      turn.adviceGate = undefined
      turn.reads = undefined
      turn.requestId = `m2-${globalThis.crypto.randomUUID()}`
      const notice = makeM1({
        op: 'assign', devMode: true, first: false, changed: target === 'changed', final: turn.final,
      }, {
        assignment: next, facts: [...facts, ...this.sharedFacts(shared, turn.workspace.wid)], gaps: [],
        ledger: this.ledgerFor(turn, facts, pending),
        ...(planned.view === undefined ? {} : { materials: planned.view }),
      })!.notice
      const msg = internalControl(0, 1, notice, 'COG-1 coding next stage')
      try { agent.steer?.(msg) } catch (error) { this.log('coding steer failed: %s', String((error as Error)?.message ?? error)) }
    }
  }

  /** One fallback attempt: hand the remaining list back to M1, then stop orchestrating. */
  private async enterFallback(agent: any, turn: DevTurn, facts: any[]): Promise<void> {
    if (!turn.fallbackUsed) this.noteFallback(turn.task.tid)
    if (turn.fallbackUsed) {
      // No second attempt: close what we have and let the turn end.
      const store = this.store
      if (store !== undefined && turn.stage !== undefined) {
        store.updateStage(turn.task.tid, turn.stage.sid, { state: 'accepted', report: { fallback: true } })
        store.updateTask(turn.task.tid, { state: 'done', waitReason: null, resumeSid: null })
      }
      this.finalizeMetrics(turn.task.tid, this.options.clock?.() ?? Date.now())
      this.clearOwnerLock(turn.ownerKey)
      this.active.delete(agent)
      return
    }
    turn.fallback = true
    turn.fallbackUsed = true
    const notice = makeM1({ op: 'fallback', devMode: true }, {
      ledger: this.ledgerFor(turn, facts, []),
      facts,
      pending: turn.assignment?.remaining?.length ? turn.assignment.remaining : ['完成用户原始需求'],
    })!.notice
    turn.observer.reset()
    turn.captures = []
    turn.pendingCalls.clear()
    try { agent.steer?.(internalControl(0, 1, notice, 'COG-1 coding fallback')) } catch (error) { this.log('coding fallback steer failed: %s', String((error as Error)?.message ?? error)) }
  }

  private async cancelTurn(agent: any, reason: string): Promise<void> {
    const turn = this.active.get(agent)
    if (turn === undefined) return
    this.active.delete(agent)
    this.clearOwnerLock(turn.ownerKey)
    if (!turn.abort.signal.aborted) turn.abort.abort(new Error(reason))
    const store = this.store
    if (store === undefined) return
    try {
      store.transaction(() => {
        for (const stage of store.listStages(turn.task.tid)) {
          if (stage.state === 'running' || stage.state === 'reported' || stage.state === 'ready') {
            store.updateStage(turn.task.tid, stage.sid, { state: 'cancelled' })
          }
        }
        store.updateTask(turn.task.tid, { state: 'cancelled', waitReason: null, resumeSid: null })
      })
    } catch (error) {
      this.log('coding cancel turn failed: %s', String((error as Error)?.message ?? error))
    }
  }
}
