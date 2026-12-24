// Reproduce: turn 1 opinion closes, turn 2 follow-up — does the bounded opening
// inject and does M2 classify/plan again?
const src = new URL('../src/', import.meta.url).href;
const { Orchestrator } = await import(src + 'orchestrator.ts');
const { resolveConfig } = await import(src + 'config.ts');
const { requestFor } = await import(src + 'switch.ts');
const { CLASSIFY_SYSTEM_PROMPT } = await import(src + 'prompts.ts');
const sleep = (ms = 0) => new Promise(r => setTimeout(r, ms));
const human = t => ({ id: 'm' + Math.random(), role: 'user', content: [{ type: 'text', text: t }], source: { kind: 'user' } });
const chapter = (id, status = 'TENTATIVE', strategy = 'ANALYZE') => ({ id, title: id, objective: `objective ${id}`, strategy, status });
const plan = chapters => JSON.stringify({ decision: 'MODIFY_PLAN', reason: 'test', planning_gate: 'OPEN', chapters, final: false });
const F = JSON.stringify({ decision: 'FINAL', reason: 'done', final: true });
const assess = id => JSON.stringify({ decision: 'KEEP_PLAN', reason: 'assess', completion: { task_id: id, output_revision: 1, status: 'satisfied', satisfied_objectives: [], missing: [], reason: 'delivered' } });

const listeners = new Map(); const llmCalls = []; let planIndex = 0;
const classifyReply = JSON.stringify({ mode: 'ASSISTED', level: 'L1', openEnded: false, reason: 'bounded follow-up' });
const planReplies = [plan([chapter('C1', 'COMMITTED', 'ANALYZE')]), F, assess('C1'), F, F, plan([chapter('D1', 'COMMITTED', 'ANALYZE')]), F, assess('D1'), F, F];
const ctx = {
  on(n, h) { listeners.set(n, h); return () => listeners.delete(n) },
  effect(fn) { const d = fn(); return () => d?.() },
  get() { return undefined },
  logger: { info() {}, debug() {}, warn() {} },
  llm: {
    stream(o) {
      const kind = o.system === CLASSIFY_SYSTEM_PROMPT ? 'classify' : 'plan';
      let s = kind === 'classify' ? classifyReply : planReplies[planIndex++];
      llmCalls.push(kind);
      console.log('LLM', kind, '->', String(s).slice(0, 60));
      if (kind === 'plan' && typeof s === 'string' && s.startsWith('{')) {
        try { const obj = JSON.parse(s); if (obj.chapters?.length && obj.base_plan_version === undefined) {
          const lastUser = [...(o.messages ?? [])].reverse().find(m => m.role === 'user');
          const m = /Plan v(\d+)/.exec(JSON.stringify(lastUser?.content ?? ''));
          if (m) { obj.base_plan_version = Number(m[1]); s = JSON.stringify(obj) }
        } } catch {}
      }
      return (async function* () { yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } }; yield { type: 'text-delta', index: 0, text: s }; yield { type: 'finish', reason: { kind: 'stop' } } })();
    },
    async resolveModelInfo() { return { reasoning: { efforts: [] } } },
  },
};
const steers = [];
const agent = { id: 'followup', options: { provider: 'fake', model: 'fake-model' }, model: { current: () => ({ provider: 'fake', model: 'fake-model' }), select() {} }, steer(m) { steers.push(m) }, inject() {} };
const orch = new Orchestrator(ctx, resolveConfig({ activation: 'auto', fastClassify: true, editorialPass: false, convergenceGate: true, wakeThresholdTokens: 20000, classifyTimeoutMs: 5000 }), (...a) => console.log('LOG', ...a));
orch.attach(); requestFor(String(agent.id), true);
const preStep = (t, s, m) => listeners.get('agent/pre-step')({ agent, messages: m, turn: t, step: s, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: m }));
const stopping = t => listeners.get('agent/turn-stopping')({ agent, turn: t, signal: new AbortController().signal });
const handler = () => listeners.get('agent/assistant-stream');
function stream(t, s, text) {
  const h = handler(); const attemptId = `${t}:${s}`; let rev = 0;
  h({ agent, frame: { type: 'start', attemptId, revision: ++rev, turn: t, step: s } });
  h({ agent, frame: { type: 'chunk', attemptId, revision: ++rev, index: 0, time: Date.now(), chunk: { type: 'text-delta', index: 0, text } } });
  h({ agent, frame: { type: 'end', attemptId, revision: ++rev, index: 1, outcome: { kind: 'committed', eventType: 'assistant/message', seq: s } } });
}

// ---- Turn 1: bounded question, closes via FINAL
const r1 = await preStep(1, 1, [human('解释这个机制的工作原理')]);
console.log('T1 opening injected?', r1 != null, JSON.stringify(r1)?.slice(0, 120));
await sleep(30);
stream(1, 1, '机制分三步。');
await stopping(1); await sleep(30);
await preStep(1, 2, []);
stream(1, 2, '每一步边界条件如下。');
await stopping(1); await sleep(30);
console.log('T1 terminal?', orch.status(agent).turn?.terminal, 'calls so far:', llmCalls.join(','));

// ---- Turn 2: follow-up question
const r2 = await preStep(2, 1, [human('那这个机制的失效条件是什么？')]);
console.log('T2 opening injected?', r2 != null, JSON.stringify(r2)?.slice(0, 120));
await sleep(30);
const st2 = orch.status(agent);
console.log('T2 activation:', st2.turn?.activation, 'chapters:', st2.turn?.chapters?.length);
stream(2, 1, '失效条件主要有两个。');
await stopping(2); await sleep(30);
console.log('T2 after boundary:', JSON.stringify(orch.status(agent).turn?.chapters?.map(c => [c.id, c.status])));
console.log('ALL CALLS:', llmCalls.join(','));