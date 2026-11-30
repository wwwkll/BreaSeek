/** M2 execution: an independent, cache-friendly planner model call. */
import type { CogConfig } from './config.ts'
import { deepFreeze } from './util.ts'
import type { ObservedUsage } from './observer.ts'

export interface PlanRequest {
  /** Stable conversation built by the turn (grows only at the tail). */
  messages: any[]
  system: string
  provider: string
  model: string
  /** Cancellation from the owning turn or user-objective version. */
  signal: AbortSignal | undefined
  sessionId: string
  /** Planning operation, used for trace attribution and budget selection. */
  op?: string
  /** Per-call timeout; defaults to `m2TimeoutMs`. Fast classification uses a tighter budget. */
  timeoutMs?: number
  /** Deprecated compatibility field, ignored: global model output settings win. */
  maxTokens?: number
}

export interface PlanReply {
  text: string
  latencyMs: number
  usage: ObservedUsage
  /** 'stop' | 'max-tokens' | 'error' | 'aborted' | 'unknown' */
  finish: string
}

export type PlanOutcome =
  | { ok: true; reply: PlanReply }
  | { ok: false; reason: string; partial: PlanReply }

/** One M2 planner bound to the plugin context and configuration. */
export class Planner {
  private readonly ctx: any
  private readonly config: CogConfig
  private readonly log: (message: string, ...args: unknown[]) => void
  /** Last failure, surfaced by the status tool so a misconfiguration is diagnosable. */
  lastError: string | undefined

  constructor(
    ctx: any,
    config: CogConfig,
    log: (message: string, ...args: unknown[]) => void,
  ) {
    this.ctx = ctx
    this.config = config
    this.log = log
  }

  /**
   * Run one planner request. Provider failures are reported, never thrown: the
   * caller keeps the committed plan and the turn never blocks on M2.
   * @param request - the prepared transcript and route.
   * @returns the reply or the failure reason.
   */
  async plan(request: PlanRequest): Promise<PlanOutcome> {
    const started = Date.now()
    const controller = new AbortController()
    const onAbort = (): void => controller.abort(request.signal?.reason)
    request.signal?.addEventListener('abort', onAbort, { once: true })
    if (request.signal?.aborted) onAbort()
    let timedOut = false
    const timeoutMs = request.timeoutMs ?? this.config.m2TimeoutMs
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('COG-1 planner timeout'))
    }, timeoutMs)
    /**
     * The provider renders every abort as the same generic "Request was
     * aborted", so the trace has to say which abort happened: a call that will
     * never answer, or a turn that ended underneath it.
     */
    const abortReason = (): string => timedOut
      ? `timeout: no planner reply within ${timeoutMs}ms`
      : `cancelled: ${String(request.signal?.reason?.message ?? 'the owning request ended before the planner replied')}`
    const options: Record<string, unknown> = {
      provider: request.provider,
      model: request.model,
      system: request.system,
      messages: request.messages,
      temperature: this.config.m2Temperature,
      signal: controller.signal,
      sessionId: request.sessionId,
    }
    // Follow the model/provider settings by default: no output cap and no
    // explicit effort unless the user configured them.
    // Output length belongs to the global model/provider configuration. Legacy
    // per-plugin budgets are accepted for migration, but never sent to the LLM.
    if (this.config.m2ReasoningEffort !== '') options.reasoningEffort = this.config.m2ReasoningEffort
    let text = ''
    let finish = 'unknown'
    const usage: ObservedUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    const fail = (reason: string): PlanOutcome => {
      this.lastError = reason
      this.log('planner failed: %s', reason)
      return { ok: false, reason, partial: { text, usage: { ...usage }, latencyMs: Date.now() - started, finish } }
    }
    try {
      // The options object itself must stay extensible: provider extensions
      // attach request-scoped symbols to it before dispatch.
      const stream = this.ctx.llm.stream(options)
      const iterator = stream[Symbol.asyncIterator]()
      while (true) {
        if (controller.signal.aborted) return fail(abortReason())
        let rejectAbort: () => void = () => {}
        const aborted = new Promise<never>((_, reject) => {
          rejectAbort = () => reject(new Error(abortReason()))
          controller.signal.addEventListener('abort', rejectAbort, { once: true })
        })
        let next: IteratorResult<any>
        try {
          next = await Promise.race([iterator.next(), aborted])
        } finally {
          controller.signal.removeEventListener('abort', rejectAbort)
          if (controller.signal.aborted) void Promise.resolve(iterator.return?.()).catch(() => {})
        }
        if (next.done) break
        const chunk = next.value
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'usage' && chunk.usage !== undefined) {
          usage.inputTokens = chunk.usage.inputTokens ?? 0
          usage.outputTokens = chunk.usage.outputTokens ?? 0
          usage.cacheReadTokens = chunk.usage.cacheReadTokens ?? 0
          usage.cacheWriteTokens = chunk.usage.cacheWriteTokens ?? 0
        } else if (chunk.type === 'finish') {
          finish = chunk.reason?.kind ?? 'unknown'
          if (finish === 'error' || finish === 'aborted') {
            const failure = chunk.reason?.failure
            if (finish === 'aborted' && controller.signal.aborted) return fail(abortReason())
            return fail(`${finish}: ${String(failure?.code ?? '')} ${String(failure?.message ?? '')}`.trim())
          }
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return fail(abortReason())
      return fail(`threw: ${String((error as Error)?.message ?? error)}`)
    } finally {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    }
    const latencyMs = Date.now() - started
    if (text.trim() === '') return fail(`empty response (finish=${finish})`)
    this.lastError = undefined
    return { ok: true, reply: { text, latencyMs, usage, finish } }
  }
}

/**
 * Build an assistant-role message for the planner transcript.
 * @param text - previous planner output.
 * @param provider - route that produced it.
 * @param model - model that produced it.
 * @returns a message accepted by `llm.stream`.
 */
export function assistantTranscriptMessage(text: string, provider: string, model: string): any {
  return deepFreeze({
    id: globalThis.crypto.randomUUID(),
    role: 'assistant',
    content: [{ type: 'text', text }],
    source: { kind: 'model', provider, model },
  })
}
