/**
 * Tactical task queue: dependency-aware admission and atomic queue operations.
 *
 * The queue is the same chapter list the rest of the runtime executes; this
 * module is the only place that knows how a task becomes admissible and how an
 * operation from M2 mutates the queue. Keeping it separate makes "what may run
 * now" a pure function instead of a side effect spread through the gate.
 */
import type { Chapter, ChapterStatus, QueueOperation } from './plan.ts'
import { asExpressionIntent, coerceStrategy, samePlan } from './plan.ts'
import { coerceDirection } from './direction.ts'

export type { QueueOperation }

/** What applying a batch of operations did. */
export interface QueueResult {
  chapters: Chapter[]
  applied: string[]
  rejected: string[]
  /** True when any task's state or the list order changed. */
  changed: boolean
}

/**
 * Whether a task's dependencies are satisfied by delivered tasks.
 *
 * A dependency on a task that does not exist is treated as unsatisfied: the
 * planner named something the runtime cannot prove was completed, and guessing
 * is how dependent work starts before its inputs exist.
 * @param chapter - the task.
 * @param chapters - the queue.
 * @returns true when every named dependency is `COMPLETED`.
 */
export function dependenciesSatisfied(chapter: Chapter, chapters: readonly Chapter[]): boolean {
  if (chapter.dependencies === undefined || chapter.dependencies.length === 0) return true
  return chapter.dependencies.every(id => chapters.some(candidate => candidate.id === id && candidate.status === 'COMPLETED'
    && (chapter.supplementFor === id || (candidate.completion?.status !== 'missing' && candidate.completion?.status !== 'error' && candidate.completion?.status !== 'unavailable'
      && (candidate.completion?.status !== 'optional' || candidate.completion.note.trim() !== '')
      && (candidate.strategy !== 'RESEARCH' || candidate.completion?.status === 'satisfied'
        || (candidate.completion?.status === 'optional' && candidate.completion.note.trim() !== ''))))))
}

/**
 * Admissible tasks: approved (COMMITTED), not running or finished, with
 * satisfied dependencies.
 * @param chapters - the queue.
 * @param preferredId - id M2 asked for; used only when it is admissible.
 * @returns the index and task, or undefined.
 */
export function nextAdmissible(chapters: readonly Chapter[], preferredId?: string): { index: number; chapter: Chapter } | undefined {
  const admissible = chapters
    .map((chapter, index) => ({ chapter, index }))
    .filter(({ chapter }) => chapter.status === 'COMMITTED' && dependenciesSatisfied(chapter, chapters))
  if (admissible.length === 0) return undefined
  const preferred = preferredId === undefined ? undefined : admissible.find(({ chapter }) => chapter.id === preferredId)
  return preferred ?? admissible[0]
}

/**
 * Approved tasks waiting behind the one being executed.
 * @param chapters - the queue.
 * @returns the count of COMMITTED tasks that may run later.
 */
export function approvedAhead(chapters: readonly Chapter[]): number {
  return chapters.filter(chapter => chapter.status === 'COMMITTED').length
}

/**
 * Tasks that are approved but blocked by dependencies — the queue is not
 * exhausted, it is waiting, and the runtime must say so instead of closing.
 * @param chapters - the queue.
 * @returns the blocked tasks with the dependency ids they still need.
 */
export function blockedTasks(chapters: readonly Chapter[]): { id: string; missing: string[] }[] {
  return chapters
    .filter(chapter => chapter.status === 'COMMITTED' && !dependenciesSatisfied(chapter, chapters))
    .map(chapter => ({
      id: chapter.id,
      missing: (chapter.dependencies ?? []).filter(id => !dependenciesSatisfied({ ...chapter, dependencies: [id] }, chapters)),
    }))
}

/**
 * Apply M2's queue operations atomically.
 *
 * Every mutation is validated against the live queue first: an operation that
 * targets the running task, an already-completed task, or an unknown id is
 * rejected rather than silently applied to a stale view.
 * @param chapters - current queue.
 * @param operations - requested operations, in order.
 * @param version - plan version assigned to inserted tasks.
 * @param activeIndex - index of the running task, when any.
 * @returns the new queue plus what happened.
 */
function applyOperationsUnchecked(
  chapters: readonly Chapter[],
  operations: readonly QueueOperation[],
  version: number,
  activeIndex?: number,
): QueueResult {
  const next = chapters.map(chapter => chapter.status === 'RUNNING' || chapter.status === 'COMPLETED' ? chapter : ({ ...chapter }))
  const activeId = activeIndex === undefined ? undefined : chapters[activeIndex]?.id
  const applied: string[] = []
  const rejected: string[] = []
  let changed = false

  const mutableStatus = (index: number): boolean => next[index]?.id !== activeId
    && next[index]?.status !== 'COMPLETED'
    && next[index]?.status !== 'RUNNING'
    && next[index]?.status !== 'CANCELLED'

  for (const operation of operations) {
    if (operation.op === 'INSERT') {
      const task = operation.task
      if (task.updateFields !== undefined && !task.updateFields.includes('objective') && !task.updateFields.includes('title')) {
        rejected.push(`INSERT ${task.id}: objective required`); continue
      }
      if (task.id === '' || next.some(chapter => chapter.id === task.id)) {
        rejected.push(`INSERT ${task.id || '(no id)'}: id already exists`)
        continue
      }
      const after = operation.afterId === undefined
        ? (activeIndex === undefined ? next.length - 1 : activeIndex)
        : next.findIndex(chapter => chapter.id === operation.afterId)
      if (operation.afterId !== undefined && after < 0) {
        rejected.push(`INSERT ${task.id}: unknown after_id ${operation.afterId}`)
        continue
      }
      const at = after < 0 ? next.length : after + 1
      next.splice(at, 0, { ...task, origin: task.origin || version })
      applied.push(`INSERT ${task.id}`)
      changed = true
      continue
    }
    const label = `${operation.op} ${operation.taskId}`
    const index = next.findIndex(chapter => chapter.id === operation.taskId)
    if (index < 0) {
      rejected.push(`${label}: unknown task`)
      continue
    }
    if (operation.op === 'KEEP') {
      applied.push(label)
      continue
    }
    if (!mutableStatus(index)) {
      rejected.push(`${label}: task is running, delivered or cancelled`)
      continue
    }
    const chapter = next[index] as Chapter
    if (operation.op === 'APPROVE') {
      if (chapter.status === 'COMMITTED') { applied.push(label); continue }
      if (chapter.status === 'LOCKED') { rejected.push(`${label}: locked`); continue }
      next[index] = { ...chapter, status: 'COMMITTED' } as Chapter
    } else if (operation.op === 'LOCK') {
      next[index] = { ...chapter, status: 'LOCKED' } as Chapter
    } else if (operation.op === 'UNLOCK') {
      if (chapter.status !== 'LOCKED') { rejected.push(`${label}: not locked`); continue }
      next[index] = { ...chapter, status: 'TENTATIVE' } as Chapter
    } else if (operation.op === 'REMOVE' || operation.op === 'INVALIDATE') {
      next[index] = { ...chapter, status: 'CANCELLED' as ChapterStatus } as Chapter
    } else if (operation.op === 'CONVERGE') {
      next[index] = { ...chapter, status: 'TENTATIVE' } as Chapter
    } else {
      rejected.push(`${label}: terminal operations are decided by the decision layer`)
      continue
    }
    applied.push(label)
    changed = true
  }
  return { chapters: next, applied, rejected, changed }
}

/** Validate the entire candidate graph before committing any mutation. */
export function validateTaskGraph(chapters: readonly Chapter[]): string[] {
  const errors: string[] = []
  const ids = new Map<string, Chapter>()
  for (const task of chapters) {
    if (!task.id || ids.has(task.id)) errors.push(`duplicate or empty task id: ${task.id}`)
    ids.set(task.id, task)
  }
  const visiting = new Set<string>(), visited = new Set<string>()
  const walk = (id: string, path: string[]): void => {
    if (visiting.has(id)) { errors.push(`dependency cycle: ${[...path, id].join(' -> ')}`); return }
    if (visited.has(id)) return
    const task = ids.get(id)
    if (!task || task.status === 'CANCELLED') return
    visiting.add(id)
    for (const dep of task.dependencies ?? []) {
      if (!ids.has(dep) || ids.get(dep)?.status === 'CANCELLED') errors.push(`${id}: missing dependency ${dep}`)
      else walk(dep, [...path, id])
    }
    visiting.delete(id); visited.add(id)
  }
  for (const task of chapters) walk(task.id, [])
  return [...new Set(errors)]
}

/** One all-or-nothing transaction for task upserts, ordering and operations. */
export function updateTaskQueue(chapters: readonly Chapter[], tasks: readonly Chapter[], operations: readonly QueueOperation[], version: number,
  activeIndex?: number, mode: 'upsert' | 'replace' = 'upsert'): QueueResult {
  if (tasks.length === 0 && operations.length === 0) return { chapters: [...chapters], applied: [], rejected: [], changed: false }
  let next = chapters.map(task => task.status === 'RUNNING' || task.status === 'COMPLETED' ? task : ({ ...task }))
  const rejected: string[] = []
  const supplied = new Set<string>()
  const futureOnly = (task: Chapter): Chapter => {
    const { completion, outputRevision, outputStart, outputEnd, ...rest } = task
    return { ...rest, status: task.status === 'COMPLETED' || task.status === 'RUNNING' ? 'COMMITTED' : task.status }
  }
  /**
   * Build the patch for a partial update under the same rule the parser uses:
   * only a usable, explicitly assigned value counts. An absent/empty/misspelled
   * enum must not erase the value the task already had, and a direction repaired
   * from a mis-filed DELIVERY is only a fallback — a legal existing direction
   * wins.
   */
  const mergeablePatch = (task: Chapter, old: Chapter | undefined): Record<string, unknown> => {
    const patch: Record<string, unknown> = {}
    const deliveryRepair = task.normalization?.some(note => note.field === 'direction' && note.reason === 'direction-delivery') === true
    for (const key of task.updateFields ?? []) {
      const value = (task as Record<string, unknown>)[key]
      if (value === undefined) continue
      if (key === 'strategy' && coerceStrategy(value) === undefined) continue
      if (key === 'direction') {
        if (coerceDirection(value) === undefined) continue
        if (deliveryRepair && old?.direction !== undefined) continue
      }
      if (key === 'expressionIntent' && asExpressionIntent(value) === undefined) continue
      patch[key] = value
    }
    return patch
  }
  for (const task of tasks) {
    if (supplied.has(task.id)) { rejected.push(`duplicate task update ${task.id}`); continue }
    supplied.add(task.id)
    const index = next.findIndex(old => old.id === task.id)
    const old = next[index]
    if (old?.status === 'RUNNING' || old?.status === 'COMPLETED') continue
    if (old?.status === 'CANCELLED') { rejected.push(`cannot revive cancelled task ${task.id}`); continue }
    const patch = old !== undefined && task.updateFields !== undefined ? mergeablePatch(task, old) : task
    const updated = { ...old, ...patch, id: task.id, origin: version } as Chapter
    // Keep the parser's repair record visible on the merged task; it is not
    // part of plan identity, so it never makes an unchanged plan look changed.
    if (task.normalization !== undefined) updated.normalization = task.normalization
    delete updated.updateFields
    if (old === undefined && task.updateFields !== undefined && !task.updateFields.includes('objective') && !task.updateFields.includes('title')) {
      rejected.push(`new task ${task.id} requires an objective`); continue
    }
    if (old?.status === 'COMMITTED' && updated.status === 'TENTATIVE') updated.status = 'COMMITTED'
    const safe = futureOnly(updated)
    if (index < 0) next.push(safe)
    else next[index] = samePlan([old], [safe]) ? old : safe
  }
  if (mode === 'replace') {
    const cancelled = new Set(operations.filter(op => op.op === 'REMOVE' || op.op === 'INVALIDATE').map(op => (op as { taskId: string }).taskId))
    const omitted = chapters.filter(task => ['COMMITTED', 'TENTATIVE', 'LOCKED'].includes(task.status) && !supplied.has(task.id) && !cancelled.has(task.id))
    if (omitted.length) rejected.push(`replacement would drop unfinished tasks: ${omitted.map(t => t.id).join(', ')}; cancel explicitly with a reason`)
    else {
      const prefix = next.filter(task => ['RUNNING', 'COMPLETED', 'CANCELLED'].includes(task.status))
      next = [...prefix, ...tasks.filter(task => !prefix.some(p => p.id === task.id)).map(task => next.find(t => t.id === task.id)!) , ...next.filter(task => cancelled.has(task.id))]
    }
  }
  const result = applyOperationsUnchecked(next, operations.map(op => op.op === 'INSERT' ? { ...op, task: futureOnly(op.task) } : op), version, activeIndex === undefined ? undefined : next.findIndex(t => t.id === chapters[activeIndex]?.id))
  rejected.push(...result.rejected, ...validateTaskGraph(result.chapters))
  const frozen = chapters.filter(task => task.status === 'COMPLETED' || task.status === 'RUNNING')
  if (frozen.some((task, index) => result.chapters[index]?.id !== task.id)) rejected.push('cannot insert or reorder before the running/delivered prefix')
  if (rejected.length) return { chapters: [...chapters], applied: [], rejected: [...new Set(rejected)], changed: false }
  return { chapters: result.chapters, applied: [...tasks.map(t => `UPSERT ${t.id}`), ...result.applied], rejected: [], changed: JSON.stringify(chapters) !== JSON.stringify(result.chapters) }
}

export function applyQueueOperations(chapters: readonly Chapter[], operations: readonly QueueOperation[], version: number, activeIndex?: number): QueueResult {
  return updateTaskQueue(chapters, [], operations, version, activeIndex)
}
