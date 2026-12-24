// 需求材料协议设计样例。只接受宿主已经授权、脱敏、按节切分的快照。
// 不读取文件、执行命令或访问网络。内部绑定值不交给模型。
const str = x => typeof x === 'string' && x.trim().length > 0
const exact = (x, names) => x && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === names.length && names.every(k => Object.hasOwn(x,k))
const ids = xs => new Set(xs.map(x=>x.id))
const match = (term, text) => text.toLowerCase().includes(term.toLowerCase())
const scopes = ['ownerKey','tid','epoch','sid','planRev','sourceRev','decisionId']
const kinds = new Set(['knowledge','attachment','file','url','directory'])

// 只有当前规划请求拿到的材料号和段号有效。选择范围或字面词，不能提交定位地址。
export function validMaterialRequest(packet, reply) {
  if (!packet?.canRequest || !exact(reply,['decision','requests']) || reply.decision!=='need_materials'
    || !Array.isArray(reply.requests) || !reply.requests.length || reply.requests.length>3) return false
  return reply.requests.every(r=>{
    const doc=packet.docs.find(d=>d.id===r?.doc)
    if (!doc?.unread.length) return false
    if (exact(r,['doc','block'])) return doc.unread.some(b=>b.id===r.block)
    return Boolean(exact(r,['doc','term']) && str(r.term) && r.term.length<=64)
  })
}

// 这些约束叠加在用户指令和宿主权限上，本身不授予写入能力。
export function materialsReady(packet) {
  return packet?.objectiveKnown===true && !!packet.docs?.length &&
    (packet.requirementSource==='inline' ||
     (packet.requirementSource==='selected' && packet.docs.some(d=>d.required && !['knowledge','directory'].includes(d.kind)))) &&
    !packet.docs.some(d=>d.required && (!d.complete || d.unread.length || !d.passages.length))
}

export function materialAllows(packet, reply) {
  if (!packet) return true
  if (!packet.docs?.length || !reply) return false
  if (materialsReady(packet)) return true
  if (reply.decision==='needs_user') return true
  return (reply.assignment??reply.next??reply).kind==='investigate'
}

export function materialWindow(owner, input, {objectiveKnown=false, requirementSource, usedDecisions, inlineChars=6000, extraChars=6000}={}) {
  if (owner.devMode!==true || owner.stopped || owner.expired || owner.revoked) throw Error('inactive')
  if (!['start','review'].includes(owner.op) || scopes.some(k=>owner[k]==null)) throw Error('missing owner')
  // 由宿主持有的任务级集合，不能随快照重建。重试和换版不额外赠送补读次数。
  if (!(usedDecisions instanceof Set)) throw Error('missing decision budget')
  const budgetKey=JSON.stringify([owner.ownerKey,owner.tid,owner.epoch,owner.decisionId])
  const binding={...owner}
  if (!Array.isArray(input) || !input.length || ids(input).size!==input.length) throw Error('invalid documents')
  let left=inlineChars
  const docs=input.map(doc=>{
    if (!kinds.has(doc.kind) || !/^D[1-9]\d*$/.test(doc.id) || !str(doc.version) || typeof doc.required!=='boolean'
      || !Array.isArray(doc.blocks) || ids(doc.blocks).size!==doc.blocks.length) throw Error('invalid snapshot')
    const blocks=doc.blocks.map(({id,label,text})=>{
      if (!/^B[1-9]\d*$/.test(id) || !str(label) || !str(text)) throw Error('invalid block')
      return {id,label,text}
    })
    const seen=new Set()
    const size=blocks.reduce((s,b)=>s+b.text.length,0)
    const inline=doc.kind!=='directory' && size<=left
    for (const b of blocks) {
      if ((inline || (doc.kind!=='directory' && doc.initial?.includes(b.id))) && b.text.length<=left) {
        seen.add(b.id)
        left-=b.text.length
      }
    }
    return {id:doc.id,kind:doc.kind,version:doc.version,complete:doc.complete===true,required:doc.required,blocks,seen}
  })
  const source=requirementSource ?? (docs.some(d=>d.required && !['knowledge','directory'].includes(d.kind))?'selected':'unresolved')
  function check(current) {
    if (!current || current.devMode!==true || current.stopped || current.expired || current.revoked || current.op!==binding.op ||
      scopes.some(k=>current[k]!==binding[k])) throw Error('stale material access')
  }
  function view(current) {
    check(current)
    return {objectiveKnown:objectiveKnown===true,requirementSource:source,
      canRequest:!usedDecisions.has(budgetKey) && docs.some(d=>d.seen.size<d.blocks.length),
      docs:docs.map(({id,kind,version,required,complete,blocks,seen})=>({
        id,kind,version,required,complete,
        unread:blocks.filter(b=>!seen.has(b.id)).map(({id,label})=>({id,label})),
        passages:blocks.filter(b=>seen.has(b.id)).map(b=>({...b}))
      }))}
  }
  function read(current, reply) {
    const packet=view(current)
    if (!validMaterialRequest(packet,reply)) throw Error('invalid material request')
    usedDecisions.add(budgetKey)
    let room=extraChars
    for (const r of reply.requests) {
      const d=docs.find(x=>x.id===r.doc)
      for (const b of d.blocks) {
        const searchable=d.kind==='directory' ? b.label : b.label+'\n'+b.text
        if (d.seen.has(b.id) || (r.block ? r.block!==b.id : !match(r.term,searchable))) continue
        if (b.text.length>room) continue
        room-=b.text.length
        d.seen.add(b.id)
      }
    }
    return view(current)
  }
  return {view,read}
}
