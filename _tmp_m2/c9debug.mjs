const src = new URL('../src/', import.meta.url).href;
const { Orchestrator } = await import(src + 'orchestrator.ts');
const { resolveConfig } = await import(src + 'config.ts');
const { requestFor } = await import(src + 'switch.ts');
const { CLASSIFY_SYSTEM_PROMPT } = await import(src + 'prompts.ts');
const sleep = (ms=0)=>new Promise(r=>setTimeout(r,ms));
const human = t=>({id:'m1',role:'user',content:[{type:'text',text:t}],source:{kind:'user'}});
const chapter=(id,status='TENTATIVE',strategy='ANALYZE')=>({id,title:id,objective:`objective ${id}`,strategy,status});
const plan=(chapters,extra={})=>JSON.stringify({decision:'MODIFY_PLAN',reason:'test',planning_gate:'OPEN',chapters,final:false,...extra});
const listeners=new Map(); const llmCalls=[]; let planIndex=0;
const classifyReply=JSON.stringify({mode:'ASSISTED',level:'L1',openEnded:true,reason:'open opinion'});
const F=JSON.stringify({decision:'FINAL',reason:'done',final:true});
const ASSESS=JSON.stringify({decision:'KEEP_PLAN',reason:'assess',completion:{task_id:'C1',output_revision:1,status:'satisfied',satisfied_objectives:[],missing:[],reason:'delivered'}});
const planReplies=[plan([chapter('C1','COMMITTED','ANALYZE')]),F,ASSESS,F,F];
const ctx={
  on(n,h){listeners.set(n,h);return()=>listeners.delete(n)},
  effect(fn){const d=fn();return()=>d?.()},
  get(){return undefined},
  logger:{info(){},debug(){},warn(){}},
  llm:{stream(o){llmCalls.push({op:o.op,system:o.system===CLASSIFY_SYSTEM_PROMPT?'classify':'plan'});
    let s=o.system===CLASSIFY_SYSTEM_PROMPT?classifyReply:planReplies[planIndex++];
    console.log('LLM CALL', o.op, '->', String(s).slice(0,80));
    return (async function*(){yield{type:'usage',usage:{inputTokens:100,outputTokens:20,cacheReadTokens:0,cacheWriteTokens:0}};yield{type:'text-delta',index:0,text:s};yield{type:'finish',reason:{kind:'stop'}}})()},
    async resolveModelInfo(){return{reasoning:{efforts:[]}}}},
};
const steers=[];
const agent={id:'c9debug',options:{provider:'fake',model:'fake-model'},model:{current:()=>({provider:'fake',model:'fake-model'}),select(){}},steer(m){steers.push(m)},inject(){}};
const orch=new Orchestrator(ctx,resolveConfig({activation:'auto',fastClassify:true,editorialPass:false,convergenceGate:true,wakeThresholdTokens:20000,classifyTimeoutMs:5000}),(...a)=>console.log('LOG',...a));
orch.attach(); requestFor(String(agent.id),true);
const preStep=(t,s,m)=>listeners.get('agent/pre-step')({agent,messages:m,turn:t,step:s,signal:new AbortController().signal},async()=>({kind:'enter',messages:m}));
await preStep(1,1,[human('我感觉这类产品本质上就是工作流？')]);
await sleep(30);
const st0=orch.status(agent);
console.log('after classify: mode',st0.turn?.activation,'openEnded?',JSON.stringify(st0.turn?.openEnded),'chapters',st0.turn?.chapters?.length);
const handler=listeners.get('agent/assistant-stream');
const text='这个直觉有合理之处，但价值来源不止编排。';
handler({agent,frame:{type:'start',attemptId:'1:1',revision:1,turn:1,step:1}});
handler({agent,frame:{type:'chunk',attemptId:'1:1',revision:2,index:0,time:Date.now(),chunk:{type:'text-delta',index:0,text}}});
handler({agent,frame:{type:'end',attemptId:'1:1',revision:3,index:1,outcome:{kind:'committed',eventType:'assistant/message',seq:1}}});
await listeners.get('agent/turn-stopping')({agent,turn:1,signal:new AbortController().signal});
await sleep(30);
console.log('after boundary1:',JSON.stringify(orch.status(agent).turn?.chapters?.map(c=>[c.id,c.status])));
await preStep(1,2,[]);
const t2='具体看两个案例：其一机制不同，其二价值回路不同。';
handler({agent,frame:{type:'start',attemptId:'1:2',revision:4,turn:1,step:2}});
handler({agent,frame:{type:'chunk',attemptId:'1:2',revision:5,index:0,time:Date.now(),chunk:{type:'text-delta',index:0,text:t2}}});
handler({agent,frame:{type:'end',attemptId:'1:2',revision:6,index:1,outcome:{kind:'committed',eventType:'assistant/message',seq:2}}});
await listeners.get('agent/turn-stopping')({agent,turn:1,signal:new AbortController().signal});
await sleep(50);
const st=orch.status(agent);
console.log('after stopping:',JSON.stringify({terminal:st.turn?.terminal,chapters:st.turn?.chapters?.map(c=>[c.id,c.strategy,c.status]),metrics:st.turn?.metrics,finalization:st.turn?.finalization},null,1).slice(0,1500));
console.log('STEERS:', JSON.stringify(steers.map(s => typeof s === 'string' ? s.slice(0, 300) : s), null, 1).slice(0, 2000));
console.log('STEER2:', JSON.stringify(steers[1]?.content?.[0]?.text ?? steers[1] ?? 'none').slice(0, 900));
