/**
 * Coding mode V1 supervision helpers (G6).
 *
 * Advice is strictly evidence-gated:
 * - The program only asks M2.ADVISE when it observed a concrete signal that can
 *   change M1's next step (a write outside the workspace, or a file that changed
 *   after M1 read it). Repeated reads alone are never a signal.
 * - A hint must cite current evidence, is sent at most once per signal and twice
 *   per stage, and is dropped if a newer real user input or a stage change makes
 *   it stale while M2 is answering. No hint means no message: M1 stays silent.
 */
import { checkReply } from './prompts.ts'

export interface AdviceSignal {
  /** Stable de-duplication key (never reuse a key for a different occurrence). */
  key: string
  kind: 'scope-outside' | 'write-conflict'
  detail: string
  evidenceIds: string[]
}

export interface AdviceHint {
  text: string
  evidenceIds: string[]
}

/** Signal when a change targets a path that does not resolve inside the workspace. */
export function scopeOutsideSignal(input: { name: string; rawPath: unknown; rel: string | undefined; eid: string | undefined }): AdviceSignal | undefined {
  if (input.rel !== undefined || input.eid === undefined) return undefined
  if (typeof input.rawPath !== 'string' || input.rawPath.trim() === '') return undefined
  return {
    key: `scope-outside:${input.eid}`,
    kind: 'scope-outside',
    detail: `${input.name} targeted a path outside the bound workspace: ${input.rawPath.slice(0, 160)}`,
    evidenceIds: [input.eid],
  }
}

/** Signal when the file M1 read is no longer at the version seen before a write. */
export function writeConflictSignal(input: {
  rel: string
  prior: { eid: string; digest: string }
  currentDigest: string | undefined
}): AdviceSignal | undefined {
  if (input.currentDigest === undefined || input.currentDigest === input.prior.digest) return undefined
  return {
    key: `write-conflict:${input.rel}:${input.prior.digest}:${input.currentDigest}`,
    kind: 'write-conflict',
    detail: `${input.rel} changed after it was read (observed ${input.prior.digest.slice(0, 8)}, now ${input.currentDigest.slice(0, 8)}); verify the diff before overwriting`,
    evidenceIds: [input.prior.eid],
  }
}

/**
 * Validate one M2.ADVISE reply. Returns null for malformed replies or a hint
 * whose evidence is not in the current allow-list; `silent` is a valid no-op.
 */
export function acceptAdvice(reply: any, allowedEvidenceIds: string[]): { decision: 'silent' } | AdviceHint | null {
  if (reply === null || typeof reply !== 'object') return null
  if (reply.decision === 'silent') return { decision: 'silent' }
  if (!checkReply('advise', reply, { evidenceIds: allowedEvidenceIds, devMode: true })) return null
  if (reply.decision !== 'hint') return null
  const text = String(reply.text ?? '').trim()
  if (text === '') return null
  const evidenceIds = [...new Set((reply.evidenceIds as unknown[]).map(value => String(value)))]
  if (evidenceIds.length === 0 || evidenceIds.some(id => !allowedEvidenceIds.includes(id))) return null
  return { text, evidenceIds }
}

/** Assemble M2.ADVISE data; scopeRules is program-owned, never model-invented. */
export function adviceData(input: {
  workspaceRoot: string
  assignment: any
  signal: AdviceSignal
  facts: any[]
  gaps?: any[]
  shared?: any[]
}): any {
  return {
    scopeRules: {
      workspaceRoot: input.workspaceRoot,
      writeInsideWorkspaceOnly: true,
      userScopeNote: 'Only the current assignment and user requirements authorize edits; do not widen scope.',
    },
    assignment: input.assignment,
    signal: { kind: input.signal.kind, detail: input.signal.detail },
    facts: input.facts,
    gaps: input.gaps ?? [],
    shared: input.shared ?? [],
  }
}

/** One process-local gate per stage; prevents repeated advice for the same signal. */
export class AdviceGate {
  private readonly seen = new Set<string>()
  private count = 0
  private readonly maxPerStage: number

  constructor(maxPerStage = 2) { this.maxPerStage = maxPerStage }

  /** Reserve a signal; false when this signal was already advised about. */
  take(signal: AdviceSignal): boolean {
    if (this.count >= this.maxPerStage || this.seen.has(signal.key)) return false
    this.seen.add(signal.key)
    return true
  }

  /** Count only hints that were actually delivered (M2 may stay silent). */
  delivered(): void { this.count += 1 }

  get deliveredCount(): number { return this.count }
}
