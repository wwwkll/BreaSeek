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
