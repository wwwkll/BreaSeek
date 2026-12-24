// V1 提示词装配设计样例。纯本地，不加载插件，不连接模型，不读项目代码。
// 调用方先完成授权、证据校验与脱敏。这里演示字段投影和组合，不能代替宿主的访问控制。
import { readFileSync } from 'node:fs'
import { validMaterialRequest, materialAllows, materialsReady } from './coding-materials-v1.mjs'
const md = readFileSync(new URL('./CODING-PROMPTS-V1.md', import.meta.url), 'utf8').replaceAll('\r\n','\n')
const blocks = new Map()
for (const [,key,body] of md.matchAll(/^### (M[12]\.[A-Z]+)[^\n]*\n\n```text\n([\s\S]+?)\n```/gm)) {
  if (blocks.has(key)) throw Error('duplicate ' + key)
  blocks.set(key,body)
}
export const promptIds = [...blocks.keys()]
function join(ids) {
  return ids.map(id => {
    if (!blocks.has(id)) throw Error('missing ' + id)
    return blocks.get(id)
  }).join('\n\n')
}
function pick(data, keys) {
  return Object.fromEntries(keys.filter(k => data?.[k] !== undefined).map(k => [k,data[k]]))
}
function phase(kind, init) {
  if (!['investigate','implement','fix','verify'].includes(kind)) throw Error('bad stage')
  if (init && kind !== 'investigate') throw Error('initialization must be read-only')
  return init ? 'INIT' : kind.toUpperCase()
}
const assignmentKeys = ['kind','goal','workspaceIds','constraints','acceptance','evidenceIds','remaining']
const factKeys = ['id','wid','kind','note','location','status']
const sharedKeys = ['id','topic','body','applicable','evidenceIds']
const ledgerKeys = ['goal','constraints','scope','criteria','unresolved','completed','blocked']
const handoffKeys = ['summary','checked','unverified','recommendation','evidenceIds']
const gapKeys = ['target','reason','impact','location','anchor']
const projections = {
  ledger: ledgerKeys,
  handoff: handoffKeys,
  assignment: assignmentKeys,
  signal: ['kind','observation','proposedAction','evidenceIds'],
  prior: sharedKeys
}
const rows = {facts:factKeys, gaps:gapKeys, shared:sharedKeys, activeTopics:['topic','wid'], newInputs:['seq','text']}
function project(data,keys) {
  const copy = pick(data,keys)
  if (copy.materials) {
    const {objectiveKnown,requirementSource,canRequest,docs}=copy.materials
    copy.materials={objectiveKnown,requirementSource,canRequest,docs:docs.map(d=>({
      ...pick(d,['id','kind','version','complete','required']),
      unread:d.unread.map(b=>pick(b,['id','label'])),
      passages:d.passages.map(b=>pick(b,['id','label','text']))
    }))}
  }
  for (const [k,v] of Object.entries(copy)) {
    if (Object.hasOwn(projections,k)) copy[k] = pick(v,projections[k])
    if (Object.hasOwn(rows,k)) copy[k] = v.map(x => pick(x,rows[k]))
  }
  return copy
}

// 父层提供已对准当前决策的依赖。只标差异，不用哈希判断业务行为。
// impact 为已登记的受影响目标，anchor 是仍获授权的相关符号。
export function fileGap({target,location,anchor,impact,expected,current,available,stable}) {
  const reason = available === false ? 'missing' : !stable || !current ? 'unknown'
    : !expected ? 'unbound' : expected !== current ? 'changed' : null
  return reason ? {target,reason,impact,location,anchor} : null
}

export function makeM1(event, data={}) {
  if (event.stopped || event.devMode!==true) return null
  if (data.materials && !materialsReady(data.materials) &&
      (event.op==='fallback' || !data.materials.objectiveKnown ||
       (['assign','restore'].includes(event.op) && data.assignment?.kind!=='investigate'))) {
    event={...event,op:'materials'}
  }
  const add = []
  let keys
  switch (event.op) {
    case 'materials':
      if (!data.materials) throw Error('missing material state')
      add.push('BLOCK')
      keys = ['gaps']
      break
    case 'assign':
      if (event.changed) add.push('REBASE')
      else if (event.first) add.push('START')
      add.push(phase(data.assignment?.kind,event.init), event.final ? 'DELIVER':'HANDOFF','BLOCK')
      keys = ['assignment','facts','gaps']
      break
    case 'restore':
      add.push('RESTORE',phase(data.assignment?.kind,event.init),event.final ? 'DELIVER':'HANDOFF','BLOCK')
      keys = ['ledger','assignment','facts','gaps','pending']
      break
    case 'hint':
      add.push('HINT')
      keys = ['hint','facts']
      break
    case 'interject':
      add.push('INTERJECT')
      keys = ['newInputs','ledger']
      break
    case 'fallback':
      add.push('FALLBACK','DELIVER','BLOCK')
      keys = ['ledger','facts','pending']
      break
    default: throw Error('bad M1 event')
  }
  if (data.materials && !['hint','interject'].includes(event.op)) {
    add.unshift('DOCUMENT')
    keys.push('materials')
  }
  const ids=add.map(x=>'M1.'+x)
  // section 每个研发回合只在稳定位置注册。notice 是当次追加内容。
  return {ids:['M1.BASE',...ids],section:join(['M1.BASE']),
    notice:join(ids)+'\n'+JSON.stringify(project(data,keys))}
}

const planFields=['request','corrections','referent','ledger','facts','gaps','shared','activeTopics','newInputs']
const fields={
  start:planFields,
  review:[...planFields,'assignment','handoff'],
  advise:['scopeRules','assignment','signal','facts','gaps','shared'],
  capture:['topic','wid','handoff','facts'],
  curate:['topic','wid','prior','shared','facts']
}
const deadline={start:4000,review:3000,advise:2000,capture:12000,curate:12000}
export function makeM2(event, data, host={}) {
  const {op}=event
  if (event.stopped || event.devMode!==true) return null
  if (!Object.hasOwn(fields,op)) throw Error('bad M2 event')
  const planning=op==='start'||op==='review'
  const fixed=planning ? ['M2.BASE','M2.PLAN','M2.REUSE'] : ['M2.BASE','M2.'+op.toUpperCase()]
  const extra=[]
  if (planning) {
    if ((!data.request && !data.materials?.docs?.length) || !data.ledger) throw Error('missing objective')
    extra.push('M2.'+op.toUpperCase())
    if (op==='review') {
      if (!data.handoff) throw Error('missing handoff')
      extra.push('M2.'+phase(data.assignment?.kind,event.init))
      if (event.final) extra.push('M2.FINAL')
    } else {
      if (event.changed) extra.push('M2.REBASE')
      if (event.init) extra.push('M2.INIT')
    }
    if (data.materials) extra.push('M2.DOCUMENT')
  }
  if (event.recovered) extra.push('M2.RESTORE')
  // intent 是设计中的调用意图，不是可直接传给现有 Planner 的 thinkingMode。
  const intent=planning ? 'light' : 'off'
  const timeoutMs=Math.min(deadline[op],host.timeoutMs??Infinity,host.remainingMs??Infinity)
  if (!(timeoutMs>0)) return null
  const payload=project(data,planning ? [...fields[op],'materials'] : fields[op])
  const task=join(extra)
  const content=JSON.stringify(payload)+(task ? '\n'+task:'')
  return {op,intent,timeoutMs,ids:[...fixed,...extra],system:join(fixed),messages:[{role:'user',content}]}
}

// capability 由适配器针对当前 provider / model 核实。未知时不假装已经启用或关闭。
export function routeEffort(intent,capability={}) {
  if (intent==='off') return capability.off ? {reasoningEffort:'off'} : null
  if (intent!=='light') throw Error('unknown intent')
  if (capability.low) return {reasoningEffort:'low'}
  if (capability.defaultIsThinking) return {}
  return null
}

// 宿主保存令牌。规划和提醒只在本阶段有效；归档可晚于下一阶段，但必须对应原始已接受的快照。
export function acceptResult(op, sent, now) {
  if (!Object.hasOwn(fields,op) || !sent || !now || now.devMode!==true || now.cancelled || now.expired ||
    !now.inputsCurrent || now.requestId!==sent.requestId || !sent.requestId) return false
  if (sent.sourceRev!=null && sent.sourceRev!==now.sourceRev) return false
  if (!['ownerKey','tid','epoch'].every(k => sent[k] != null && sent[k]===now[k])) return false
  if (op==='capture'||op==='curate') {
    return !!sent.sid && now.acceptedSid===sent.sid && !!sent.snapshot &&
      now.acceptedSnapshot===sent.snapshot && sent.baseRev!=null && now.baseRev===sent.baseRev
  }
  if (sent.inputSeq==null || now.inputSeq!==sent.inputSeq) return false
  return now.open===true && sent.planRev!=null && now.planRev===sent.planRev &&
    sent.sid!=null && now.sid===sent.sid && now.evidenceRev!=null && now.evidenceRev===sent.evidenceRev
}

// 协议外形及引用检查示例。字符串语义、授权、取证质量与事务提交仍归宿主核对。
export function checkReply(op, result, allow={}) {
  if (op==='start'||op==='review') {
    if (allow.materials && allow.devMode!==true) return false
    if (result?.decision==='need_materials') return validMaterialRequest(allow.materials,result)
    if (!materialAllows(allow.materials,result)) return false
  }
  const text=x=>typeof x==='string' && !!x.trim()
  const list=x=>Array.isArray(x)&&x.every(text)
  const exact=(x,keys)=>x!==null && typeof x==='object' && !Array.isArray(x) &&
    Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k))
  const known=(x,refs)=>list(x)&&x.every(v=>refs?.includes(v))
  const factIds = a=>known(a,allow.evidenceIds)&&a.length>0
  const assignment=x=>exact(x,assignmentKeys)&&text(x.goal)&&
    (allow.kinds??[]).includes(x.kind)&&['investigate','implement','fix','verify'].includes(x.kind)&&
    known(x.workspaceIds,allow.workspaceIds)&&x.workspaceIds.length>0&&
    known(x.evidenceIds,allow.evidenceIds)&&list(x.constraints)&&list(x.remaining)&&
    list(x.acceptance)&&x.acceptance.length>0
  const item=x=>exact(x,['topic','body','applicable','evidenceIds'])&&text(x.topic)&&
    x.topic===allow.topic&&text(x.body)&&text(x.applicable)&&factIds(x.evidenceIds)
  const lone=d=>exact(result,['decision'])&&result.decision===d
  const why=ds=>exact(result,['decision','reason'])&&ds.includes(result.decision)&&text(result.reason)
  const target=x=>x==='same'||x==='changed'
  const targetWhy=ds=>exact(result,['target','decision','reason'])&&target(result.target)&&
    ds.includes(result.decision)&&text(result.reason)
  switch (op) {
    case 'start': return exact(result,['target','assignment'])&&target(result.target)&&assignment(result.assignment)
    case 'review': return targetWhy(['needs_user']) ||
      (targetWhy(['finish']) && allow.delivered===true && Array.isArray(allow.actionable) && allow.actionable.length===0) ||
      (exact(result,['target','decision','next'])&&target(result.target)&&result.decision==='next'&&allow.stageMet===true&&assignment(result.next)) ||
      (exact(result,['target','decision','next'])&&target(result.target)&&result.decision==='revise'&&allow.newAction===true&&assignment(result.next))
    case 'advise': return lone('silent') ||
      (exact(result,['decision','text','evidenceIds'])&&result.decision==='hint'&&text(result.text)&&factIds(result.evidenceIds))
    case 'capture': return exact(result,['items'])&&Array.isArray(result.items)&&result.items.every(item)
    case 'curate': return lone('keep')||why(['conflict'])||
      (exact(result,['decision','item'])&&result.decision==='propose'&&item(result.item))
    default: return false
  }
}
