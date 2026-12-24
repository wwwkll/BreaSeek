// 运行 node docs/06-研发模式V1/coding-prompts-v1.check.mjs，使用合成上下文，不启动 DSH。
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {materialWindow,materialsReady} from './coding-materials-v1.mjs'
import {promptIds,makeM1,makeM2,checkReply,routeEffort,fileGap,acceptResult} from './coding-prompts-v1.mjs'
const seen=new Set()
let n=0
function check(name,fn){fn(); console.log('OK',++n,name)}
function use(packet){packet.ids.forEach(id=>seen.add(id));return packet}
const examples=[...readFileSync(new URL('./CODING-PROMPTS-V1.md',import.meta.url),'utf8')
  .matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(m=>JSON.parse(m[1]))
const [firstExample,rebaseExample,captured]=examples
const investigate=firstExample.assignment
const fix=rebaseExample.assignment
const topic='mobile/channel/form'
const allow={workspaceIds:['w1'],topic,kinds:['investigate'],evidenceIds:['e1']}
const data={request:'仅定位表单覆盖。私有需求', raw:'RAW_SECRET', corrections:['只读'], referent:'前一项需求',
  newInputs:[{seq:2,text:'先别改，只定位',raw:'RAW_SECRET'}],
  ledger:{goal:'检查渠道',scope:['w1'],criteria:['定位'],unresolved:['覆盖位置'],blocked:[],completed:[],secret:'NOPE'},
  assignment:investigate,handoff:{summary:'确认重新赋值',checked:['静态'],unverified:['UI'],raw:'RAW_SECRET'},
  topic,wid:'w1',scopeRules:['只读'],signal:{kind:'scope',observation:'计划改代码',evidenceIds:['e1']},
  facts:[{id:'e1',wid:'w1',note:'入口',raw:'RAW_SECRET'}],gaps:[],shared:[],activeTopics:[]}
const own={ownerKey:'sessionA',epoch:1,tid:'t',sid:'s',requestId:'Q',planRev:2,inputSeq:1,evidenceRev:3,snapshot:'A',baseRev:1}
const start=(assignment,target='same')=>({target,assignment})
const review=(result,target='same')=>({target,...result})
const now={...own,devMode:true,inputsCurrent:true,open:true,acceptedSid:'s',acceptedSnapshot:'A'}
const a1=(event,d=data)=>use(makeM1({devMode:true,...event},d))
const a2=(event,d=data)=>use(makeM2({devMode:true,...event},d))
function has(p,id){assert(p.ids.includes(id),id)}
check('定向调查只注入当前派工，首次允许直接实施',()=>{
  const p=a1({op:'assign',first:true})
  has(p,'M1.START');has(p,'M1.INVESTIGATE');has(p,'M1.HANDOFF')
  assert(!p.notice.includes('RAW_SECRET'))
  for(const kind of ['implement','fix','verify']){
    const z=a1({op:'assign',first:true,final:true},{...data,assignment:{...fix,kind}})
    has(z,'M1.'+kind.toUpperCase());has(z,'M1.DELIVER')
    assert(!z.ids.includes('M1.HANDOFF'))
  }
})
check('主动初始化始终只读',()=>{
  has(a1({op:'assign',init:true}),'M1.INIT')
  has(a2({op:'start',init:true}),'M2.INIT')
  has(a2({op:'review',init:true}),'M2.INIT')
  assert.throws(()=>makeM1({op:'assign',init:true,devMode:true},{assignment:fix}),/read-only/)
})
check('复核使用刚结束阶段的专属规则，规划前缀不随操作改变',()=>{
  const first=a2({op:'start'})
  for(const kind of ['investigate','implement','fix','verify']){
    const p=a2({op:'review',final:true},{...data,assignment:{...investigate,kind}})
    assert.equal(first.system,p.system)
    has(p,'M2.REVIEW');has(p,'M2.'+kind.toUpperCase());has(p,'M2.FINAL')
    assert.equal(p.intent,'light')
    assert.equal(p.timeoutMs,3000)
  }
  assert.equal(first.intent,'light')
  assert.equal(first.timeoutMs,4000)
})
check('用户改目标、恢复和降级互相区分',()=>{
  has(a1({op:'assign',changed:true}),'M1.REBASE');has(a2({op:'start',changed:true}),'M2.REBASE')
  has(a1({op:'restore'}),'M1.RESTORE');has(a2({op:'review',recovered:true}),'M2.RESTORE')
  has(a1({op:'interject'}),'M1.INTERJECT')
  has(a1({op:'fallback'}),'M1.FALLBACK');has(a1({op:'hint'},{hint:'核对当前授权'}),'M1.HINT')
})
check('用户插话只让同一次规划判定 target，旧输入代次失效',()=>{
  const p=a1({op:'interject'})
  assert(p.notice.includes('先别改，只定位') && !p.notice.includes('RAW_SECRET'))
  assert(!p.ids.includes('M1.START') && !p.ids.includes('M1.REBASE'))
  const q=a2({op:'review'})
  assert(q.messages[0].content.includes('newInputs') && q.messages[0].content.includes('先别改，只定位'))
  assert(checkReply('review',review({decision:'finish',reason:'定位已交付'},'changed'),{delivered:true,actionable:[]}))
  assert(!checkReply('review',review({decision:'finish',reason:'定位已交付'},'other'),{delivered:true,actionable:[]}))
  assert(!checkReply('review',{decision:'finish',reason:'定位已交付'},{delivered:true,actionable:[]})) // 缺 target
  assert(!acceptResult('review',own,{...now,inputSeq:2}))
  assert(acceptResult('review',own,{...now,inputSeq:1}))
  assert(!acceptResult('advise',own,{...now,inputSeq:2}))
  assert(acceptResult('capture',own,{...now,sid:'s2',planRev:3,open:false,inputSeq:9}))
})
check('只发选定角色的信息，监督与文档整理显式关思考',()=>{
  for(const op of ['advise','capture','curate']){
    const p=a2({op})
    assert.equal(p.intent,'off');assert.equal(p.ids.length,2)
    assert(!/RAW_SECRET|私有需求|NOPE|前一项需求/.test(JSON.stringify(p)))
    if(op!=='advise') assert(!p.system.includes('Assignment'))
    if(op!=='capture') assert(!p.messages[0].content.includes('确认重新赋值'))
  }
})
check('思考意图不能由提示词代替，不冒充未知能力',()=>{
  assert.deepEqual(routeEffort('light',{low:true}),{reasoningEffort:'low'})
  assert.deepEqual(routeEffort('light',{defaultIsThinking:true}),{})
  assert.deepEqual(routeEffort('off',{off:true,low:true}),{reasoningEffort:'off'})
  assert.equal(routeEffort('off',{}),null);assert.equal(routeEffort('light',{}),null)
})
check('停止、超时与恢复不重置等待预算',()=>{
  assert.equal(makeM1({stopped:true}),null);assert.equal(makeM2({stopped:true}),null)
  assert.equal(makeM2({op:'start',devMode:true},data,{remainingMs:0}),null)
  assert.equal(makeM2({op:'review',recovered:true,devMode:true},data,{remainingMs:800}).timeoutMs,800)
})
check('程序识别缺口，不把哈希变化写成业务变化',()=>{
  const f={target:'t',location:'m.ts',expected:'H1',current:'H1',stable:true}
  assert.equal(fileGap(f),null)
  for(const [patch,why] of [[{current:'H2'},'changed'],[{stable:false},'unknown'],[{available:false},'missing'],[{expected:null},'unbound']]){
    assert.equal(fileGap({...f,...patch}).reason,why)
  }
})
check('文档例子能解析且限定输出种类、证据和工作区',()=>{
  assert.equal(examples.length,3)
  assert.equal(firstExample.target,'same')
  assert.equal(rebaseExample.target,'changed')
  assert(checkReply('start',firstExample,allow))
  assert(checkReply('start',rebaseExample,{...allow,kinds:['fix'],evidenceIds:['e2']}))
  assert(!checkReply('start',start(fix),allow))
  assert(!checkReply('start',start({...investigate,workspaceIds:['w2']}),allow))
  assert(!checkReply('start',start({...investigate,evidenceIds:['bad']}),allow))
  assert(!checkReply('start',{...start(investigate),target:'other'},allow))
  assert(checkReply('review',review({decision:'next',next:fix}),{...allow,kinds:['fix'],evidenceIds:['e2'],stageMet:true}))
  assert(checkReply('capture',captured,{topic,evidenceIds:['e3']}))
  assert(!checkReply('capture',captured,{topic:'foreign',evidenceIds:['e3']}))
})
check('静默、空集、冲突和终态严格分流',()=>{
  assert(checkReply('advise',{decision:'silent'}))
  assert(!checkReply('advise',{decision:'hint',text:'停止',evidenceIds:[]},allow))
  assert(checkReply('capture',{items:[]}))
  assert(checkReply('curate',{decision:'conflict',reason:'范围冲突'}))
  assert(checkReply('review',review({decision:'finish',reason:'定位已交付'}),{delivered:true,actionable:[]}))
  assert(!checkReply('review',review({decision:'finish',reason:'定位已交付',next:fix})))
})
check('跨会话、旧阶段和过期证据不能触发派工或提醒',()=>{
  assert(acceptResult('review',own,now))
  for(const patch of [{ownerKey:'B'},{sid:'s2'},{epoch:2},{evidenceRev:4},{planRev:4},{inputSeq:2},{expired:true},{cancelled:true},{open:false}]){
    assert(!acceptResult('advise',own,{...now,...patch}))
  }
})
check('上一阶段可后台归档，旧版本、撤销或竞争更新均被拒',()=>{
  const advanced={...now,sid:'s2',planRev:3,open:false}
  assert(acceptResult('capture',own,advanced))
  assert(acceptResult('capture',own,{...advanced,inputSeq:9}))
  for(const patch of [{baseRev:2},{inputsCurrent:false},{acceptedSnapshot:'B'},{cancelled:true},{ownerKey:'sessionB'}]){
    assert(!acceptResult('curate',own,{...advanced,...patch}))
  }
})
const ctx={...own,op:'start',devMode:true,sourceRev:'R1',decisionId:'A'}
const req={id:'D1',kind:'attachment',version:'H1',complete:true,required:true,
  blocks:[{id:'B1',label:'验收',text:'仅 Excel 也要通过'}]}
const sel=(...requests)=>({decision:'need_materials',requests})
// 每个独立场景使用新集合。同一场景重建快照必须传回原集合。
const input=(docs,options)=>materialWindow(ctx,docs,{objectiveKnown:true,usedDecisions:new Set(),...options})
check('研发会话可读知识、附件、指定文件和网页的同一份快照',()=>{
  const docs=['knowledge','attachment','file','url'].map((kind,i)=>({...req,kind,id:'D'+(i+1),url:'PRIVATE_LINK'}))
  const materials=input(docs).view(ctx)
  assert(materialsReady(materials))
  const p=a2(ctx,{...data,materials}), m=a1({...ctx,op:'assign'},{...data,materials})
  has(p,'M2.DOCUMENT');has(m,'M1.DOCUMENT')
  assert(p.messages[0].content.includes('仅 Excel 也要通过') && m.notice.includes('仅 Excel 也要通过'))
  assert(!JSON.stringify(p).includes('PRIVATE_LINK'))
  for(const op of ['advise','capture','curate']) assert(!JSON.stringify(makeM2({...ctx,op},{...data,materials})).includes('仅 Excel 也要通过'))
})
check('普通模式、关闭后和旧代次不能取用资料',()=>{
  assert.throws(()=>materialWindow({...ctx,devMode:false},[req]))
  const reader=input([req])
  for(const patch of [{devMode:false},{revoked:true},{ownerKey:'foreign'},{sourceRev:'R2'},{sid:'s2'},{epoch:8},{decisionId:'B'}]){
    assert.throws(()=>reader.view({...ctx,...patch}),/stale/)
  }
  assert.equal(makeM2({op:'start'},{...data,materials:reader.view(ctx)}),null)
})
check('目录只展示相对清单，选中文件才给正文，未选文件不进入上下文',()=>{
  const d={...req,kind:'directory',required:false,blocks:[
    {id:'B1',label:'子目录/验收.md',text:'目录内测试条款'},
    {id:'B2',label:'说明.txt',text:'另一个文件'}
  ]}
  const reader=input([d])
  assert.equal(reader.view(ctx).docs[0].passages.length,0)
  const p=reader.read(ctx,sel({doc:'D1',block:'B1'}))
  assert.equal(p.docs[0].passages[0].text,'目录内测试条款')
  assert(!JSON.stringify(p).includes('另一个文件'))
  assert.equal(input([d]).read(ctx,sel({doc:'D1',term:'另一个文件'})).docs[0].passages.length,0)
})
check('单次批量补读只允许已登记标识，拒绝路径、其他来源和重复请求',()=>{
  const reader=input([req],{inlineChars:0})
  const a={...allow,devMode:true,materials:reader.view(ctx)}
  for(const obj of [{doc:'D1',path:'../x'},{doc:'D8',block:'B1'},{doc:'D1',block:'B3'},{doc:'D1',term:'验收',url:'other'}]){
    assert(!checkReply('start',sel(obj),a))
    assert.throws(()=>reader.read(ctx,sel(obj)))
  }
  const ask=sel({doc:'D1',term:'Excel'})
  assert(checkReply('start',ask,a))
  assert(materialsReady(reader.read(ctx,ask)))
  assert.throws(()=>reader.read(ctx,ask))
})
check('未命中、未解析完或读取失败时禁止直接修复、完结和无条件降级',()=>{
  const unresolved=input([req],{inlineChars:0}).read(ctx,sel({doc:'D1',term:'不存在'}))
  for(const materials of [unresolved,input([{...req,complete:false}]).view(ctx),input([{...req,blocks:[]}]).view(ctx)]){
    const a={...allow,kinds:['investigate','fix'],evidenceIds:['e1','e2'],devMode:true,materials}
    assert(!checkReply('start',start(fix),a));assert(checkReply('start',start(investigate),a))
    assert(!checkReply('review',review({decision:'finish',reason:'已完成'}),a))
    assert(!makeM1({...ctx,op:'fallback'},{materials}).ids.includes('M1.FALLBACK'))
  }
})
check('纯附件可交给 M2 阅读，但不能推断修改授权',()=>{
  const materials=input([req],{objectiveKnown:false}).view(ctx)
  const p=makeM2(ctx,{request:'',ledger:{scope:['w1']},materials})
  assert(p.messages[0].content.includes('仅 Excel 也要通过'))
  assert(!checkReply('start',start(fix),{...allow,kinds:['fix'],evidenceIds:['e2'],devMode:true,materials}))
  assert.deepEqual(makeM1({...ctx,op:'assign'},{...data,assignment:fix,materials}).ids,['M1.BASE','M1.DOCUMENT','M1.BLOCK'])
})
check('未开启或已关闭研发模式时，无附件也不能组装或投递研发消息',()=>{
  for(const devMode of [false,undefined]){
    assert.equal(makeM1({op:'assign',devMode},data),null)
    assert.equal(makeM2({op:'start',devMode},data),null)
    assert(!acceptResult('review',own,{...now,devMode}))
  }
  assert(!acceptResult('review',{...own,sourceRev:'V1'},{...now,sourceRev:'V2'}))
})
check('只看到需求目录不能开改，正文已明确的参考目录不阻塞',()=>{
  const dir={...req,kind:'directory',required:false}
  const p=input([dir]).view(ctx)
  assert(!materialsReady(p))
  assert(!checkReply('start',start(fix),{...allow,kinds:['fix'],evidenceIds:['e2'],devMode:true,materials:p}))
  assert(materialsReady(input([dir],{requirementSource:'inline'}).view(ctx)))
  assert(!materialsReady(input([req],{requirementSource:'unresolved'}).view(ctx)))
})
check('同一决策重建材料窗口不能重复补读',()=>{
  const options={usedDecisions:new Set(),inlineChars:0}
  const a=input([req],options), b=input([req],options)
  const ask=sel({doc:'D1',block:'B1'})
  a.read(ctx,ask)
  assert(!b.view(ctx).canRequest)
  assert.throws(()=>input([req],options).read(ctx,ask))
})
check('未交付或无新动作时拒绝错误结束和循环；已交付的 finish 不再被 start 的 remaining 否决',()=>{
  const end=review({decision:'finish',reason:'全部完成'})
  // Review is the completion judge: start's remaining is a plan hint, not a veto.
  assert(checkReply('review',end,{delivered:true,actionable:['新增未测']}))
  assert(checkReply('review',end,{delivered:true,actionable:[]}))
  assert(!checkReply('review',end,{delivered:false,actionable:[]}))
  assert(!checkReply('review',review({decision:'next',next:investigate}),{...allow,stageMet:false}))
  assert(!checkReply('review',review({decision:'revise',next:investigate}),{...allow,newAction:false}))
  assert(checkReply('review',review({decision:'revise',next:investigate}),{...allow,newAction:true}))
})
check('每段提示词至少被一种事件组合实际使用',()=>{
  assert.equal(promptIds.length,33)
  assert.deepEqual([...seen].sort(),[...promptIds].sort())
})
