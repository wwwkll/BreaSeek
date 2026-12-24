/**
 * Coding mode V1 knowledge layer (G5).
 *
 * Program-owned rules:
 * - Only an accepted stage can publish knowledge, and only with evidence that
 *   actually binds a file version observed in that same stage.
 * - Versions are append-only and sequential per (project, local key, topic);
 *   withdrawal is a new `withdrawn` revision, never a delete.
 * - Query goes through the `matching_knowledge` view, so a changed file version
 *   hides the stale conclusion instead of recommending it.
 * - Markdown is a generated read-only export in a caller-chosen user-data
 *   directory; the plugin never writes knowledge files into the project.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { CodingStore } from './store.ts'

export interface SharedKnowledge {
  id: string
  topic: string
  body: string
  applicable: string
  /** Short evidence references (observation ids) from the current valid revision. */
  evidenceIds: string[]
  repo: 'project' | 'workspace'
  rev: number
  localKey: string
  wid: string
}

export interface KnowledgeItem {
  topic: string
  body: string
  applicable: string
  evidenceIds: string[]
}

export interface PublishedKnowledge {
  id: string
  topic: string
  rev: number
  localKey: string
  wid: string
  body: string
  applicable: string
  evidenceIds: string[]
}

export interface KnowledgeRow {
  pid: string
  localKey: string
  topic: string
  rev: number
  wid: string
  body: string
  applicable: string
  publishedAt: number
  evidenceIds: string[]
}

const MAX_TOPIC = 96
const MAX_BODY = 4000
const MAX_APPLICABLE = 1200
const ALLOWED_KINDS = new Set(['read', 'change', 'test'])

/** Normalize a task goal into a stable, readable topic key (same goal -> same key). */
export function knowledgeTopic(goal: unknown): string {
  const source = String(goal ?? '').normalize('NFKC').toLowerCase()
  const normalized = source
    .replace(/[\s\p{P}\p{S}]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_TOPIC)
    .replace(/-+$/g, '')
  return normalized === '' ? 'general' : normalized
}

function evidenceIdsOf(store: CodingStore, pid: string, localKey: string, topic: string, rev: number): string[] {
  const rows = store.db.prepare(
    'SELECT eid FROM evidence_ref WHERE pid=? AND local_key=? AND topic=? AND rev=? ORDER BY eid',
  ).all(pid, localKey, topic, rev) as any[]
  return rows.map(row => String(row.eid))
}

/**
 * Current knowledge usable in `wid`: project-wide long-term experience plus this
 * workspace's own stage results. Stale/withdrawn/evidence-less revisions are
 * excluded by `matching_knowledge` and `knowledge_head`.
 */
export function querySharedKnowledge(
  store: CodingStore,
  input: { pid: string; wid: string; topic?: string; limit?: number },
): SharedKnowledge[] {
  const limit = Number.isInteger(input.limit) && (input.limit as number) > 0 ? Math.min(input.limit as number, 50) : 20
  const topic = typeof input.topic === 'string' && input.topic !== '' ? input.topic : undefined
  const sql = `SELECT target_wid, pid, local_key, topic, rev, body, applicable
    FROM matching_knowledge
    WHERE pid=? AND target_wid=?${topic === undefined ? '' : ' AND topic=?'}
    ORDER BY CASE WHEN local_key='' THEN 1 ELSE 0 END, rev DESC, topic
    LIMIT ?`
  const params = topic === undefined ? [input.pid, input.wid, limit] : [input.pid, input.wid, topic, limit]
  const rows = store.db.prepare(sql).all(...params) as any[]
  return rows.map(row => {
    const localKey = String(row.local_key)
    const topicText = String(row.topic)
    const rev = Number(row.rev)
    return {
      id: `k:${localKey === '' ? 'project' : 'workspace'}:${topicText}@${rev}`,
      topic: topicText,
      body: String(row.body),
      applicable: String(row.applicable),
      evidenceIds: evidenceIdsOf(store, String(row.pid), localKey, topicText, rev),
      repo: localKey === '' ? 'project' : 'workspace',
      rev,
      localKey,
      wid: String(row.target_wid),
    } as SharedKnowledge
  })
}

function assertPlainText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  const text = value.trim()
  if (text === '') throw new Error(`${label} must not be empty`)
  if (text.length > max) throw new Error(`${label} exceeds ${max} characters`)
  return text
}

function assertTopic(value: unknown): string {
  if (typeof value !== 'string') throw new Error('topic must be a string')
  const topic = value.trim()
  if (topic === '' || topic.length > 160) throw new Error('invalid topic')
  return topic
}

/** Verify the accepted stage and every evidence id, including current file versions. */
function validateEvidence(
  store: CodingStore,
  input: { pid: string; wid: string; tid: string; sid: string },
  evidenceIds: string[],
): { eid: string; files: { relpath: string; digest: string }[] }[] {
  const stage = store.getStage(input.tid, input.sid)
  if (stage === undefined) throw new Error('stage not found')
  if (stage.state !== 'accepted') throw new Error('stage not accepted')
  const task = store.getTask(input.tid)
  if (task === undefined || (task.state !== 'open' && task.state !== 'done')) throw new Error('task state does not allow publication')
  const scoped = store.db.prepare('SELECT 1 FROM task_scope WHERE tid=? AND wid=?').get(input.tid, input.wid)
  if (scoped === undefined) throw new Error('evidence workspace is not bound to task')
  if (!Array.isArray(evidenceIds) || evidenceIds.length === 0) throw new Error('evidenceIds must not be empty')
  const result: { eid: string; files: { relpath: string; digest: string }[] }[] = []
  const seen = new Set<string>()
  for (const rawId of evidenceIds) {
    if (typeof rawId !== 'string' || rawId === '') throw new Error('invalid evidence id')
    if (seen.has(rawId)) continue
    seen.add(rawId)
    const observation = store.db.prepare(
      'SELECT tid, sid, wid, eid, kind, outcome FROM observation WHERE tid=? AND wid=? AND eid=?',
    ).get(input.tid, input.wid, rawId) as any
    if (observation === undefined) throw new Error(`evidence ${rawId} not found in workspace`)
    if (String(observation.sid) !== input.sid) throw new Error(`evidence ${rawId} belongs to another stage`)
    if (String(observation.outcome) !== 'ok') throw new Error(`evidence ${rawId} did not succeed`)
    if (!ALLOWED_KINDS.has(String(observation.kind))) throw new Error(`evidence ${rawId} kind is not publishable`)
    const files = store.observedFiles(input.tid, input.wid, rawId)
    if (files.length === 0) throw new Error(`evidence ${rawId} has no observed file`)
    for (const file of files) {
      const state = store.getFileState(input.wid, file.relpath)
      if (state === undefined || state.digest === null || state.digest !== file.digest) {
        throw new Error(`evidence ${rawId} file ${file.relpath} changed after observation`)
      }
    }
    result.push({ eid: rawId, files })
  }
  return result
}

function insertKnowledge(
  store: CodingStore,
  input: {
    pid: string; localKey: string; topic: string; wid: string; tid: string; sid: string
    body: string; applicable: string; evidenceIds: string[]; now: number
  },
): PublishedKnowledge {
  const base = Number((store.db.prepare(
    'SELECT COALESCE(MAX(rev),0) AS maxRev FROM knowledge WHERE pid=? AND local_key=? AND topic=?',
  ).get(input.pid, input.localKey, input.topic) as any).maxRev)
  const rev = base + 1
  store.db.prepare(
    `INSERT INTO knowledge(pid, local_key, topic, rev, wid, tid, sid, status, body, applicable, published_at)
     VALUES (?,?,?,?,?,?,?,'published',?,?,?)`,
  ).run(input.pid, input.localKey, input.topic, rev, input.wid, input.tid, input.sid, input.body, input.applicable, input.now)
  for (const eid of input.evidenceIds) {
    store.db.prepare(
      'INSERT INTO evidence_ref(pid, local_key, topic, rev, tid, wid, eid) VALUES (?,?,?,?,?,?,?)',
    ).run(input.pid, input.localKey, input.topic, rev, input.tid, input.wid, eid)
  }
  return {
    id: `k:${input.localKey === '' ? 'project' : 'workspace'}:${input.topic}@${rev}`,
    topic: input.topic, rev, localKey: input.localKey, wid: input.wid,
    body: input.body, applicable: input.applicable, evidenceIds: [...new Set(input.evidenceIds)],
  }
}

/**
 * Publish new stage knowledge for the current workspace. Multiple items for the
 * same given topic are merged into one revision; the whole operation rolls back
 * when any item or evidence fails validation.
 */
export function publishStageKnowledge(
  store: CodingStore,
  input: {
    pid: string; wid: string; tid: string; sid: string; topic: string
    items: KnowledgeItem[]; now?: number
  },
): PublishedKnowledge[] {
  if (!Array.isArray(input.items) || input.items.length === 0) throw new Error('no knowledge items')
  const topic = assertTopic(input.topic)
  const now = input.now ?? Date.now()
  // Validate every item first (no partial writes).
  const validated = input.items.map((item, index) => {
    if (item === null || typeof item !== 'object') throw new Error(`item ${index} is not an object`)
    if (item.topic !== topic) throw new Error(`item ${index} topic mismatch`)
    const body = assertPlainText(item.body, `item ${index} body`, MAX_BODY)
    const applicable = assertPlainText(item.applicable, `item ${index} applicable`, MAX_APPLICABLE)
    if (!Array.isArray(item.evidenceIds)) throw new Error(`item ${index} evidenceIds must be an array`)
    const evidenceIds = [...new Set(item.evidenceIds.map(value => String(value)))]
    const evidence = validateEvidence(store, { pid: input.pid, wid: input.wid, tid: input.tid, sid: input.sid }, evidenceIds)
    return { body, applicable, evidenceIds: evidence.map(e => e.eid) }
  })
  const body = validated.map(item => item.body).join('\n\n')
  const applicable = [...new Set(validated.map(item => item.applicable))].join('；')
  if (body.length > MAX_BODY) throw new Error(`merged body exceeds ${MAX_BODY} characters`)
  if (applicable.length > MAX_APPLICABLE) throw new Error(`merged applicable exceeds ${MAX_APPLICABLE} characters`)
  // Evidence must be unique across the merged record; validateEvidence already
  // checked every id against this stage and current file versions.
  let evidenceIds = [...new Set(validated.flatMap(item => item.evidenceIds))]
  // Re-validate the union (cheap) so a merge cannot hide a bad id.
  evidenceIds = validateEvidence(store, { pid: input.pid, wid: input.wid, tid: input.tid, sid: input.sid }, evidenceIds).map(e => e.eid)
  let published: PublishedKnowledge | undefined
  store.transaction(() => {
    published = insertKnowledge(store, {
      pid: input.pid, localKey: input.wid, topic, wid: input.wid, tid: input.tid, sid: input.sid,
      body, applicable, evidenceIds, now,
    })
  })
  return [published!]
}

/** Publish one project-wide long-term experience item after curation. */
export function publishProjectKnowledge(
  store: CodingStore,
  input: {
    pid: string; wid: string; tid: string; sid: string; topic: string
    item: KnowledgeItem; now?: number
  },
): PublishedKnowledge {
  const topic = assertTopic(input.topic)
  if (input.item === null || typeof input.item !== 'object') throw new Error('item is not an object')
  if (input.item.topic !== topic) throw new Error('item topic mismatch')
  const body = assertPlainText(input.item.body, 'item body', MAX_BODY)
  const applicable = assertPlainText(input.item.applicable, 'item applicable', MAX_APPLICABLE)
  if (!Array.isArray(input.item.evidenceIds) || input.item.evidenceIds.length === 0) throw new Error('evidenceIds must not be empty')
  const evidence = validateEvidence(store, { pid: input.pid, wid: input.wid, tid: input.tid, sid: input.sid }, input.item.evidenceIds.map(value => String(value)))
  const evidenceIds = evidence.map(e => e.eid)
  let published: PublishedKnowledge | undefined
  store.transaction(() => {
    published = insertKnowledge(store, {
      pid: input.pid, localKey: '', topic, wid: input.wid, tid: input.tid, sid: input.sid,
      body, applicable, evidenceIds, now: input.now ?? Date.now(),
    })
  })
  return published!
}

/**
 * Withdraw a topic by appending a `withdrawn` revision. The latest version stays
 * in knowledge_head (so an old published revision can never resurrect), while
 * matching_knowledge stops returning it.
 */
export function withdrawKnowledge(
  store: CodingStore,
  input: { pid: string; localKey: string; topic: string; now?: number },
): { topic: string; rev: number; localKey: string } {
  const topic = assertTopic(input.topic)
  const localKey = String(input.localKey ?? '')
  const head = store.db.prepare(
    'SELECT * FROM knowledge_head WHERE pid=? AND local_key=? AND topic=?',
  ).get(input.pid, localKey, topic) as any
  if (head === undefined) throw new Error('knowledge topic not found')
  // Already withdrawn: keep the latest withdrawn revision stable instead of
  // appending empty withdrawal history on every call.
  if (String(head.status) === 'withdrawn') return { topic, rev: Number(head.rev), localKey }
  let rev = Number(head.rev)
  store.transaction(() => {
    rev = Number(head.rev) + 1
    store.db.prepare(
      `INSERT INTO knowledge(pid, local_key, topic, rev, wid, tid, sid, status, body, applicable, published_at)
       VALUES (?,?,?,?,?,?,?,'withdrawn',?,?,?)`,
    ).run(input.pid, localKey, topic, rev, head.wid, head.tid, head.sid, head.body, head.applicable, input.now ?? Date.now())
  })
  return { topic, rev, localKey }
}

/** Render one Markdown document from current rows; deterministic for tests. */
export function renderKnowledgeMarkdown(rows: KnowledgeRow[], generatedAt?: number): string {
  const lines: string[] = ['# COG-1 项目知识', '']
  if (generatedAt !== undefined) lines.push(`> 由 COG-1 从已确认版本生成；生成时间：${new Date(generatedAt).toISOString()}。请勿把它当作可双向编辑的源数据。`, '')
  const ordered = [...rows].sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : a.rev - b.rev))
  for (const row of ordered) {
    lines.push(`## ${row.topic}`, '')
    lines.push(`- 版本：r${row.rev}${row.localKey === '' ? '（项目长期经验）' : '（工作区阶段成果）'}`)
    lines.push(`- 适用条件与验证边界：${row.applicable}`)
    lines.push(`- 证据：${row.evidenceIds.length === 0 ? '（无）' : row.evidenceIds.map(id => id.slice(0, 16)).join('、')}`)
    lines.push('', row.body, '')
  }
  return lines.join('\n').trimEnd() + '\n'
}

function safeFilePart(value: string): string {
  const cleaned = value.replace(/[^0-9a-zA-Z\u4e00-\u9fff._-]+/g, '-').replace(/^-+|-+$/g, '')
  return (cleaned === '' ? 'topic' : cleaned).slice(0, 64)
}

/** Read current published head rows for a project, with evidence refs. */
export function listPublishedKnowledge(store: CodingStore, pid: string): KnowledgeRow[] {
  const heads = store.db.prepare(
    "SELECT * FROM knowledge_head WHERE pid=? AND status='published' ORDER BY topic, local_key, rev",
  ).all(pid) as any[]
  return heads.map(row => ({
    pid: String(row.pid), localKey: String(row.local_key), topic: String(row.topic), rev: Number(row.rev),
    wid: String(row.wid), body: String(row.body), applicable: String(row.applicable), publishedAt: Number(row.published_at),
    evidenceIds: evidenceIdsOf(store, String(row.pid), String(row.local_key), String(row.topic), Number(row.rev)),
  }))
}

/**
 * Generate Markdown files into `outDir` (user data directory or a test temp
 * dir), one file per (local key, topic). Never writes into the project tree.
 */
export function exportKnowledgeMarkdown(
  store: CodingStore,
  input: { pid: string; outDir: string; now?: number },
): { files: string[]; rows: KnowledgeRow[] } {
  if (typeof input.outDir !== 'string' || input.outDir.trim() === '') throw new Error('outDir is required')
  const rows = listPublishedKnowledge(store, input.pid)
  mkdirSync(input.outDir, { recursive: true })
  const files: string[] = []
  const groups = new Map<string, KnowledgeRow[]>()
  for (const row of rows) {
    const key = row.localKey === '' ? 'project' : `workspace-${createHash('sha1').update(row.wid).digest('hex').slice(0, 8)}`
    const groupKey = `${key}\u0000${row.topic}`
    const list = groups.get(groupKey) ?? []
    list.push(row)
    groups.set(groupKey, list)
  }
  for (const [groupKey, groupRows] of groups) {
    const [key, topic] = groupKey.split('\u0000')
    const file = join(input.outDir, `cog1-knowledge-${key}-${safeFilePart(topic)}.md`)
    writeFileSync(file, renderKnowledgeMarkdown(groupRows, input.now), 'utf8')
    files.push(file)
  }
  return { files, rows }
}
