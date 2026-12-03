/**
 * One per-agent "last visual" slot shared by the structured chart tool and the
 * free-form SVG figure tool. Both follow the same review pipeline: generate an
 * image, inspect it, then publish it with the argument-less `publish_chart`.
 */
export interface VisualDraft {
  chart_id: string
  image: {
    attachmentId: string
    mediaType: string
    bytes: number
    width: number
    height: number
    name?: string
  }
}

/** Stable agent identity used by both visual tools. */
export function visualAgentKey(exec: any): string {
  return String(exec?.agent?.id ?? exec?.agent?.session?.id ?? exec?.sessionId ?? exec?.agent?.sessionId ?? 'default')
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

/** Bounded per-agent draft store; a later draw replaces the previous draft. */
export class VisualDraftStore {
  private readonly drafts = new Map<string, VisualDraft>()

  set(exec: any, draft: VisualDraft): void {
    this.drafts.set(visualAgentKey(exec), draft)
  }

  delete(exec: any): void {
    this.drafts.delete(visualAgentKey(exec))
  }

  take(exec: any): VisualDraft | undefined {
    const key = visualAgentKey(exec)
    const draft = this.drafts.get(key)
    this.drafts.delete(key)
    return draft
  }

  clear(): void {
    this.drafts.clear()
  }
}

/**
 * Per-agent record of the last chart that already went through publish_chart.
 * Publishing is one-shot: the draft is consumed, so a later publish call with
 * an empty slot must say "this chart was already published, draw a new one"
 * rather than the generic "no draft" hint that invites a blind retry.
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
