/** Shared value helpers: message construction without a runtime package import. */

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Recursively freeze a value so a message handed to the Session is immutable.
 * @param value - any value.
 * @returns the same value, frozen.
 */
export function deepFreeze(value: any): any {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

/** Brand-free message identifier; a UUID string satisfies MessageId. */
function newId(): string {
  return globalThis.crypto.randomUUID()
}

/**
 * Build one frozen internal user-role message.
 * A source `kind` other than `user` makes Chat present it as injected context
 * instead of a user bubble.
 * @param text - model-facing text.
 * @param source - producer source; `form: 'notice'` renders a one-line summary.
 * @returns a message accepted by `agent.inject`, `agent.steer`, and `session.append`.
 */
export function internalMessage(text: string, source: Record<string, any>): any {
  return deepFreeze({
    id: newId(),
    role: 'user',
    content: [{ type: 'text', text }],
    source,
  })
}

/**
 * Build the continuation message that keeps a turn open across parts.
 *
 * `agent.steer()` is the only way to hold a turn past its stop boundary, and
 * the steered message becomes durable conversation content. It must therefore
 * carry text: the provider adapter encodes a text-only user turn as a plain
 * user message, while a content-free one encodes as a system update, which the
 * DeepSeek Messages API rejects with `UNSUPPORTED_CONTENT` as soon as it has to
 * follow assistant content.
 *
 * It is also the one injection path that is guaranteed to be part of the next
 * provider request: a dynamic system section may be assembled once and reused,
 * but this message is appended to the session immediately before the next
 * step. So the approved chapter's brief travels here, verbatim, and the first
 * line stays the neutral continuation sentence the transcript has always shown.
 * @param index - zero-based part index.
 * @param total - parts in the current plan, 0 when the plan is not fixed.
 * @param brief - model-facing chapter contract; omitted for a bare continuation.
 * @param summary - one-line UI summary for the context notice.
 * @returns a message accepted by `agent.steer`.
 */
export function internalControl(index: number, total: number, brief?: string, summary?: string): any {
  const ordinal = `Part ${index + 1}${total > 1 ? ` of ${total}` : ''} — `
  const heading = `${ordinal}continue the same answer from exactly where it stopped.`
  const text = brief === undefined || brief.trim() === '' ? heading : `${heading}\n\n${brief.trim()}`
  return deepFreeze({
    id: newId(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'continuation',
      form: 'notice',
      part: index + 1,
      total,
      ...summary === undefined || summary === '' ? {} : { summary },
    },
  })
}

/**
 * Build the hard opening requirement injected as the first step's last message.
 *
 * A rule in the system prompt sits next to a large preset prompt and competes
 * with it; a rule delivered as the step's own instruction does not. Without
 * this, M1 answers the whole question in the opening part and the plan that
 * arrives afterwards structures an answer that has already been written.
 * @param followUp - when true, the message follows a just-delivered long
 *   answer. The fresh-opening bounds (two sentences, no deliverables) exist to
 *   stop M1 from answering a whole new question before the plan exists; they
 *   are actively wrong for a short follow-up that asks for concrete work (for
 *   example "redraw this with the chart tool"): M1 would be forced into a
 *   two-sentence apology, and the planner reading that apology sees the
 *   question "addressed" and closes the turn without the artifact. The
 *   follow-up variant routes by what the message actually asks for and demands
 *   the artifact instead of an admission.
 * @returns a message accepted by `agent/pre-step`'s `decision.messages`.
 */
export function openingControl(followUp = false): any {
  const text = followUp
    ? [
      '【追问承接 · COG-1】这条消息紧跟上一轮已交付的长回答，按它实际要求什么来处理：',
      '1) 要求具体交付或修正（例如用指定工具重画图表、修改或补充某处内容）：这一步直接调用所需工具完成交付，不要只承认问题、解释原因或描述“正确的做法”而不动手；',
      '2) 要求在原回答基础上继续展开或深入：写紧接其后的下一部分，写完立即停止，后续由规划器产出；',
      '3) 全新的独立问题：只写有限开篇——最多两句话、不超过 120 个汉字，一句话承接问题，一句话给出处理框架，写完立即停止。',
      '不要重复上一轮已交付的内容；已流式输出的文字无法撤回。不得出现编排内部术语。',
    ].join('\n')
    : [
      '【开篇硬约束 · COG-1】这是同一篇回答的有限开篇，不要提前给出整篇完整判断。',
      '有相关附件时先实际读取必要内容，简短表达来源、关键发现及与问题的关系；重要丰富资料可简述，不适用下方两句话或 120 字的限制，但保持开篇范围，不做固定摘要仪式。未读取或失败不得编造。无相关附件时：只允许写开头，最多两句话、不超过 120 个汉字；遵守以下规则：',
      '1) 一句话承接用户原问题，保留其探索范围，不替用户缩窄成可行性论证；',
      '2) 一句话给出让它变得可处理的框架或关键区分。',
      '禁止：结论、建议、数字、预测、清单、小标题，以及宣布后续计划。',
      '写完立即停止。后面的章节由规划器产出，会接着你的最后一句继续，所以这一段看起来没写完是正确状态。',
    ].join('\n')
  return deepFreeze({
    id: newId(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'continuation', part: 0, total: 0 },
  })
}

/**
 * Extract plain text from message content blocks.
 * @param content - content blocks, possibly with images or tool calls.
 * @returns concatenated text.
 */
export function textOf(content: any): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text')
    .map(block => String(block.text ?? ''))
    .join('')
}

/**
 * Rough token estimate used for checkpoints and context budgets.
 * @param text - any text.
 * @returns estimated tokens.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0
  let cjk = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x2e80 && code <= 0x9fff) cjk += 1
  }
  return Math.ceil(cjk * 1.0 + (text.length - cjk) / 3.6)
}

/**
 * Keep the last `max` characters of text, marking truncation.
 * @param text - any text.
 * @param max - character budget.
 * @returns the tail.
 */
export function tail(text: string, max: number): string {
  if (text.length <= max) return text
  return `…[earlier content omitted]\n${text.slice(text.length - max)}`
}

/**
 * Clamp a string into a one-line summary.
 * @param text - any text.
 * @param max - character budget.
 * @returns a trimmed single line.
 */
export function oneLine(text: string, max = 120): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`
}

/**
 * Delay a promise with rejection on an abort signal.
 * @param ms - milliseconds.
 * @param signal - optional cancellation.
 * @returns a promise that resolves after the delay.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Resolve with the promise's value, or with `fallback` when the timeout or
 * abort fires first. The race never rejects.
 * @param promise - the work to bound.
 * @param ms - timeout in milliseconds.
 * @param signal - optional cancellation.
 * @returns the value or `undefined`.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<{ settled: true; value: T } | { settled: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const guard = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), ms)
    onAbort = () => resolve({ settled: false })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([promise.then(value => ({ settled: true as const, value })), guard])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
  }
}
