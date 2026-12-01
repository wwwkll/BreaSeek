/** Live M1 output observation over `agent/assistant-stream`. */
import { estimateTokens } from './util.ts'
import { VisibleBodyCounter } from './visible.ts'

/** One process-local assistant stream publication, as the Host emits it. */
export interface AssistantStreamFrame {
  readonly type: 'start' | 'chunk' | 'end'
  readonly attemptId: string
  readonly revision: number
  readonly turn?: number
  readonly step?: number
  readonly index?: number
  readonly time?: number
  readonly chunk?: Record<string, any>
  readonly outcome?: { readonly kind: 'committed' | 'abandoned'; readonly eventType?: string }
}

/** Usage facts reported by one attempt. */
export interface ObservedUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/**
 * Accumulates the assistant's user-visible text from stream deltas while
 * deduplicating retries and repeated frames.
 *
 * Observation is continuous; the orchestrator decides when it is worth waking
 * the planner. Buffer updates never block M1.
 */
export class StreamObserver {
  /** Every user-visible character written in this turn so far. */
  private committed = ''
  private committedParts: string[] = []
  private committedVisible = new VisibleBodyCounter()
  private liveVisible = new VisibleBodyCounter()
  /** Text of the attempt currently streaming. */
  private live = ''
  private liveReasoning = ''
  private reasoningStep = 0
  private committedReasoning: string[] = []
  private attemptId = ''
  private revision = -1
  private nextIndex = 0
  private currentStep = 0
  private tokens = 0
  private attemptTokens = 0
  private markedTokens = 0
  private firstTokenAt: number | undefined
  private textSinceMark = ''
  usage: ObservedUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

  /** Reset for a new turn, preserving nothing. */
  reset(): void {
    this.committed = ''
    this.committedParts = []
    this.committedVisible = new VisibleBodyCounter()
    this.liveVisible = new VisibleBodyCounter()
    this.live = ''
    this.liveReasoning = ''
    this.reasoningStep = 0
    this.committedReasoning = []
    this.attemptId = ''
    this.revision = -1
    this.nextIndex = 0
    this.currentStep = 0
    this.tokens = 0
    this.attemptTokens = 0
    this.markedTokens = 0
    this.firstTokenAt = undefined
    this.textSinceMark = ''
    this.usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  }

  /**
   * Feed one frame.
   * @param frame - the published frame.
   * @param now - wall-clock milliseconds.
   * @returns what changed, for the orchestrator's scheduling decisions.
   */
  feed(frame: AssistantStreamFrame, now: number): { started: boolean; ended: boolean; addedTokens: number; firstToken: boolean; abandoned?: boolean } {
    if (frame.type === 'start') {
      // A retry allocates a fresh attempt id; a duplicate start for the current
      // attempt (a replacement) restarts its chunk index. `revision` increments
      // on every published frame, so it can never gate chunk acceptance.
      // A replacement start without a committed end abandons the live attempt.
      const abandoned = this.live !== ''
      this.textSinceMark = this.textSinceMark.slice(0, Math.max(0, this.textSinceMark.length - this.live.length))
      this.tokens -= this.attemptTokens
      this.markedTokens = Math.min(this.markedTokens, this.tokens)
      this.attemptTokens = 0
      this.attemptId = frame.attemptId
      this.revision = frame.revision
      this.nextIndex = 0
      this.currentStep = frame.step ?? 0
      this.live = ''
      this.liveReasoning = ''
      this.liveVisible = this.committedVisible.clone()
      return { started: true, ended: false, addedTokens: 0, firstToken: false, abandoned }
    }
    if (frame.type === 'end') {
      if (frame.attemptId !== this.attemptId) return { started: false, ended: false, addedTokens: 0, firstToken: false }
      const outcome = frame.outcome
      if (outcome?.kind === 'abandoned') {
        this.textSinceMark = this.textSinceMark.slice(0, Math.max(0, this.textSinceMark.length - this.live.length))
        this.tokens -= this.attemptTokens
        this.markedTokens = Math.min(this.markedTokens, this.tokens)
        this.attemptTokens = 0
        this.live = ''
        this.liveVisible = this.committedVisible.clone()
      } else {
        this.commitLive()
        this.attemptTokens = 0
        if (outcome?.kind === 'committed' && this.liveReasoning.trim() !== '') {
          if (this.reasoningStep !== this.currentStep) this.committedReasoning = []
          this.reasoningStep = this.currentStep
          this.committedReasoning.push(this.liveReasoning)
        }
      }
      this.liveReasoning = ''
      return { started: false, ended: true, addedTokens: 0, firstToken: false, abandoned: outcome?.kind === 'abandoned' }
    }
    const chunk = frame.chunk
    if (chunk === undefined) return { started: false, ended: false, addedTokens: 0, firstToken: false }
    if (frame.attemptId !== this.attemptId) return { started: false, ended: false, addedTokens: 0, firstToken: false }
    const index = frame.index ?? this.nextIndex
    if (index < this.nextIndex) return { started: false, ended: false, addedTokens: 0, firstToken: false }
    this.nextIndex = index + 1
    if (chunk.type === 'usage' && chunk.usage !== undefined) {
      const usage = chunk.usage as ObservedUsage
      this.usage = {
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        cacheReadTokens: usage.cacheReadTokens ?? 0,
        cacheWriteTokens: usage.cacheWriteTokens ?? 0,
      }
      return { started: false, ended: false, addedTokens: 0, firstToken: false }
    }
    if (chunk.type === 'reasoning-delta') this.liveReasoning += String(chunk.text ?? '')
    if (chunk.type !== 'text-delta') return { started: false, ended: false, addedTokens: 0, firstToken: false }
    const text = String(chunk.text ?? '')
    if (text === '') return { started: false, ended: false, addedTokens: 0, firstToken: false }
    const first = this.firstTokenAt === undefined
    if (first) this.firstTokenAt = now
    this.live += text
    this.liveVisible.feed(text)
    this.textSinceMark += text
    const added = estimateTokens(text)
    this.tokens += added
    this.attemptTokens += added
    return { started: false, ended: false, addedTokens: added, firstToken: first }
  }

  private commitLive(): void {
    if (this.live !== '') {
      this.committed += this.live
      this.committedParts.push(this.live)
      this.committedVisible = this.liveVisible.clone()
      this.live = ''
    }
  }

  /** Full user-visible answer text of this turn, including the live attempt. */
  /** Durable delivered text; abandoned attempts never contribute to pressure. */
  get deliveredAnswer(): string { return this.committed }
  reasoningForStep(step: number): string {
    return this.reasoningStep === step ? this.committedReasoning.join('\n\n') : ''
  }

  /** Preserve message boundaries when interpreting Markdown headings. */
  get deliveredArticle(): string { return this.committedParts.join('\n') }
  /** Includes currently visible streaming output, computed incrementally rather than rescanning history. */
  get visibleChars(): number { return this.liveVisible.count }

  get answer(): string {
    return this.committed + this.live
  }

  /** Tokens generated in this turn. */
  get totalTokens(): number {
    return this.tokens
  }

  /** Tokens generated since the planner's last checkpoint. */
  get unmarkedTokens(): number {
    return this.tokens - this.markedTokens
  }

  /** Text generated since the planner's last checkpoint. */
  get unmarkedText(): string {
    return this.textSinceMark
  }

  /** Mark the current position as seen by the planner. */
  mark(): void {
    this.markedTokens = this.tokens
    this.textSinceMark = ''
  }

  /** Index of the step currently streaming. */
  get step(): number {
    return this.currentStep
  }

  /** Time of the first visible token of this turn, if any. */
  get firstTokenTime(): number | undefined {
    return this.firstTokenAt
  }
}
