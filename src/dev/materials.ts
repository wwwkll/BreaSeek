/**
 * Runtime port of the coding-mode material packet protocol.
 *
 * Kept aligned with docs/06-研发模式V1/coding-materials-v1.mjs; it only
 * validates an already-authorized, redacted snapshot. It does not read files,
 * run commands or access the network.
 */
const str = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0
const exact = (x: any, names: string[]): boolean => x !== null && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === names.length && names.every(k => Object.hasOwn(x, k))
const ids = (xs: any[]): Set<any> => new Set(xs.map(x => x.id))
const match = (term: string, text: string): boolean => text.toLowerCase().includes(term.toLowerCase())
const scopes = ['ownerKey', 'tid', 'epoch', 'sid', 'planRev', 'sourceRev', 'decisionId']
const kinds = new Set(['knowledge', 'attachment', 'file', 'url', 'directory'])

export interface MaterialPacket {
  objectiveKnown?: boolean
  requirementSource?: string
  canRequest?: boolean
  docs?: any[]
}

/** Both the id and block must belong to the material packet handed to this request. */
export function validMaterialRequest(packet: MaterialPacket | undefined, reply: any): boolean {
  if (!packet?.canRequest || !exact(reply, ['decision', 'requests']) || reply.decision !== 'need_materials'
    || !Array.isArray(reply.requests) || !reply.requests.length || reply.requests.length > 3) return false
  return reply.requests.every((r: any) => {
    const doc = packet.docs?.find((d: any) => d.id === r?.doc)
    if (!doc?.unread?.length) return false
    if (exact(r, ['doc', 'block'])) return doc.unread.some((b: any) => b.id === r.block)
    return Boolean(exact(r, ['doc', 'term']) && str(r.term) && r.term.length <= 64)
  })
}

/** Constraints stack on user instructions and host policy; they grant no permission. */
export function materialsReady(packet: MaterialPacket | undefined): boolean {
  return packet?.objectiveKnown === true && !!packet.docs?.length &&
    (packet.requirementSource === 'inline' ||
     (packet.requirementSource === 'selected' && packet.docs.some((d: any) => d.required && !['knowledge', 'directory'].includes(d.kind)))) &&
    !packet.docs.some((d: any) => d.required && (!d.complete || d.unread.length || !d.passages.length))
}

/** A reply may only leave the investigation/needs_user path once required material is ready. */
export function materialAllows(packet: MaterialPacket | undefined, reply: any): boolean {
  if (!packet) return true
  if (!packet.docs?.length || !reply) return false
  if (materialsReady(packet)) return true
  if (reply.decision === 'needs_user') return true
  return (reply.assignment ?? reply.next ?? reply).kind === 'investigate'
}

export interface MaterialWindowOptions {
  objectiveKnown?: boolean
  requirementSource?: string
  usedDecisions: Set<string>
  inlineChars?: number
  extraChars?: number
}

/** Build the bounded material window for one planning decision. */
export function materialWindow(owner: any, input: any[], options: MaterialWindowOptions) {
  const { objectiveKnown = false, requirementSource, usedDecisions, inlineChars = 6000, extraChars = 6000 } = options
  if (owner.devMode !== true || owner.stopped || owner.expired || owner.revoked) throw Error('inactive')
  if (!['start', 'review'].includes(owner.op) || scopes.some(k => owner[k] == null)) throw Error('missing owner')
  // Host-owned task-level set; retries and new versions do not grant extra reads.
  if (!(usedDecisions instanceof Set)) throw Error('missing decision budget')
  const budgetKey = JSON.stringify([owner.ownerKey, owner.tid, owner.epoch, owner.decisionId])
  const binding = { ...owner }
  if (!Array.isArray(input) || !input.length || ids(input).size !== input.length) throw Error('invalid documents')
  let left = inlineChars
  const docs = input.map((doc: any) => {
    if (!kinds.has(doc.kind) || !/^D[1-9]\d*$/.test(doc.id) || !str(doc.version) || typeof doc.required !== 'boolean'
      || !Array.isArray(doc.blocks) || ids(doc.blocks).size !== doc.blocks.length) throw Error('invalid snapshot')
    const blocks = doc.blocks.map(({ id, label, text }: any) => {
      if (!/^B[1-9]\d*$/.test(id) || !str(label) || !str(text)) throw Error('invalid block')
      return { id, label, text }
    })
    const seen = new Set<string>()
    const size = blocks.reduce((s: number, b: any) => s + b.text.length, 0)
    const inline = doc.kind !== 'directory' && size <= left
    for (const b of blocks) {
      if ((inline || (doc.kind !== 'directory' && doc.initial?.includes(b.id))) && b.text.length <= left) {
        seen.add(b.id)
        left -= b.text.length
      }
    }
    return { id: doc.id, kind: doc.kind, version: doc.version, complete: doc.complete === true, required: doc.required, blocks, seen }
  })
  const source = requirementSource ?? (docs.some(d => d.required && !['knowledge', 'directory'].includes(d.kind)) ? 'selected' : 'unresolved')
  function check(current: any): void {
    if (!current || current.devMode !== true || current.stopped || current.expired || current.revoked || current.op !== binding.op ||
      scopes.some(k => current[k] !== binding[k])) throw Error('stale material access')
  }
  function view(current: any): MaterialPacket {
    check(current)
    return {
      objectiveKnown: objectiveKnown === true,
      requirementSource: source,
      canRequest: !usedDecisions.has(budgetKey) && docs.some(d => d.seen.size < d.blocks.length),
      docs: docs.map(({ id, kind, version, required, complete, blocks, seen }) => ({
        id, kind, version, required, complete,
        unread: blocks.filter(b => !seen.has(b.id)).map(({ id, label }) => ({ id, label })),
        passages: blocks.filter(b => seen.has(b.id)).map(b => ({ ...b })),
      })),
    }
  }
  function read(current: any, reply: any): MaterialPacket {
    const packet = view(current)
    if (!validMaterialRequest(packet, reply)) throw Error('invalid material request')
    usedDecisions.add(budgetKey)
    let room = extraChars
    for (const r of reply.requests) {
      const d = docs.find(x => x.id === r.doc)!
      for (const b of d.blocks) {
        const searchable = d.kind === 'directory' ? b.label : b.label + '\n' + b.text
        if (d.seen.has(b.id) || (r.block ? r.block !== b.id : !match(r.term, searchable))) continue
        if (b.text.length > room) continue
        room -= b.text.length
        d.seen.add(b.id)
      }
    }
    return view(current)
  }
  return { view, read }
}
