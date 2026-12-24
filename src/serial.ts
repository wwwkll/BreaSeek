/**
 * Serial dual-model (experiment Group C): M2 plans first, M1 then writes one
 * continuous answer that follows the outline, and M2 is not consulted again
 * until the next turn.
 *
 * This is the control condition for the asynchronous architecture: the same
 * models and prompts, but every planning request sits strictly in front of
 * generation instead of beside it, so the cost of serializing is measurable.
 */
import type { CogConfig } from './config.ts'
import { Planner } from './planner.ts'
import { StreamObserver } from './observer.ts'
import { deepFreeze, internalControl, tail, textOf } from './util.ts'
import type { Tracer } from './trace.ts'
import { M1_STATIC_SECTION, articleNumberingBrief } from './prompts.ts'
import { researchActive } from './switch.ts'

type Log = (message: string, ...args: unknown[]) => void

const SERIAL_SYSTEM = `You are M2, the planner of a SERIAL plan-then-execute system.
An executor model writes the user's whole answer after you finish, with no further contact with you.
Reply with a concise outline of the reasoning and what each step must establish. Leave article headings and numbering to the executor.
No JSON, no commentary.`

/** Serial orchestrator: plans once per turn, before M1 starts. */
export class SerialOrchestrator {
  private readonly ctx: any
  private readonly config: CogConfig
  private readonly log: Log
  private readonly tracer: Tracer
  private readonly planner: Planner
  private readonly outlines = new WeakMap<object, { turn: number; startedAt: number; observer: StreamObserver; numbering?: string }>()

  constructor(ctx: any, config: CogConfig, log: Log, tracer: Tracer) {
    this.ctx = ctx
    this.config = config
    this.log = log
    this.tracer = tracer
    this.planner = new Planner(ctx, config, log)
  }

  /**
   * Plan synchronously at the turn's first step, before M1's request starts.
   * @returns a disposer.
   */
  attach(): () => void {
    const off = this.ctx.on('agent/pre-step', async (payload: any, next: () => Promise<any>) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      if (!researchActive(String(payload.agent.id ?? ''), this.config)) return decision
      const current = this.outlines.get(payload.agent)
      if (current !== undefined && current.turn === payload.turn) {
        if (current.numbering === undefined || !Array.isArray(decision.messages)) return decision
        const numbering = articleNumberingBrief(current.observer.deliveredArticle)
        if (numbering === current.numbering) return decision
        current.numbering = numbering
        return { ...decision, messages: [...decision.messages, internalControl(0, 1, numbering, '更新当前文章编号')] }
      }
      const goal = humanText(decision.messages)
      if (goal === '') return decision
      const startedAt = Date.now()
      const sid = String(payload.agent.id ?? '')
      this.tracer.record(sid, 'serial/turn-start', { turn: payload.turn })
      const outline = await this.plan(goal, payload.agent)
      this.tracer.record(sid, 'serial/planner', { latencyMs: Date.now() - startedAt, chars: outline.length })
      const state = { turn: payload.turn, startedAt, observer: new StreamObserver(), numbering: undefined as string | undefined }
      this.outlines.set(payload.agent, state)
      if (outline === '' || !Array.isArray(decision.messages)) return decision
      state.numbering = articleNumberingBrief('')
      const brief = '[COG-1 · approved task · serial]\nA planner prepared this outline. Write the whole answer in one continuous delivery. Use the reasoning outline to cover the substance. Choose your own article headings.\n' + outline + '\n\n' + state.numbering
      return { ...decision, messages: [...decision.messages, internalControl(0, 1, brief, 'COG-1 serial outline')] }
    })
    const observe = this.ctx.on('agent/assistant-stream', (payload: any) => {
      const state = this.outlines.get(payload.agent)
      const frame = payload.frame
      if (state !== undefined && frame !== undefined && frame.turn === state.turn && state.numbering !== undefined) {
        state.observer.feed(frame, Date.now())
      }
    })
    return () => { off(); observe() }
  }

  /** Serial mode also keeps all changing outline text below the cached prefix. */
  sectionText(agent: any): string {
    return this.config.enabled && researchActive(String(agent?.id ?? ''), this.config)
      ? M1_STATIC_SECTION
      : ''
  }

  /**
   * Forget the outline when the answer is delivered.
   * @param payload - the turn-stopping payload.
   */
  onTurnStopping(payload: any): void {
    const state = this.outlines.get(payload.agent)
    if (state === undefined || state.turn !== payload.turn) return
    this.tracer.record(String(payload.agent.id ?? ''), 'serial/turn-end', {
      turn: payload.turn,
      totalMs: Date.now() - state.startedAt,
    })
    this.outlines.delete(payload.agent)
  }

  private async plan(goal: string, agent: any): Promise<string> {
    const selected = agent.model?.current?.()
    const provider = this.config.m2Provider !== '' ? this.config.m2Provider : selected?.provider
    const model = this.config.m2Model !== '' ? this.config.m2Model : selected?.model
    if (typeof provider !== 'string' || typeof model !== 'string' || provider === '' || model === '') return ''
    const reply = await this.planner.plan({
      messages: [deepFreeze({
        id: globalThis.crypto.randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: `User request:\n${tail(goal, 4000)}\n\nWrite the outline.` }],
      })],
      system: SERIAL_SYSTEM,
      provider,
      model,
      signal: undefined,
      sessionId: String(agent.id ?? ''),
    })
    if (!reply.ok) {
      this.log('serial planning failed: %s', reply.reason)
      this.tracer.record(String(agent.id ?? ''), 'serial/planner-failed', { reason: reply.reason })
      return ''
    }
    this.tracer.record(String(agent.id ?? ''), 'serial/planner-ok', {
      latencyMs: reply.reply.latencyMs,
      inputTokens: reply.reply.usage.inputTokens,
      outputTokens: reply.reply.usage.outputTokens,
      cacheReadTokens: reply.reply.usage.cacheReadTokens,
    })
    return reply.reply.text.trim()
  }
}

/** Human text of claimed messages. */
function humanText(messages: any[]): string {
  if (!Array.isArray(messages)) return ''
  return messages
    .filter(message => message?.source?.kind === 'user')
    .map(message => textOf(message.content).trim())
    .filter(Boolean)
    .join('\n\n')
}
