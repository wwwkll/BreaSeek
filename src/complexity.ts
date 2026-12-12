/**
 * Two-stage task-complexity assessment (2026-11 upgrade, PART 2; v3.1).
 *
 * The score describes *the work required to satisfy the objective*, not the
 * wording of the question. v3.1 adds a seventh dimension — **Knowledge Gap &
 * Resolution Effort** — because a sophisticated topic can need almost no
 * orchestration (explaining quantum entanglement) while a short question can
 * need market, product, technical and business work (an AI comic platform).
 *
 * It also separates two quantities the runtime used to conflate:
 * - initial complexity: the work the original objective implies;
 * - remaining complexity: the work still open after what has been established.
 *
 * Stage A is this file. Stage B is M2's semantic reassessment, which may override
 * either quantity and may upgrade or downgrade the *execution mode*; a change is
 * suppressed unless the evidence moved enough to justify it.
 */
import type { CogConfig } from './config.ts'

/** How much orchestration a turn gets. */
export type TaskMode = 'DIRECT' | 'ASSISTED' | 'FULL'
/** Planning depth. */
export type TaskLevel = 'L0' | 'L1' | 'L2' | 'L3'

/**
 * How many chapters the runtime may force to close unmet finalization
 * conditions before accepting a close with open conditions. M2 judges the
 * number per task and declares it as strategic_plan.forced_work_budget; the
 * runtime only clamps it to 1–4 and defaults to 2 when absent. Each forced
 * chapter targets a distinct unmet condition, never repeated divergence. The
 * HIGH-pressure convergence valve disables forcing entirely, whatever the
 * declared budget says.
 */
export function forcedChapterCap(declared?: number): number {
  if (typeof declared !== 'number' || !Number.isFinite(declared)) return 2
  return Math.min(4, Math.max(1, Math.round(declared)))
}

/** One scored dimension: 0 (absent) to 3 (dominant). */
export interface ComplexityDimension {
  name: 'objective_complexity' | 'information_demand' | 'reasoning_depth'
    | 'decision_complexity' | 'task_dependency' | 'deliverable_complexity'
    | 'knowledge_gap'
  score: number
  why: string
}

/** The assessment for one goal. */
export interface ComplexityAssessment {
  mode: TaskMode
  level: TaskLevel
  /** 0–21 (seven dimensions × 0–3); -1 when pinned by configuration. */
  score: number
  dimensions: ComplexityDimension[]
  reasons: string[]
  /** Human-readable one-line summary, including any override. */
  reason: string
}

/** What remains open: the input to a remaining-complexity estimate. */
export interface RemainingInput {
  /** Required objectives that are still unmet. */
  unresolvedRequired: string[]
  /** Accepted uncertainties that are not resolved yet. */
  unresolvedUncertainties: string[]
  /** Dependencies discovered after the initial plan. */
  newDependencies: string[]
  /** Contradictions or failed verifications still open. */
  contradictions: string[]
  /** Required objectives already satisfied. */
  completedRequired: number
  /** Required objectives identified so far. */
  totalRequired: number
}

/** Signals that the objective itself has several interdependent parts. */
const MULTI_SIGNALS = [
  '并且', '同时', '以及', '另外', '还要', '然后', '分别', '包括', '第一', '第二', '第三',
  '给出', '说明', '覆盖', '包含', '既要', '又要',
  ' and ', 'also', 'then', 'plus', 'including', 'as well as',
]
/** Signals that external evidence has to be gathered. */
const RESEARCH_SIGNALS = [
  '调研', '研究', '资料', '来源', '证据', '数据', '最新', '市场', '竞品', '访谈', '问卷',
  'benchmark', 'source', 'evidence', 'data', 'market', 'survey', 'research',
  '定价', '价格', '收费', '成本', 'pricing', 'price',
]
/** Time-sensitive information signals: knowledge may be stale. */
const TIME_SENSITIVE_SIGNALS = [
  '最新', '当前', '今年', '今天', '今日', '目前', '最近', '实时', '价格', '政策', '法规', '版本', '发布',
  'latest', 'current', 'today', 'this year', 'recent', 'pricing', 'regulation', 'release',
]
/** Signals of multi-step reasoning. */
const REASONING_SIGNALS = [
  '为什么', '原理', '机制', '因果', '推演', '推导', '量化', '估算', '计算', '分析',
  '影响', '权衡', '约束', '假设',
  'why', 'mechanism', 'derive', 'estimate', 'quantif', 'analy', 'impact', 'constraint',
]
/** Signals of consequential comparison. */
const DECISION_SIGNALS = [
  '对比', '比较', '选型', '取舍', '权衡', '选择', '推荐', '替代', '优劣', '利弊',
  'compare', 'tradeoff', 'choose', 'recommend', 'alternative', 'versus',
]
/** Signals that later work depends on earlier results. */
const DEPENDENCY_SIGNALS = [
  '阶段', '步骤', '流程', '基于', '依赖', '路线', '实施', '落地', '里程碑', '前置',
  'phase', 'stage', 'roadmap', 'depends', 'dependency', 'implementation', 'milestone',
]
/** Signals that the deliverable is substantial. */
const DELIVERABLE_SIGNALS = [
  '报告', '方案', '设计', '架构', '平台', '系统', '文档', '计划', '商业', '产品', '白皮书',
  'report', 'design', 'architecture', 'platform', 'system', 'proposal', 'plan', 'business', 'product',
]
/** Signals that several independent sources must be examined and compared. */
const MULTI_SOURCE_SIGNALS = [
  '多个', '多源', '几种', '不同来源', '各方', '综合', '交叉验证', '验证',
  'multiple', 'several sources', 'cross-check', 'triangulat', 'verify',
]

/** Editing/execution verbs: the task is to change an artefact, not to find out. */
const EXECUTION_VERBS = [
  '修改', '编辑', '重构', '修复', '修补', '改正', '改写', '重写', '更新', '替换', '删除', '移除',
  '添加', '新增', '增加', '实现', '编写', '补全', '优化', '调整', '重命名', '迁移', '拆分', '合并', '改', '修', '写',
  'edit', 'modify', 'refactor', 'fix', 'implement', 'update', 'rewrite', 'rename', 'delete', 'remove',
  'add', 'change', 'patch', 'debug', 'optimize', 'migrate', 'split', 'merge', 'write',
]
/** The artefacts an editing task acts on: code and documents, not business plans. */
const EXECUTION_OBJECTS = [
  '代码', '源码', '源代码', '函数', '方法', '类', '模块', '组件', '接口', '文件', '文档', '注释', '脚本', '配置',
  '缺陷', '报错', '错误', '异常', '测试', '用例', '变量', '参数', '字段', '样式', '页面', '布局', '功能',
  '文字', '文案', '段落', '句子',
  'code', 'function', 'method', 'class', 'module', 'component', 'file', 'doc', 'document', 'readme',
  'comment', 'script', 'config', 'bug', 'error', 'exception', 'test', 'variable', 'parameter', 'field',
  'style', 'page', 'layout', 'feature', 'source',
]
/** Research/exploration intent that overrides the editing skip on a mixed task. */
const EXPLORATION_SIGNALS = [
  '研究', '探索', '调研', '探讨', '论证', '对比', '比较', '选型', '权衡', '评估', '评价', '利弊', '优劣',
  '怎么看', '如何看待', '如何评价',
  'explore', 'investigate', 'compare', 'evaluate', 'assess', 'tradeoff', 'versus', 'research',
]

/** ASCII signals that are deliberate prefixes (analy → analysis/analyze). */
const STEM_SIGNALS = new Set(['quantif', 'analy', 'triangulat'])

/**
 * How many distinct signals from one list the text contains.
 *
 * ASCII signals match whole words so 'metadata' no longer counts as 'data'
 * and 'production' no longer counts as 'product'; stems keep suffix freedom.
 * @param text - lower-cased goal.
 * @param needles - signals to look for.
 * @returns the hit count.
 */
function hits(text: string, needles: readonly string[]): number {
  let found = 0
  for (const needle of needles) {
    const signal = needle.trim()
    if (/[a-z]/.test(signal)) {
      const escaped = signal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = STEM_SIGNALS.has(signal) ? `\\b${escaped}[a-z]*` : `\\b${escaped}\\b`
      if (new RegExp(pattern).test(text)) found += 1
    } else if (text.includes(signal)) found += 1
  }
  return found
}

/**
 * Cap a raw hit count at the 0–3 scale.
 * @param count - hit count.
 * @returns 0–3.
 */
function scale(count: number): number {
  if (count <= 0) return 0
  return count >= 3 ? 3 : count
}

/**
 * Whether a goal is a concrete editing/execution task that should skip
 * orchestration: it names an editing verb acting on a code/document artefact,
 * and carries no research/exploration intent. A mixed task ("研究怎么改这段代码")
 * keeps orchestration because the exploration intent wins. The runtime's
 * tool-use escalation still upgrades a skipped turn if M1 starts researching.
 * @param goal - the user's request text.
 * @returns true when the turn should be answered DIRECT by the native loop.
 */
export function executionEditTask(goal: string): boolean {
  const text = goal.toLowerCase()
  const editing = hits(text, EXECUTION_VERBS) >= 1 && hits(text, EXECUTION_OBJECTS) >= 1
  if (!editing) return false
  const exploring = researchRequested(goal) || hits(text, EXPLORATION_SIGNALS) >= 1
  return !exploring
}

/**
 * Whether the local program may answer DIRECT without asking M2 to classify.
 * Only an explicit editing task is positively recognizable as a closed set;
 * everything else — follow-ups, imperative requests, zero-score questions the
 * keyword model cannot judge — goes to M2's fast classification, with the
 * local score kept only as a fallback.
 * @param goal - the user's request text.
 * @returns true when the turn may skip M2 classification and run DIRECT.
 */
export function confidentDirect(goal: string): boolean {
  return executionEditTask(goal)
}

/**
 * Closed set of phatic acts (acknowledgement, thanks, receipt). These still go
 * to M2 for routing, but the bounded-opening constraint must not force a
 * two-step framework answer onto a thank-you. Phatic acts are a closed speech
 * class, so enumeration is safe here — unlike elaboration requests.
 * @param goal - the user's request text.
 * @returns true when the message is purely phatic.
 */
export function phaticMessage(goal: string): boolean {
  const text = goal.toLowerCase().replace(/[\s!！.。~～，,\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F]+/gu, '')
  return /^(?:好的|好|嗯+|收到|明白|了解|知道了|谢谢|多谢|感谢|辛苦了|ok|okay|thanks|thankyou|thx)+$/.test(text)
}

/**
 * Map a 0–21 score to a planning level and mode using the recalibrated
 * thresholds. The range changed with the seventh dimension, so the old numbers
 * are deliberately not reused.
 * @param score - total score.
 * @returns the level and mode.
 */
export function classify(score: number): { level: TaskLevel; mode: TaskMode } {
  if (score <= 4) return { level: 'L0', mode: 'DIRECT' }
  if (score <= 9) return { level: 'L1', mode: 'ASSISTED' }
  if (score <= 15) return { level: 'L2', mode: 'FULL' }
  return { level: 'L3', mode: 'FULL' }
}

function coherentOverride(mode?: TaskMode, level?: TaskLevel, score?: number): { mode?: TaskMode; level?: TaskLevel } {
  const selected = mode ?? (level === undefined ? (score === undefined ? undefined : classify(score).mode)
    : level === 'L0' ? 'DIRECT' : level === 'L1' ? 'ASSISTED' : 'FULL')
  if (selected === undefined) return {}
  return { mode: selected, level: selected === 'DIRECT' ? 'L0' : selected === 'ASSISTED' ? 'L1'
    : level === 'L3' || (level === undefined && score !== undefined && classify(score).level === 'L3') ? 'L3' : 'L2' }
}

/**
 * Stage A: assess the work a goal implies.
 *
 * A configured pin wins outright. Otherwise seven dimensions are scored, strong
 * cross-dimension structure can promote the mode, and the result is returned
 * with the per-dimension reasons so the trace can explain itself.
 * @param goal - the user's request text.
 * @param config - plugin configuration (carries the pin).
 * @returns the assessment.
 */
export function assessComplexity(goal: string, config: CogConfig): ComplexityAssessment {
  if (config.activation !== 'auto') {
    const mode = config.activation.toUpperCase() as TaskMode
    const level: TaskLevel = mode === 'DIRECT' ? 'L0' : mode === 'ASSISTED' ? 'L1' : 'L2'
    return {
      mode,
      level,
      score: -1,
      dimensions: [],
      reasons: [],
      reason: `pinned by configuration (activation: ${config.activation})`,
    }
  }
  const text = goal.toLowerCase()
  const chars = goal.trim().length
  // Task nature before complexity: a concrete code/document edit is execution,
  // not research. The native agent loop already handles it well, so orchestrating
  // only adds latency and M1/M2 conflict. Skip unless research intent is present.
  if (executionEditTask(goal)) {
    return {
      mode: 'DIRECT',
      level: 'L0',
      score: 0,
      dimensions: [],
      reasons: ['execution/editing task: an editing verb acts on a code/document artefact, with no research/exploration intent'],
      reason: 'execution/editing task → L0 DIRECT (orchestration skipped; the native loop handles the edit, and tool-use escalation still applies if research begins)',
    }
  }
  const multi = hits(text, MULTI_SIGNALS)
  const research = hits(text, RESEARCH_SIGNALS)
  const timeSensitive = hits(text, TIME_SENSITIVE_SIGNALS)
  const sources = hits(text, MULTI_SOURCE_SIGNALS)
  const reasoning = hits(text, REASONING_SIGNALS)
  const decision = hits(text, DECISION_SIGNALS)
  const dependency = hits(text, DEPENDENCY_SIGNALS)
  const deliverable = hits(text, DELIVERABLE_SIGNALS)

  // Knowledge gap: can the model answer from what it already knows, or must it
  // obtain and integrate external information? A sophisticated topic with no
  // evidence demand scores 0 here even when its reasoning score is high.
  const businessSignals = (text.match(/创业|公司|平台|产品|业务|商业模式|商业化|市场|流水线|架构|运营|增长|融资|盈利|定价|竞品|路线图|实施|落地|团队|客户|用户需求/g) ?? []).length
  const knowledgeGap = Math.min(3, scale(research) + (timeSensitive > 0 ? 1 : 0) + (sources > 0 ? 1 : 0))

  const dimensions: ComplexityDimension[] = [
    { name: 'objective_complexity', score: scale(multi), why: `${multi} multi-part signal(s)${chars > 160 ? ', long request' : ''}` },
    { name: 'information_demand', score: scale(research + (chars > 600 ? 1 : 0)), why: `${research} research signal(s), ${chars} chars` },
    { name: 'reasoning_depth', score: scale(reasoning), why: `${reasoning} reasoning signal(s)` },
    { name: 'decision_complexity', score: scale(decision), why: `${decision} comparison signal(s)` },
    { name: 'task_dependency', score: scale(dependency), why: `${dependency} dependency signal(s)` },
    { name: 'deliverable_complexity', score: scale(deliverable), why: `${deliverable} deliverable signal(s)` },
    { name: 'knowledge_gap', score: knowledgeGap, why: `${research} research, ${timeSensitive} time-sensitive, ${sources} multi-source signal(s)` },
  ]
  const score = dimensions.reduce((sum, dimension) => sum + dimension.score, 0)
  let { level, mode } = classify(score)
  const reasons: string[] = [`score ${score}/21`]

  // A plan is needed when later work genuinely depends on earlier findings, or
  // when a substantial deliverable needs external evidence. Neither shows up
  // reliably in a keyword count alone, so structure promotes the mode.
  if (mode !== 'FULL' && dependency >= 2 && deliverable >= 2) {
    mode = 'FULL'
    level = score >= 16 ? 'L3' : 'L2'
    reasons.push(`promoted: ${dependency} dependency and ${deliverable} deliverable signals imply ordered phases`)
  } else if (mode !== 'FULL' && deliverable >= 2 && (multi >= 1 || dependency >= 1 || reasoning >= 1)) {
    // A requested artefact (design, architecture, platform, report) that comes
    // with parts or ordering is a planning task even when no single keyword
    // appears twice: the cognitive workload is in producing the artefact, not
    // in the wording of the question.
    mode = 'FULL'
    level = score >= 16 ? 'L3' : 'L2'
    reasons.push(`promoted: a substantial deliverable (${deliverable} signals) with structure (${multi} multi-part, ${dependency} dependency, ${reasoning} reasoning)`)
  } else if (mode === 'DIRECT' && businessSignals >= 2) {
    // A startup/product/strategy request is not a one-line answer even when
    // its wording is short: it needs staged judgment and usually evidence.
    mode = 'ASSISTED'
    level = 'L1'
    reasons.push(`promoted: ${businessSignals} business/product signals make this a staged decision, not a one-line answer`)
  } else if (mode === 'DIRECT' && (knowledgeGap >= 2 || (research >= 2 && deliverable >= 1)
    || researchRequested(goal) || timeSensitive > 0
    || /(?:怎么看|如何看待|如何评价).{0,120}(?:设想|计划|提案|战略|发布|声明)|what.{0,30}think.{0,100}(?:proposal|plans?|announcement)/i.test(text))) {
    mode = 'ASSISTED'
    level = 'L1'
    reasons.push(`promoted: external knowledge demand needs semantic assessment independently of complexity (gap ${knowledgeGap}/3)`)
  }

  const reason = `${reasons.join('; ')} → ${level} ${mode}`
  return { mode, level, score, dimensions, reasons, reason }
}

/**
 * Estimate the complexity of what remains.
 *
 * Initial complexity is kept untouched for evaluation; this is a separate
 * evolving quantity. It shrinks as required objectives are satisfied and grows
 * when unresolved uncertainty, new dependencies or contradictions appear.
 * @param initial - the initial Stage-A assessment.
 * @param input - what is still open.
 * @returns the remaining assessment.
 */
export function remainingComplexity(initial: ComplexityAssessment, input: RemainingInput): ComplexityAssessment {
  if (initial.score < 0) return { ...initial, reason: `${initial.reason}; remaining inherits the pin` }
  const total = Math.max(1, input.totalRequired)
  const open = Math.max(0, total - input.completedRequired)
  const openRatio = Math.min(1, open / total)
  const gaps = input.unresolvedRequired.length
    + input.unresolvedUncertainties.length
    + input.newDependencies.length
    + input.contradictions.length
  // Coverage is the main driver; each open gap adds weight because it can
  // reopen work, and contradictions weigh double: they invalidate confidence,
  // not just coverage.
  const penalty = Math.min(9, gaps * 2 + input.contradictions.length * 2)
  const score = Math.max(0, Math.min(21, Math.round(initial.score * openRatio) + penalty))
  const { level, mode } = classify(score)
  const reasons = [
    `initial ${initial.score}/21`,
    `${open}/${total} required objectives open`,
    `${gaps} open gap(s)`,
    ...(penalty > 0 ? [`penalty ${penalty}`] : []),
  ]
  return {
    mode,
    level,
    score,
    dimensions: initial.dimensions,
    reasons,
    reason: `remaining ${score}/21 → ${level} ${mode} (${reasons.join('; ')})`,
  }
}

/** M2's reassessment of the remaining work. */
export interface RemainingOverride {
  score?: number
  level?: TaskLevel
  mode?: TaskMode
  reason: string
  trigger: string
  unresolvedRequired: string[]
  evidence: string
}

/**
 * Read M2's remaining-complexity reassessment.
 * @param raw - the `remaining_complexity` field of a decision.
 * @returns the override, or undefined when absent.
 */
export function asRemainingOverride(raw: unknown): RemainingOverride | undefined {
  if (typeof raw === 'number') raw = { score: raw }
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const list = (value: unknown): string[] => Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => String(item).trim())
    : []
  const modeRaw = text(record.mode ?? record.activation).toUpperCase()
  const levelRaw = text(record.level).toUpperCase()
  const mode: TaskMode | undefined = modeRaw === 'DIRECT' || modeRaw === 'ASSISTED' || modeRaw === 'FULL'
    ? modeRaw as TaskMode
    : undefined
  const level: TaskLevel | undefined = levelRaw === 'L0' || levelRaw === 'L1' || levelRaw === 'L2' || levelRaw === 'L3'
    ? levelRaw as TaskLevel
    : undefined
  const score = typeof record.score === 'number' && Number.isInteger(record.score) && record.score >= 0 && record.score <= 21
    && (mode === undefined || classify(record.score).mode === mode) ? record.score : undefined
  if (mode === undefined && level === undefined && score === undefined) return undefined
  return {
    ...coherentOverride(mode, level, score),
    ...score === undefined ? {} : { score },
    reason: text(record.reason ?? record.why),
    trigger: text(record.trigger ?? record.triggered_by),
    unresolvedRequired: list(record.unresolved_required ?? record.missing ?? record.open_objectives),
    evidence: text(record.evidence),
  }
}

/**
 * Whether a complexity change is big enough to change the execution mode.
 *
 * Oscillating between levels on every checkpoint costs a plan rewrite each
 * time; the runtime requires a material move (or an explicit critical override)
 * before changing strategy.
 * @param previous - score before.
 * @param next - score after.
 * @param critical - a contradiction or unresolved required dependency.
 * @returns true when the mode may change.
 */
export function stabilityAllows(previous: number, next: number, critical: boolean): boolean {
  if (critical) return true
  if (next < 0) return false
  // A pinned activation mode records a sentinel baseline (-1). Once M2 states
  // a real remaining score, it is the semantic authority, not the sentinel.
  if (previous < 0) return true
  return Math.abs(next - previous) >= 2
}

/**
 * Deterministic escalation cue for a DIRECT turn where M2 is inactive.
 *
 * DIRECT has no planner, so "M2 will notice" is not an option. The runtime
 * watches the only evidence it has: whether M1 actually had to reach for
 * external tools. A DIRECT answer that starts researching is the observable
 * signature of an underestimated knowledge gap; the turn is upgraded once.
 * @param toolCalls - research tool calls observed in this turn.
 * @param toolNames - names of the tools used.
 * @param goal - the user's objective.
 * @returns whether to escalate to ASSISTED.
 */
export function directEscalationSignal(toolCalls: number, toolNames: readonly string[], goal: string): { escalate: boolean; why: string } {
  if (toolCalls === 0) return { escalate: false, why: 'no tool use' }
  const researchTools = toolNames.filter(name => /search|fetch|web|browser|read/i.test(name))
  if (researchTools.length === 0) return { escalate: false, why: 'tool use was not research' }
  const text = goal.toLowerCase()
  const research = hits(text, RESEARCH_SIGNALS)
  const sensitive = hits(text, TIME_SENSITIVE_SIGNALS)
  if (toolCalls >= 2 || research >= 1 || sensitive >= 1) {
    return {
      escalate: true,
      why: `${toolCalls} research tool call(s) (${[...new Set(researchTools)].join(', ')}) on a DIRECT turn with ${research} research / ${sensitive} time-sensitive signal(s)`,
    }
  }
  return { escalate: false, why: 'single incidental tool call' }
}

/**
 * Stage B input: read M2's semantic reassessment out of a decision.
 * @param raw - the `complexity` field of a planner reply.
 * @returns the override, or undefined when the planner did not reassess.
 */
export function asComplexityOverride(raw: unknown): { mode?: TaskMode; level?: TaskLevel; score?: number; reason: string } | undefined {
  if (typeof raw === 'number') raw = { score: raw }
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const modeRaw = text(record.mode ?? record.activation).toUpperCase()
  const levelRaw = text(record.level ?? record.planning_level).toUpperCase()
  const mode: TaskMode | undefined = modeRaw === 'DIRECT' || modeRaw === 'ASSISTED' || modeRaw === 'FULL'
    ? modeRaw as TaskMode
    : undefined
  const level: TaskLevel | undefined = levelRaw === 'L0' || levelRaw === 'L1' || levelRaw === 'L2' || levelRaw === 'L3'
    ? levelRaw as TaskLevel
    : undefined
  const score = typeof record.score === 'number' && Number.isInteger(record.score) && record.score >= 0 && record.score <= 21
    && (mode === undefined || classify(record.score).mode === mode) ? record.score : undefined
  const reason = text(record.reason ?? record.why)
  if (mode === undefined && level === undefined && score === undefined) return undefined
  return { ...coherentOverride(mode, level, score), ...score === undefined ? {} : { score }, reason }
}

/**
 * Parse a fast-classification reply into a coherent mode/level. Tolerates a
 * fenced or prose-wrapped JSON object. Returns undefined when no valid mode is
 * present, so the caller falls back to the local program score.
 * @param raw - the classifier's reply text.
 * @returns the classification, or undefined.
 */
export function parseClassification(raw: string): { mode: TaskMode; level: TaskLevel; openEnded: boolean; reason: string } | undefined {
  let obj: any
  try {
    obj = JSON.parse(raw.trim())
  } catch {
    const match = /\{[\s\S]*\}/.exec(raw)
    if (match === null) return undefined
    try { obj = JSON.parse(match[0]) } catch { return undefined }
  }
  if (obj === null || typeof obj !== 'object') return undefined
  const modeRaw = String(obj.mode ?? '').toUpperCase()
  const mode: TaskMode | undefined = modeRaw === 'DIRECT' || modeRaw === 'ASSISTED' || modeRaw === 'FULL'
    ? modeRaw as TaskMode : undefined
  if (mode === undefined) return undefined
  const levelRaw = String(obj.level ?? '').toUpperCase()
  const level: TaskLevel | undefined = levelRaw === 'L0' || levelRaw === 'L1' || levelRaw === 'L2' || levelRaw === 'L3'
    ? levelRaw as TaskLevel : undefined
  const coherent = coherentOverride(mode, level)
  return {
    mode: coherent.mode ?? mode,
    level: coherent.level ?? (mode === 'DIRECT' ? 'L0' : mode === 'ASSISTED' ? 'L1' : 'L2'),
    openEnded: obj.openEnded === true,
    reason: String(obj.reason ?? '').trim(),
  }
}

/**
 * Render the assessment for the planner checkpoint, so M2 can see why the
 * runtime classified the task the way it did and override it if wrong.
 * @param assessment - the current assessment.
 * @returns a compact block.
 */
export function renderComplexity(assessment: ComplexityAssessment): string {
  const lines = [`Stage-A complexity: ${assessment.score < 0 ? 'pinned' : `${assessment.score}/21`} → ${assessment.level} ${assessment.mode}`]
  for (const dimension of assessment.dimensions) {
    lines.push(`- ${dimension.name}: ${dimension.score}/3 (${dimension.why})`)
  }
  if (assessment.reasons.length > 0) lines.push(`Reasoning: ${assessment.reasons.join('; ')}`)
  return lines.join('\n')
}

/**
 * Whether the user explicitly asked for external research.
 *
 * A research request is a user requirement, not a complexity hint: the plan must
 * acquire evidence even when the topic looks simple, and must not silently
 * substitute internal reasoning for it.
 * @param goal - the user's request.
 * @returns true when research is explicitly requested.
 */
export function researchRequested(goal: string): boolean {
  const externalLookup = /调研|研究一下|搜索|调查|(?<![检复审核])查一下|查查|竞品|帮我查|去查|\b(?:search|research|investigate|look up|compare .*practice)\b/
  const explicitWeb = /(?:网上|上网|联网|全网|网页|互联网|公开资料)|\b(?:online|on the web|web search|internet search)\b/
  const localSource = /(?:日志|附件|本地文件|(?:我的|这个|当前|本地)项目|(?:我的|这份|这段|当前|本地)代码)|\b(?:logs?|attachments?|local files?|(?:my|this|current|local) (?:project|repo|codebase))\b/
  // Keep a separate external request in a mixed local-and-web task.
  return goal.toLowerCase().split(/[。！？；;!?\n]+|(?:并且|并|再|然后)\s*(?=查|搜|调研|研究|调查|上网|联网)|\band\s+(?=(?:search|research|investigate|look up)\b)/).some(clause =>
    externalLookup.test(clause) && (explicitWeb.test(clause) || !localSource.test(clause)))
}
