/** M2 execution: an independent, cache-friendly planner model call. */
import type { CogConfig } from './config.ts'
import { deepFreeze } from './util.ts'
import type { ObservedUsage } from './observer.ts'
import { getSessionThinkingMode } from './switch.ts'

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
  /**
   * Per-session M2 thinking mode for this call (RESEARCH-DELIVERY-PLAN §4.2).
   * When omitted, the planner falls back to the session settings store and,
   * when the session has no override, to the legacy global `m2ReasoningEffort`.
   */
  thinkingMode?: M2ThinkingMode
  /**
   * Why this call runs: callers that know whether the call must make a global
   * tradeoff (`divergence-review`, `synthesis`) or only confirm completion
   * (`confirm`, `repair`) pass it explicitly. When omitted it is derived from
   * `op` via {@link purposeForOperation} (orchestrator trigger mapping owns
   * the authoritative distinction; see §4.2).
   */
  purpose?: PlanPurpose
  /**
   * Request-level reasoning effort override (coding mode V1). When present it
   * wins over the session/global thinking settings for this call only; pass
   * `'off'` for archive/advice and `'low'` for a verified light-thinking route.
   * Omit it (the default) to keep the existing behavior untouched.
   */
  reasoningEffort?: string
}

/**
 * Session-scoped M2 thinking mode (RESEARCH-DELIVERY-PLAN §4.2).
 *
 * Only the DeepSeek thinking setting is modelled: `off` sends
 * `reasoningEffort: 'off'`; `key` / `full` omit `reasoningEffort` (use the
 * provider default) for calls that need real thinking, and send `'off'`
 * elsewhere. There is intentionally no `high` / `medium` / numeric choice and
 * no multi-vendor adapter in this iteration. The default is `off` and every
 * session resolves its own value, so one session can never leak its mode into
 * another. A mode change never applies mid-turn: the caller gates it.
 */
export type M2ThinkingMode = 'off' | 'key' | 'full'

/** The default thinking mode for a session without an override. */
export const DEFAULT_THINKING_MODE: M2ThinkingMode = 'off'

/**
 * Why one planner call runs, mapped from RESEARCH-DELIVERY-PLAN §4.2 rows.
 *
 * `divergence-review` and `synthesis` may use the model default thinking;
 * `classify`, `confirm` and `repair` never need it. `plan` covers initial
 * planning, lookahead, acceptance and dependency repair.
 */
export type PlanPurpose =
  | 'classify'
  | 'plan'
  | 'divergence-review'
  | 'synthesis'
  | 'confirm'
  | 'repair'

/**
 * Derive the call purpose from a planning operation when the caller did not
 * pass an explicit one. The orchestrator's trigger mapping may refine
 * `checkpoint` into `synthesis` (a real global tradeoff) or `confirm`
 * (merely checking completion); this fallback treats an unrefined
 * `checkpoint` as `confirm` so thinking stays off unless a caller opts in.
 * @param op - operation name from the trigger mapping.
 * @returns the fallback purpose.
 */
export function purposeForOperation(op: string | undefined): PlanPurpose {
  if (op === 'classify') return 'classify'
  if (op === 'divergence-review') return 'divergence-review'
  if (op === 'synthesis') return 'synthesis'
  if (op === 'repair') return 'repair'
  if (op === 'initial' || op === 'lookahead' || op === 'chapter' || op === 'replan') return 'plan'
  return 'confirm'
}

/**
 * Resolve the `reasoningEffort` to send for one call under §4.2.
 *
 * Returns `'off'` to send `reasoningEffort: 'off'`, or `undefined` to omit
 * the field and use the provider default. The string `"default"` is never
 * returned: omitting the field is the default. Unknown modes fall back to
 * `off` so a bad value can only disable thinking, never enable it.
 * @param mode - session thinking mode.
 * @param purpose - why this call runs.
 * @returns `'off'` or `undefined` (omit the field).
 */
export function resolveReasoningEffort(mode: M2ThinkingMode | string, purpose: PlanPurpose): 'off' | undefined {
  if (mode === 'full') return purpose === 'classify' ? 'off' : undefined
  if (mode === 'key') return purpose === 'divergence-review' || purpose === 'synthesis' ? undefined : 'off'
  return 'off'
}

/**
 * Whether this call uses the provider default thinking (field omitted).
 * @param mode - session thinking mode.
 * @param purpose - why this call runs.
 * @returns true when `reasoningEffort` must be omitted.
 */
export function usesDefaultThinking(mode: M2ThinkingMode | string, purpose: PlanPurpose): boolean {
  return resolveReasoningEffort(mode, purpose) === undefined
}

export interface PlanReply {
  text: string
  latencyMs: number
  usage: ObservedUsage
  /** 'stop' | 'max-tokens' | 'error' | 'aborted' | 'unknown' */
  finish: string
}

/**
 * Why one planner call failed, as reported by DSH/provider facts.
 *
 * The orchestrator routes each kind to its own path: only a verifiable context
 * overflow may open a new M2 context segment; connection failures, timeouts,
 * cancellation, output truncation and protocol errors are never retried as an
 * overflow. `code` is the provider-neutral DSH failure code (`LlmFailure.code`)
 * when the caller supplied one; `message` is for diagnostics only.
 */
export type PlanFailureKind =
  | 'context-overflow'
  | 'connection'
  | 'rate-limit'
  | 'cancelled'
  | 'timeout'
  | 'output-truncated'
  | 'protocol'
  | 'unknown'

export interface PlanFailure {
  kind: PlanFailureKind
  code: string | undefined
  message: string
}

export type PlanOutcome =
  | { ok: true; reply: PlanReply }
  | { ok: false; reason: string; failure: PlanFailure; partial: PlanReply }

/**
 * Canonical DSH failure code for a request rejected because the routed model's
 * context window was exceeded. DSH's `isContextWindowExceededError` uses the
 * same wording classifier; the plugin copies the wording instead of importing
 * the host package (workspace plugins cannot resolve it).
 */
export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED'

/** Structured codes and plain phrases that explicitly name a context bound being exceeded. */
const STRUCTURED_CONTEXT_OVERFLOW = new RegExp(
  String.raw`(?:^|[^a-z0-9])context[\s_-](?:length|window)[\s_-]`
  + String.raw`(?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]exceeded)(?:$|[^a-z0-9])`,
  'i',
)
const TOO_LARGE_FOR_CONTEXT = new RegExp(
  String.raw`\b(?:request|prompt|input|messages?)\s+(?:is\s+|are\s+)?`
  + String.raw`too\s+(?:large|long)\s+for\s+(?:(?:this|the)\s+)?`
  + String.raw`(?:model(?:'s)?\s+)?context(?:\s+window)?\b`,
  'i',
)
const EXCEEDS_MODEL_CONTEXT = new RegExp(
  String.raw`\b(?:input|prompt|request|messages?)\b.{0,40}`
  + String.raw`\b(?:exceed(?:s|ed)?|overflows?|is\s+larger\s+than)\b.{0,40}`
  + String.raw`\b(?:the\s+)?(?:model(?:'s)?\s+)?context(?:\s+(?:length|window))?\b`,
  'i',
)

/**
 * Recognize provider wording that names an exceeded model context bound.
 * @param detail - provider error code/type/message text.
 * @returns true only for explicit context-window overflow wording.
 */
export function isContextOverflowDetail(detail: string): boolean {
  return STRUCTURED_CONTEXT_OVERFLOW.test(detail)
    || /\b(?:maximum|max)(?:\s+(?:allowed|supported))?\s+context\s+(?:length|window)\b/i.test(detail)
    || TOO_LARGE_FOR_CONTEXT.test(detail)
    || /\b(?:input|prompt|request)\s+(?:is\s+)?too\s+(?:long|large)\s+for\s+(?:this|the)\s+model\b/i.test(detail)
    || EXCEEDS_MODEL_CONTEXT.test(detail)
}

/**
 * Classify one failed planner call from facts the host already exposes.
 *
 * Overflow is recognized only from the canonical DSH code or explicit
 * context-window wording, never from size alone: the plugin must not guess a
 * model's capacity or treat a transport problem as a window problem.
 * @param input - failure facts from the finish chunk or a thrown error.
 * @returns the structured failure the orchestrator routes on.
 */
export function classifyPlanFailure(input: {
  code?: string
  message: string
  timedOut?: boolean
  aborted?: boolean
  empty?: boolean
}): PlanFailure {
  const code = input.code
  const message = input.message
  if (input.timedOut === true) return { kind: 'timeout', code, message }
  if (input.aborted === true) return { kind: 'cancelled', code, message }
  if (code === CONTEXT_WINDOW_EXCEEDED_CODE) return { kind: 'context-overflow', code, message }
  if (code === 'RATE_LIMIT' || code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return { kind: 'rate-limit', code, message }
  if (code === 'TIMEOUT') return { kind: 'timeout', code, message }
  if (code === 'ABORTED') return { kind: 'cancelled', code, message }
  if (code === 'TRANSPORT' || code === 'SERVER' || code === 'STREAM_CLOSED'
    || (code === 'EMPTY_RESPONSE' && input.empty !== true)) return { kind: 'connection', code, message }
  if (code === 'MALFORMED_RESPONSE' || code === 'INVALID_RESPONSE' || code === 'INVALID_REQUEST') {
    return { kind: 'protocol', code, message }
  }
  if (code !== undefined && /^HTTP_5\d\d$/.test(code)) return { kind: 'connection', code, message }
  if (code === 'HTTP_429') return { kind: 'rate-limit', code, message }
  // Wording is only trusted when no structured code already classified the
  // failure; a generic transport message that happens to contain "too long"
  // must not open a new context segment.
  if ((code === undefined || code === 'UNKNOWN') && isContextOverflowDetail(message)) {
    return { kind: 'context-overflow', code, message }
  }
  if (input.empty === true) return { kind: 'protocol', code: code ?? 'EMPTY_RESPONSE', message }
  return { kind: 'unknown', code, message }
}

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
    const failAborted = (): PlanOutcome => {
      const reason = abortReason()
      return fail(reason, classifyPlanFailure({ message: reason, timedOut, aborted: !timedOut }))
    }
    // Provider adapters serialize `content` as ContentBlock[]; the coding-mode
    // prompts (and some older callers) pass a plain string. Normalizing here
    // keeps every M2 route on the same wire contract instead of surfacing a
    // misleading TRANSPORT failure from inside the adapter.
    const plannerMessages = (Array.isArray(request.messages) ? request.messages : []).map((message: any) => {
      if (message === null || typeof message !== 'object' || typeof message.content !== 'string') return message
      return { ...message, content: message.content === '' ? [] : [{ type: 'text', text: message.content }] }
    })
    const options: Record<string, unknown> = {
      provider: request.provider,
      model: request.model,
      system: request.system,
      messages: plannerMessages,
      temperature: this.config.m2Temperature,
      signal: controller.signal,
      sessionId: request.sessionId,
    }
    // Follow the model/provider settings by default: no output cap and no
    // explicit effort unless the user configured them.
    // Output length belongs to the global model/provider configuration. Legacy
    // per-plugin budgets are accepted for migration, but never sent to the LLM.
    //
    // Thinking (§4.2) resolves per session, never from shared mutable config:
    // an explicit per-call mode wins, then the session settings store, then the
    // legacy global `m2ReasoningEffort`. `off` sends `reasoningEffort: 'off'`;
    // the provider default omits the field entirely (the string "default" is
    // never sent). With no session override the legacy global keeps its exact
    // meaning (`'off'` default sends `'off'`; `''` omits; any other explicit id
    // is sent as-is for migration).
    const purpose = request.purpose ?? purposeForOperation(request.op)
    if (request.reasoningEffort !== undefined) {
      // Coding-mode request-level choice: one call only, never persisted into
      // the session settings or global config.
      options.reasoningEffort = request.reasoningEffort
    } else {
      const sessionMode = getSessionThinkingMode(request.sessionId)
      const thinkingMode = request.thinkingMode ?? sessionMode
      if (thinkingMode !== undefined) {
        const effort = resolveReasoningEffort(thinkingMode, purpose)
        if (effort !== undefined) options.reasoningEffort = effort
      } else if (this.config.m2ReasoningEffort !== '') {
        options.reasoningEffort = this.config.m2ReasoningEffort
      }
    }
    let text = ''
    let finish = 'unknown'
    const usage: ObservedUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    const fail = (reason: string, failure?: PlanFailure): PlanOutcome => {
      const classified = failure ?? classifyPlanFailure({ message: reason })
      this.lastError = reason
      this.log('planner failed: %s (%s)', reason, classified.kind)
      return { ok: false, reason, failure: classified, partial: { text, usage: { ...usage }, latencyMs: Date.now() - started, finish } }
    }
    try {
      // The options object itself must stay extensible: provider extensions
      // attach request-scoped symbols to it before dispatch.
      const stream = this.ctx.llm.stream(options)
      const iterator = stream[Symbol.asyncIterator]()
      while (true) {
        if (controller.signal.aborted) return failAborted()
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
            const failureCode = typeof failure?.code === 'string' ? failure.code : undefined
            const detail = `${failureCode ?? ''} ${String(failure?.message ?? '')}`.trim()
            if (finish === 'aborted' && controller.signal.aborted) return failAborted()
            const reason = `${finish}: ${detail}`.trim()
            return fail(reason, classifyPlanFailure({
              code: failureCode,
              message: detail,
              aborted: finish === 'aborted',
            }))
          }
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return failAborted()
      const errorCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : undefined
      const detail = String((error as Error)?.message ?? error)
      return fail(`threw: ${detail}`, classifyPlanFailure({ code: errorCode, message: detail }))
    } finally {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    }
    const latencyMs = Date.now() - started
    if (text.trim() === '') {
      const reason = `empty response (finish=${finish})`
      return fail(reason, classifyPlanFailure({ message: reason, empty: true }))
    }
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
