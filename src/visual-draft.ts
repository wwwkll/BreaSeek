/**
 * One per-agent "last visual" slot shared by the structured chart tool and the
 * free-form SVG figure tool. Both follow the same review pipeline: generate an
 * image, inspect it, then publish it with the argument-less `publish_chart`.
 *
 * Since v3.33 the slot also keeps the editable source and a monotonically
 * increasing revision, so `revise_chart` can apply a restricted change to the
 * current unreviewed draft, re-render it, and replace the draft atomically.
 * Everything stays bound to the session/agent/turn that produced it.
 */
export interface VisualImage {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

/** What the model sees: an attachment plus the draft handle for a revision. */
export interface VisualDraft {
  chart_id: string
  image: VisualImage
  /** Stable handle for `revise_chart`; absent only for legacy drafts. */
  draft_id?: string
  /** Current revision of the editable source; `revise_chart` bumps it. */
  revision?: number
  /** Editable targets of the current source, e.g. `node:a` or an SVG id. */
  targets?: string[]
  /** True when a revision request changed nothing and the old draft was kept. */
  reused?: boolean
  /** Phase timings, for diagnosing the first-render wait. Never user-visible. */
  timings?: Record<string, number>
}

/** Which tool produced the draft; selects how a revision is applied. */
export type VisualKind = 'chart' | 'svg'

/** Editable source kept beside the rendered image. */
export interface VisualSource {
  kind: VisualKind
  /** Normalized structured chart spec (chart drafts only). */
  spec?: any
  /** Checked SVG source (figure drafts only). */
  svg?: string
  title?: string
  name?: string
  /** Absolute output directory for SVG re-rendering. */
  directory?: string
}

/** Session/agent/turn binding of a draft. `unknown` means the Host hid it. */
export interface VisualIdentity {
  session: string
  agent: string
  turn: string
}

/** One unreviewed draft: source + rendered value + version. */
export interface VisualDraftRecord {
  draft_id: string
  revision: number
  identity: VisualIdentity
  source: VisualSource
  value: VisualDraft
  targets: string[]
  created: number
}

/** Stable agent identity used by both visual tools. */
export function visualAgentKey(exec: any): string {
  return String(exec?.agent?.id ?? exec?.agent?.session?.id ?? exec?.sessionId ?? exec?.agent?.sessionId ?? 'default')
}

/**
 * Best-effort turn identity. DSH does not guarantee a turn id on every tool
 * execution, so an absent one stays `unknown` and turn binding is skipped
 * rather than guessed: a wrong guess would reject a valid revision.
 */
export function visualTurnKey(exec: any): string {
  const candidates = [
    exec?.turnId, exec?.turn?.id, exec?.turn, exec?.turnKey,
    exec?.agent?.turnId, exec?.agent?.turn?.id, exec?.agent?.currentTurn,
    exec?.context?.turnId, exec?.meta?.turnId, exec?.call?.turnId,
    exec?.step?.turnId, exec?.step?.turn?.id,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate !== '') return candidate
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate)
  }
  return 'unknown'
}

/** Identity of the execution that produced or is revising a draft. */
export function visualIdentity(exec: any): VisualIdentity {
  return {
    session: String(exec?.agent?.session?.id ?? exec?.sessionId ?? exec?.agent?.id ?? 'default'),
    agent: visualAgentKey(exec),
    turn: visualTurnKey(exec),
  }
}

/**
 * Per-agent record of which guide replies were already delivered in this
 * session. The draw tools gate on it: a type whose guide was never fetched is
 * rejected with a self-explaining error instead of being rendered blind.
 */
const guideDelivered = new WeakMap<object, Set<string>>()

/** The session's delivered-guide set, or a throwaway set when agent is not an object. */
export function guideSeen(agent: unknown): Set<string> {
  if (agent === null || typeof agent !== 'object') return new Set<string>()
  let seen = guideDelivered.get(agent)
  if (seen === undefined) { seen = new Set<string>(); guideDelivered.set(agent, seen) }
  return seen
}

/** True when the agent is a real object, so gating on `guideSeen` can stick. */
export function gateable(agent: unknown): boolean {
  return agent !== null && typeof agent === 'object'
}

/**
 * Per-agent record of the last chart that already went through publish_chart.
 * Publishing is one-shot: the draft is consumed, so a later publish or revise
 * call must say "this chart was already published, draw a new one" rather than
 * the generic "no draft" hint that invites a blind retry.
 */
const publishedCharts = new WeakMap<object, VisualDraft>()

/** The chart this agent last published, if any. */
export function lastPublishedChart(agent: unknown): VisualDraft | undefined {
  if (agent === null || typeof agent !== 'object') return undefined
  return publishedCharts.get(agent)
}

/** Remember the chart an agent just published. */
export function recordPublished(agent: unknown, draft: VisualDraft): void {
  if (agent === null || typeof agent !== 'object') return
  publishedCharts.set(agent, draft)
}

function identityMismatch(record: VisualDraftRecord, exec: any): string | undefined {
  const current = visualIdentity(exec)
  if (record.identity.session !== current.session) {
    return `这张草稿属于其他会话（${record.identity.session}），不能在这里修订；请在本会话重新生成。`
  }
  if (record.identity.agent !== current.agent) {
    return '这张草稿属于其他 Agent，不能在这里修订；请在本会话重新生成。'
  }
  if (record.identity.turn !== 'unknown' && current.turn !== 'unknown' && record.identity.turn !== current.turn) {
    return `这张草稿属于其他回合（${record.identity.turn}），跨回合不能修订；请在本回合重新生成。`
  }
  return undefined
}

/**
 * Bounded per-agent draft store. A later draw replaces the previous draft, a
 * successful revision replaces it atomically with revision + 1, and publish
 * consumes it. Revision/publish for one agent are serialized, so an old
 * revision can never win a race against a newer one.
 */
export class VisualDraftStore {
  private readonly drafts = new Map<string, VisualDraftRecord>()
  private readonly queues = new Map<string, Promise<unknown>>()
  /**
   * Recent drafts by id, independent of the per-agent slot. This is what lets a
   * request from another session/agent be reported as cross-session reuse
   * rather than as a generic "no draft"; bounded so a long host run cannot grow
   * it without limit.
   */
  private readonly index = new Map<string, VisualDraftRecord>()
  private counter = 0

  private remember(record: VisualDraftRecord): void {
    this.index.set(record.draft_id, record)
    while (this.index.size > 64) {
      const oldest = this.index.keys().next().value
      if (oldest === undefined) break
      this.index.delete(oldest)
    }
  }

  /** Register a freshly rendered draft as revision 1. */
  begin(exec: any, source: VisualSource, value: VisualDraft, targets: string[] = []): VisualDraftRecord {
    const record: VisualDraftRecord = {
      draft_id: `draft-${++this.counter}`,
      revision: 1,
      identity: visualIdentity(exec),
      source,
      value,
      targets: [...targets],
      created: Date.now(),
    }
    this.drafts.set(visualAgentKey(exec), withMeta(record, value))
    this.remember(this.drafts.get(visualAgentKey(exec)) as VisualDraftRecord)
    return this.drafts.get(visualAgentKey(exec)) as VisualDraftRecord
  }

  set(exec: any, draft: VisualDraft): void {
    const record: VisualDraftRecord = {
      draft_id: `draft-${++this.counter}`,
      revision: 1,
      identity: visualIdentity(exec),
      source: { kind: 'chart' },
      value: draft,
      targets: Array.isArray(draft.targets) ? [...draft.targets] : [],
      created: Date.now(),
    }
    this.drafts.set(visualAgentKey(exec), record)
    this.remember(record)
  }

  delete(exec: any): void {
    this.drafts.delete(visualAgentKey(exec))
  }

  take(exec: any): VisualDraft | undefined {
    const key = visualAgentKey(exec)
    const record = this.drafts.get(key)
    this.drafts.delete(key)
    return record?.value
  }

  /** The current unreviewed draft, without consuming it. */
  current(exec: any): VisualDraftRecord | undefined {
    return this.drafts.get(visualAgentKey(exec))
  }

  /** The value this agent last published, if any. */
  published(exec: any): VisualDraft | undefined {
    return lastPublishedChart(exec?.agent)
  }

  /** Run one store operation per agent in FIFO order. */
  private serial<T>(exec: any, work: () => Promise<T> | T): Promise<T> {
    const key = visualAgentKey(exec)
    const previous = this.queues.get(key) ?? Promise.resolve()
    const result = previous.then(work, work)
    this.queues.set(key, result.then(() => undefined, () => undefined))
    return result
  }

  /**
   * Consume the current draft for publication. Serialized against revisions so
   * a publish can never race a revision of the same draft.
   */
  publish(exec: any): Promise<VisualDraft> {
    return this.serial(exec, () => {
      const key = visualAgentKey(exec)
      const record = this.drafts.get(key)
      if (record === undefined) {
        const published = lastPublishedChart(exec?.agent)
        if (published !== undefined) {
          throw new Error(`这张图已经发布过了（图表 ${published.chart_id}），图片已贴在当时 publish_chart 的位置，同一张图不会再次发布。要出新图，请重新调用 draw_chart 或 svg_figure 画一张不同的图，看过后再 publish_chart。`)
        }
        throw new Error('没有可发布的待审图；请先调用 draw_chart 或 svg_figure')
      }
      if (record.value.image === undefined) throw new Error('这张图没有可用的图片附件；请重新生成')
      this.drafts.delete(key)
      recordPublished(exec?.agent, record.value)
      return record.value
    })
  }

  /**
   * Apply one restricted revision to the current draft and atomically replace
   * it. `apply` receives the current record and must work on a copy; when it
   * throws, the previous draft (and its image) stays untouched.
   */
  revise(
    exec: any,
    request: { draft_id?: unknown; base_revision?: unknown },
    apply: (record: VisualDraftRecord) => Promise<{ source: VisualSource; value: VisualDraft; targets: string[]; changed: boolean }>,
  ): Promise<{ record: VisualDraftRecord; value: VisualDraft; reused: boolean }> {
    return this.serial(exec, async () => {
      const key = visualAgentKey(exec)
      const requested = typeof request.draft_id === 'string' ? request.draft_id.trim() : ''
      const record = this.drafts.get(key)
      if (record === undefined) {
        // A draft id that exists for another session/agent must be reported as
        // cross-session reuse, not as a generic "no draft" that invites a retry.
        const elsewhere = requested === '' ? undefined : this.index.get(requested)
        if (elsewhere !== undefined) {
          const mismatch = identityMismatch(elsewhere, exec)
          if (mismatch !== undefined) throw new Error(mismatch)
        }
        const published = lastPublishedChart(exec?.agent)
        if (published !== undefined) {
          throw new Error(`这张图已经发布过了（图表 ${published.chart_id}），发布后的图片不能再修改。要调整请重新调用 draw_chart 或 svg_figure 画一张新图。`)
        }
        throw new Error('没有可修订的未发布草稿；请先调用 draw_chart 或 svg_figure，看到返回的草稿标识后再修订。')
      }
      const mismatch = identityMismatch(record, exec)
      if (mismatch !== undefined) throw new Error(mismatch)
      if (requested === '') throw new Error(`缺少草稿标识 draft_id；当前未发布草稿是 ${record.draft_id}。`)
      if (requested !== record.draft_id) {
        throw new Error(`草稿标识不匹配：当前未发布草稿是 ${record.draft_id}，不是 ${requested}。`)
      }
      const base = typeof request.base_revision === 'number' ? request.base_revision : Number(request.base_revision)
      if (!Number.isInteger(base) || base < 1) {
        throw new Error(`base_revision 必须是正整数；当前草稿版本是 ${record.revision}。`)
      }
      if (base !== record.revision) {
        throw new Error(`草稿版本已过期：当前版本是 ${record.revision}，你提交的是 ${base}。请按最新版本重新修订。`)
      }
      const result = await apply(record)
      if (!result.changed) {
        return { record, value: { ...record.value, draft_id: record.draft_id, revision: record.revision, targets: record.targets, reused: true }, reused: true }
      }
      const next: VisualDraftRecord = {
        ...record,
        revision: record.revision + 1,
        source: result.source,
        targets: [...result.targets],
        value: result.value,
      }
      const stored = this.drafts.get(key)
      // Only replace when the version is still the one this revision started
      // from; serialization makes that the normal case, this is a guard.
      if (stored !== undefined && stored.revision !== record.revision) {
        throw new Error(`草稿版本已过期：当前版本是 ${stored.revision}，请按最新版本重新修订。`)
      }
      const committed = withMeta(next, result.value)
      this.drafts.set(key, committed)
      this.remember(committed)
      return { record: committed, value: committed.value, reused: false }
    })
  }

  clear(): void {
    this.drafts.clear()
    this.index.clear()
  }
}

/** Attach the draft handle to the model-facing value. */
function withMeta(record: VisualDraftRecord, value: VisualDraft): VisualDraftRecord {
  return {
    ...record,
    value: { ...value, draft_id: record.draft_id, revision: record.revision, targets: [...record.targets] },
  }
}
