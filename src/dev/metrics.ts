/**
 * Coding mode V1 metrics (G6).
 *
 * All numbers are derived from persisted program facts (stages, observations,
 * knowledge) plus a few controller timing hints. The record separates:
 * - time to first effective modification;
 * - total time to a done task;
 * - verification stages and whether a verify stage was accepted (M2 judgement,
 *   never "tests passed" = acceptance);
 * - model spend (M2 usage/latency, last observed M1 usage; M1 is approximate);
 * - duplicate investigation (investigate stages + repeated file reads).
 *
 * The JSON record is written under the user-data metrics directory next to the
 * database, never into the project tree.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { CodingStore } from './store.ts'

export interface M2CallMetric {
  op: string
  ok: boolean
  durationMs: number
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null
  reason?: string
}

export interface MetricsHints {
  openedAt?: number
  doneAt?: number
  m2Calls?: M2CallMetric[]
  m1Usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null
  m1UsageNote?: string
  fallbacks?: number
}

export interface TaskMetricsRecord {
  tid: string
  ownerKey: string
  turnKey: string
  status: string
  createdAt: number
  doneAt?: number
  firstChangeAt?: number
  timeToFirstChangeMs?: number
  totalMs?: number
  stages: { total: number; investigate: number; implement: number; verify: number; fix: number; accepted: number }
  evidence: {
    reads: number
    uniqueReadFiles: number
    duplicateReads: number
    changes: number
    tests: number
    failedTools: number
    unknownTools: number
  }
  acceptance: { verifyStages: number; verifyAccepted: number; taskDone: boolean }
  m2: {
    calls: M2CallMetric[]
    totalCalls: number
    totalDurationMs: number
    syncWaitMs: number
    archiveWaitMs: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    fallbacks: number
  }
  m1: { usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }; note: string }
  archive: { stageItems: number; projectItems: number }
  notes: string[]
}

const zeroUsage = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

function usageOf(value: any): { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } {
  return {
    inputTokens: Number(value?.inputTokens ?? 0) || 0,
    outputTokens: Number(value?.outputTokens ?? 0) || 0,
    cacheReadTokens: Number(value?.cacheReadTokens ?? 0) || 0,
    cacheWriteTokens: Number(value?.cacheWriteTokens ?? 0) || 0,
  }
}

/** Build a metrics record from the database plus controller hints. */
export function collectTaskMetrics(store: CodingStore, tid: string, hints: MetricsHints = {}): TaskMetricsRecord {
  const task = store.getTask(tid)
  if (task === undefined) throw new Error(`task ${tid} not found`)
  const inputs = store.listInputs(tid)
  const goal = inputs.find(input => input.kind === 'goal')
  const createdAt = Number(hints.openedAt ?? goal?.receivedAt ?? inputs[0]?.receivedAt ?? 0) || 0
  const stages = store.listStages(tid)
  const stageCounts = { total: stages.length, investigate: 0, implement: 0, verify: 0, fix: 0, accepted: 0 }
  for (const stage of stages) {
    if (stage.kind in stageCounts) (stageCounts as any)[stage.kind] += 1
    if (stage.state === 'accepted') stageCounts.accepted += 1
  }
  let reads = 0
  let changes = 0
  let tests = 0
  let failedTools = 0
  let unknownTools = 0
  let firstChangeAt: number | undefined
  const readFiles = new Set<string>()
  for (const stage of stages) {
    for (const obs of store.listObservations(tid, stage.sid)) {
      if (obs.outcome === 'failed') failedTools += 1
      if (obs.outcome === 'unknown') unknownTools += 1
      if (obs.outcome !== 'ok') continue
      if (obs.kind === 'read') {
        reads += 1
        for (const file of store.observedFiles(tid, obs.wid, obs.eid)) readFiles.add(file.relpath)
      } else if (obs.kind === 'change') {
        changes += 1
        if (firstChangeAt === undefined || obs.sampledAt < firstChangeAt) firstChangeAt = obs.sampledAt
      } else if (obs.kind === 'test') tests += 1
    }
  }
  const m2Calls: M2CallMetric[] = (hints.m2Calls ?? []).map(call => ({
    op: String(call.op), ok: call.ok === true, durationMs: Math.max(0, Number(call.durationMs) || 0),
    usage: call.usage ?? null, ...(call.reason === undefined ? {} : { reason: String(call.reason) }),
  }))
  const m2Usage = zeroUsage()
  let m2Duration = 0
  let syncWaitMs = 0
  let archiveWaitMs = 0
  for (const call of m2Calls) {
    m2Duration += call.durationMs
    if (call.op === 'capture' || call.op === 'curate') archiveWaitMs += call.durationMs
    else syncWaitMs += call.durationMs
    const usage = usageOf(call.usage)
    m2Usage.inputTokens += usage.inputTokens
    m2Usage.outputTokens += usage.outputTokens
    m2Usage.cacheReadTokens += usage.cacheReadTokens
    m2Usage.cacheWriteTokens += usage.cacheWriteTokens
  }
  let stageItems = 0
  let projectItems = 0
  const knowledgeRows = store.db.prepare("SELECT local_key FROM knowledge WHERE tid=? AND status='published'").all(tid) as any[]
  for (const row of knowledgeRows) {
    if (String(row.local_key) === '') projectItems += 1
    else stageItems += 1
  }
  const status = task.state
  const doneAt = hints.doneAt
  const totalMs = doneAt !== undefined ? Math.max(0, doneAt - createdAt) : undefined
  const timeToFirstChangeMs = firstChangeAt !== undefined ? Math.max(0, firstChangeAt - createdAt) : undefined
  const verifyStages = stageCounts.verify
  const verifyAccepted = stages.filter(stage => stage.kind === 'verify' && stage.state === 'accepted').length
  const notes: string[] = []
  if (hints.m1UsageNote) notes.push(hints.m1UsageNote)
  else if (hints.m1Usage) notes.push('M1 usage is the last observed stream attempt only; not a full billing total.')
  if (reads > 0) notes.push('duplicateReads counts repeated successful read observations of the same relpath, not reads of different files.')
  if (verifyStages > 0) notes.push('verifyAccepted is the M2 stage decision, not a claim that tests or user acceptance passed.')
  return {
    tid, ownerKey: task.ownerKey, turnKey: task.turnKey, status,
    createdAt,
    ...(doneAt === undefined ? {} : { doneAt }),
    ...(firstChangeAt === undefined ? {} : { firstChangeAt }),
    ...(timeToFirstChangeMs === undefined ? {} : { timeToFirstChangeMs }),
    ...(totalMs === undefined ? {} : { totalMs }),
    stages: stageCounts,
    evidence: { reads, uniqueReadFiles: readFiles.size, duplicateReads: Math.max(0, reads - readFiles.size), changes, tests, failedTools, unknownTools },
    acceptance: { verifyStages, verifyAccepted, taskDone: status === 'done' },
    m2: {
      calls: m2Calls, totalCalls: m2Calls.length, totalDurationMs: m2Duration, syncWaitMs, archiveWaitMs,
      ...m2Usage, fallbacks: Number(hints.fallbacks ?? 0) || 0,
    },
    m1: { usage: usageOf(hints.m1Usage), note: 'M1 usage is the last observed stream attempt only; not a full billing total.' },
    archive: { stageItems, projectItems },
    notes,
  }
}

/** Write a task metrics JSON under the user-data metrics directory; returns the path (undefined for memory DB). */
export function writeTaskMetrics(store: CodingStore, record: TaskMetricsRecord): string | undefined {
  if (store.path === undefined || store.path === ':memory:') return undefined
  const dir = join(dirname(store.path), 'metrics')
  mkdirSync(dir, { recursive: true })
  const safe = record.tid.replace(/[^0-9a-zA-Z._-]+/g, '-').slice(0, 80) || 'task'
  const file = join(dir, `${safe}.json`)
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8')
  return file
}
