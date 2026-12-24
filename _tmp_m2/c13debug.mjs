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
const classifyReply=JSON.stringify({mode:'ASSISTED',level:'L1',openEnded:true,reason:'recommendation'});
const keepEmpty=JSON.stringify({decision:'KEEP_PLAN',reason:'wait'});
const F=JSON.stringify({decision:'FINAL',reason:'done',final:true});
const ASSESS=JSON.stringify({decision:'KEEP_PLAN',reason:'assess',completion:{task_id:'K1',output_revision:1,status:'satisfied',satisfied_objectives:[],missing:[],reason:'delivered'}});
const planReplies=[keepEmpty,keepEmpty,F,ASSESS,F,F,JSON.stringify({decision:'KEEP_PLAN',reason:'assess',completion:{task_id:'K2',output_revision:2,status:'satisfied',satisfied_objectives:[],missing:[],reason:'delivered'}}),F,F];
const ctx={
  on(n,h){listeners.set(n,h);return()=>listeners.delete(n)},
  effect(fn){const d=fn();return()=>d?.()},
  get(){return undefined},
  logger:{info(){},debug(){},warn(){}},
  llm:{stream(o){llmCalls.push({op:o.op,system:o.system===CLASSIFY_SYSTEM_PROMPT?'classify':'plan'});
    let s=o.system===CLASSIFY_SYSTEM_PROMPT?classifyReply:planReplies[planIndex++];
    console.log('LLM CALL', o.op, '->', String(s).slice(0,60));
    return (async function*(){yield{type:'usage',usage:{inputTokens:100,outputTokens:20,cacheReadTokens:0,cacheWriteTokens:0}};yield{type:'text-delta',index:0,text:s};yield{type:'finish',reason:{kind:'stop'}}})()},
    async resolveModelInfo(){return{reasoning:{efforts:[]}}}},
};
const steers=[];
const agent={id:'c13debug',options:{provider:'fake',model:'fake-model'},model:{current:()=>({provider:'fake',model:'fake-model'}),select(){}},steer(m){steers.push(m)},inject(){}};
const orch=new Orchestrator(ctx,resolveConfig({activation:'auto',fastClassify:true,editorialPass:false,convergenceGate:true,wakeThresholdTokens:20000,classifyTimeoutMs:5000}),(...a)=>console.log('LOG',...a));
orch.attach(); requestFor(String(agent.id),true);
const preStep=(t,s,m)=>listeners.get('agent/pre-step')({agent,messages:m,turn:t,step:s,signal:new AbortController().signal},async()=>({kind:'enter',messages:m}));
const stream=(t,s,text)=>{const h=listeners.get('agent/assistant-stream');
  h({agent,frame:{type:'start',attemptId:`${t}:1`,revision:s*3-2,turn:t,step:s}});
  h({agent,frame:{type:'chunk',attemptId:`${t}:1`,revision:s*3-1,index:0,time:Date.now(),chunk:{type:'text-delta',index:0,text}}});
  h({agent,frame:{type:'end',attemptId:`${t}:1`,revision:s*3,index:1,outcome:{kind:'committed',eventType:'assistant/message',seq:1}}});};
await preStep(1,1,[human('ok，你更推荐哪一种，只有两天')]);
await sleep(30);
stream(1,1,'两天的行程，与其压缩原路线，不如先确定放弃哪一块。');
await listeners.get('agent/turn-stopping')({agent,turn:1,signal:new AbortController().signal});
await sleep(30);
console.log('after b1:',JSON.stringify(orch.status(agent).turn?.chapters?.map(c=>[c.id,c.status])),'terminal',orch.status(agent).turn?.terminal);
await preStep(1,2,[]);
stream(1,2,'推荐城南夜色线：两天只够一条主线，其余留给下次。');
await listeners.get('agent/turn-stopping')({agent,turn:1,signal:new AbortController().signal});
await sleep(50);
const st=orch.status(agent).turn;
console.log('after b2:',JSON.stringify({terminal:st?.terminal,chapters:st?.chapters?.map(c=>[c.id,c.status,c.completion?.status]),finalization:st?.finalization?.ready,gate:st?.gate}));
console.log('steers:',steers.length);
await sleep(100);
console.log('later terminal:',orch.status(agent).turn?.terminal,'calls',llmCalls.map(c=>c.op).join(','));await preStep(1,3,[]);
stream(1,3,'另一条候选是钟山山林线：适合体力好、想避开人流的情况。');
await listeners.get('agent/turn-stopping')({agent,turn:1,signal:new AbortController().signal});
await sleep(50);
const st3=orch.status(agent).turn;
console.log('after b3:',JSON.stringify({terminal:st3?.terminal,chapters:st3?.chapters?.map(c=>[c.id,c.status]),gate:st3?.gate,finalization:st3?.finalization}));
