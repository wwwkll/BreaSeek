/**
 * Coding mode V1 prompt assembly and reply validation for M1/M2.
 *
 * Runtime port of docs/06-研发模式V1/coding-prompts-v1.mjs (design sample).
 * Prompt text lives in prompt-text.ts because docs are not packaged. The
 * functions are pure: callers finish authorization, evidence checks and
 * redaction before projecting data in.
 */
import { PROMPT_BLOCKS } from './prompt-text.ts'
import { materialAllows, materialsReady, validMaterialRequest } from './materials.ts'

export const promptIds = Object.keys(PROMPT_BLOCKS)

function join(ids: string[]): string {
  return ids.map(id => {
    const block = PROMPT_BLOCKS[id]
    if (block === undefined) throw Error('missing ' + id)
    return block
  }).join('\n\n')
}
function pick(data: any, keys: string[]): any {
  return Object.fromEntries(keys.filter(k => data?.[k] !== undefined).map(k => [k, data[k]]))
}
function phase(kind: any, init: boolean): string {
  if (!['investigate', 'implement', 'fix', 'verify'].includes(kind)) throw Error('bad stage')
  if (init && kind !== 'investigate') throw Error('initialization must be read-only')
  return init ? 'INIT' : String(kind).toUpperCase()
}
const assignmentKeys = ['kind', 'goal', 'workspaceIds', 'constraints', 'acceptance', 'evidenceIds', 'remaining']
const factKeys = ['id', 'wid', 'kind', 'note', 'location', 'status']
const sharedKeys = ['id', 'topic', 'body', 'applicable', 'evidenceIds']
const ledgerKeys = ['goal', 'constraints', 'scope', 'criteria', 'unresolved', 'completed', 'blocked']
const handoffKeys = ['summary', 'checked', 'unverified', 'recommendation', 'evidenceIds']
const gapKeys = ['target', 'reason', 'impact', 'location', 'anchor']
const projections: Record<string, string[]> = {
  ledger: ledgerKeys,
  handoff: handoffKeys,
  assignment: assignmentKeys,
  signal: ['kind', 'observation', 'proposedAction', 'evidenceIds'],
  prior: sharedKeys,
}
const rows: Record<string, string[]> = {
  facts: factKeys,
  gaps: gapKeys,
  shared: sharedKeys,
  activeTopics: ['topic', 'wid'],
  newInputs: ['seq', 'text'],
}
function project(data: any, keys: string[]): any {
  const copy = pick(data, keys)
  if (copy.materials) {
    const { objectiveKnown, requirementSource, canRequest, docs } = copy.materials
    copy.materials = {
      objectiveKnown, requirementSource, canRequest,
      docs: docs.map((d: any) => ({
        ...pick(d, ['id', 'kind', 'version', 'complete', 'required']),
        unread: d.unread.map((b: any) => pick(b, ['id', 'label'])),
        passages: d.passages.map((b: any) => pick(b, ['id', 'label', 'text'])),
      })),
    }
  }
  for (const [k, v] of Object.entries(copy)) {
    if (Object.hasOwn(projections, k)) copy[k] = pick(v, projections[k])
    if (Object.hasOwn(rows, k)) copy[k] = v.map((x: any) => pick(x, rows[k]))
  }
  return copy
}

/**
 * Compare an observed file's current digest with the expected digest. Only
 * differences are reported; a hash value alone never claims a business change.
 */
export function fileGap({ target, location, anchor, impact, expected, current, available, stable }: any): any {
  const reason = available === false ? 'missing' : !stable || !current ? 'unknown'
    : !expected ? 'unbound' : expected !== current ? 'changed' : null
  return reason ? { target, reason, impact, location, anchor } : null
}

export interface M1Packet {
  ids: string[]
  section: string
  notice: string
}

/** Build the M1 coding-mode notice for one event; the static BASE section stays separate. */
export function makeM1(event: any, data: any = {}): M1Packet | null {
  if (event.stopped || event.devMode !== true) return null
  if (data.materials && !materialsReady(data.materials) &&
      (event.op === 'fallback' || !data.materials.objectiveKnown ||
       (['assign', 'restore'].includes(event.op) && data.assignment?.kind !== 'investigate'))) {
    event = { ...event, op: 'materials' }
  }
  const add: string[] = []
  let keys: string[]
  switch (event.op) {
    case 'materials':
      if (!data.materials) throw Error('missing material state')
      add.push('BLOCK')
      keys = ['gaps']
      break
    case 'assign':
      if (event.changed) add.push('REBASE')
      else if (event.first) add.push('START')
      add.push(phase(data.assignment?.kind, event.init), event.final ? 'DELIVER' : 'HANDOFF', 'BLOCK')
      keys = ['assignment', 'facts', 'gaps']
      break
    case 'restore':
      add.push('RESTORE', phase(data.assignment?.kind, event.init), event.final ? 'DELIVER' : 'HANDOFF', 'BLOCK')
      keys = ['ledger', 'assignment', 'facts', 'gaps', 'pending']
      break
    case 'hint':
      add.push('HINT')
      keys = ['hint', 'facts']
      break
    case 'interject':
      add.push('INTERJECT')
      keys = ['newInputs', 'ledger']
      break
    case 'fallback':
      add.push('FALLBACK', 'DELIVER', 'BLOCK')
      keys = ['ledger', 'facts', 'pending']
      break
    default:
      throw Error('bad M1 event')
  }
  if (data.materials && !['hint', 'interject'].includes(event.op)) {
    add.unshift('DOCUMENT')
    keys.push('materials')
  }
  const ids = add.map(x => 'M1.' + x)
  return {
    ids: ['M1.BASE', ...ids],
    section: join(['M1.BASE']),
    notice: join(ids) + '\n' + JSON.stringify(project(data, keys)),
  }
}

const planFields = ['request', 'corrections', 'referent', 'ledger', 'facts', 'gaps', 'shared', 'activeTopics', 'newInputs']
export const M2_FIELDS: Record<string, string[]> = {
  start: planFields,
  review: [...planFields, 'assignment', 'handoff'],
  advise: ['scopeRules', 'assignment', 'signal', 'facts', 'gaps', 'shared'],
  capture: ['topic', 'wid', 'handoff', 'facts'],
  curate: ['topic', 'wid', 'prior', 'shared', 'facts'],
}
export const M2_DEADLINE_MS: Record<string, number> = { start: 4000, review: 3000, advise: 2000, capture: 12000, curate: 12000 }

export interface M2Packet {
  op: string
  intent: 'light' | 'off'
  timeoutMs: number
  ids: string[]
  system: string
  messages: { role: 'user'; content: string }[]
}

/** Build one M2 request. Prompt text is stable prefix; operation detail goes at the tail. */
export function makeM2(event: any, data: any, host: { timeoutMs?: number; remainingMs?: number } = {}): M2Packet | null {
  const op = event.op
  if (event.stopped || event.devMode !== true) return null
  if (!Object.hasOwn(M2_FIELDS, op)) throw Error('bad M2 event')
  const planning = op === 'start' || op === 'review'
  const fixed = planning ? ['M2.BASE', 'M2.PLAN', 'M2.REUSE'] : ['M2.BASE', 'M2.' + String(op).toUpperCase()]
  const extra: string[] = []
  if (planning) {
    if ((!data.request && !data.materials?.docs?.length) || !data.ledger) throw Error('missing objective')
    extra.push('M2.' + String(op).toUpperCase())
    if (op === 'review') {
      if (!data.handoff) throw Error('missing handoff')
      extra.push('M2.' + phase(data.assignment?.kind, event.init))
      if (event.final) extra.push('M2.FINAL')
    } else {
      if (event.changed) extra.push('M2.REBASE')
      if (event.init) extra.push('M2.INIT')
    }
    if (data.materials) extra.push('M2.DOCUMENT')
  }
  if (event.recovered) extra.push('M2.RESTORE')
  const intent: 'light' | 'off' = planning ? 'light' : 'off'
  const timeoutMs = Math.min(M2_DEADLINE_MS[op], host.timeoutMs ?? Infinity, host.remainingMs ?? Infinity)
  if (!(timeoutMs > 0)) return null
  const payload = project(data, planning ? [...M2_FIELDS[op], 'materials'] : M2_FIELDS[op])
  const task = join(extra)
  const content = JSON.stringify(payload) + (task ? '\n' + task : '')
  return { op, intent, timeoutMs, ids: [...fixed, ...extra], system: join(fixed), messages: [{ role: 'user', content }] }
}

/**
 * Pick the request-level thinking option from adapter capability. Unknown
 * capability is null: the caller must record the gap, never claim thinking is on.
 */
export function routeEffort(intent: string, capability: { off?: boolean; low?: boolean; defaultIsThinking?: boolean } = {}): { reasoningEffort?: string } | null {
  if (intent === 'off') return capability.off ? { reasoningEffort: 'off' } : null
  if (intent !== 'light') throw Error('unknown intent')
  if (capability.low) return { reasoningEffort: 'low' }
  if (capability.defaultIsThinking) return {}
  return null
}

/**
 * Host-saved binding check. Planning/advice require the same input generation;
 * capture/curate are bound to the accepted snapshot and may outlive new inputs.
 */
export function acceptResult(op: string, sent: any, now: any): boolean {
  if (!Object.hasOwn(M2_FIELDS, op) || !sent || !now || now.devMode !== true || now.cancelled || now.expired ||
    !now.inputsCurrent || now.requestId !== sent.requestId || !sent.requestId) return false
  if (sent.sourceRev != null && sent.sourceRev !== now.sourceRev) return false
  if (!['ownerKey', 'tid', 'epoch'].every(k => sent[k] != null && sent[k] === now[k])) return false
  if (op === 'capture' || op === 'curate') {
    return !!sent.sid && now.acceptedSid === sent.sid && !!sent.snapshot &&
      now.acceptedSnapshot === sent.snapshot && sent.baseRev != null && now.baseRev === sent.baseRev
  }
  if (sent.inputSeq == null || now.inputSeq !== sent.inputSeq) return false
  return now.open === true && sent.planRev != null && now.planRev === sent.planRev &&
    sent.sid != null && now.sid === sent.sid && now.evidenceRev != null && now.evidenceRev === sent.evidenceRev
}

/**
 * Validate the outer shape and declared references of an M2 reply. Semantic
 * quality, permissions, evidence sufficiency and transaction commit stay host-side.
 */
export function checkReply(op: string, result: any, allow: any = {}): boolean {
  if (op === 'start' || op === 'review') {
    if (allow.materials && allow.devMode !== true) return false
    if (result?.decision === 'need_materials') return validMaterialRequest(allow.materials, result)
    if (!materialAllows(allow.materials, result)) return false
  }
  const text = (x: any): boolean => typeof x === 'string' && !!x.trim()
  const list = (x: any): boolean => Array.isArray(x) && x.every(text)
  const exact = (x: any, keys: string[]): boolean => x !== null && typeof x === 'object' && !Array.isArray(x) &&
    Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k))
  const known = (x: any, refs: any): boolean => list(x) && x.every((v: any) => refs?.includes(v))
  const factIds = (a: any): boolean => known(a, allow.evidenceIds) && a.length > 0
  const assignment = (x: any): boolean => exact(x, assignmentKeys) && text(x.goal) &&
    (allow.kinds ?? []).includes(x.kind) && ['investigate', 'implement', 'fix', 'verify'].includes(x.kind) &&
    known(x.workspaceIds, allow.workspaceIds) && x.workspaceIds.length > 0 &&
    known(x.evidenceIds, allow.evidenceIds) && list(x.constraints) && list(x.remaining) &&
    list(x.acceptance) && x.acceptance.length > 0
  const item = (x: any): boolean => exact(x, ['topic', 'body', 'applicable', 'evidenceIds']) && text(x.topic) &&
    x.topic === allow.topic && text(x.body) && text(x.applicable) && factIds(x.evidenceIds)
  const lone = (d: string): boolean => exact(result, ['decision']) && result.decision === d
  const why = (ds: string[]): boolean => exact(result, ['decision', 'reason']) && ds.includes(result.decision) && text(result.reason)
  const target = (x: any): boolean => x === 'same' || x === 'changed'
  const targetWhy = (ds: string[]): boolean => exact(result, ['target', 'decision', 'reason']) && target(result.target) &&
    ds.includes(result.decision) && text(result.reason)
  switch (op) {
    case 'start':
      return exact(result, ['target', 'assignment']) && target(result.target) && assignment(result.assignment)
    case 'review':
      return targetWhy(['needs_user']) ||
        // Review is the completion judge. Start's `remaining` is a plan hint, not a
        // veto: if review returns finish after M1 delivered, accept it. Rejecting
        // finish solely because the start plan listed follow-ups made every such
        // turn fall back without recording the review.
        (targetWhy(['finish']) && allow.delivered === true) ||
        (exact(result, ['target', 'decision', 'next']) && target(result.target) && result.decision === 'next' && allow.stageMet === true && assignment(result.next)) ||
        (exact(result, ['target', 'decision', 'next']) && target(result.target) && result.decision === 'revise' && allow.newAction === true && assignment(result.next))
    case 'advise':
      return lone('silent') ||
        (exact(result, ['decision', 'text', 'evidenceIds']) && result.decision === 'hint' && text(result.text) && factIds(result.evidenceIds))
    case 'capture':
      return exact(result, ['items']) && Array.isArray(result.items) && result.items.every(item)
    case 'curate':
      return lone('keep') || why(['conflict']) ||
        (exact(result, ['decision', 'item']) && result.decision === 'propose' && item(result.item))
    default:
      return false
  }
}
