/** Structured planning protocol: parsing, validation, and decision coercion. */
import { asDecision, asStatus, asStrategy } from './plan.ts'
import type { Chapter, ChapterBlueprint, DecisionKind, GateState, PlanningDecision, TaskCompletion } from './plan.ts'
import { asGlobalPlan, asPlanningLevel, levelForMode } from './globalplan.ts'
import type { PlanningLevel } from './globalplan.ts'
import { asCandidates } from './candidates.ts'
import { asFindings } from './editorial.ts'
import { asTrigger } from './rollback.ts'
import { asStrategicPlan } from './strategic.ts'
import { asComplexityOverride, asRemainingOverride } from './complexity.ts'
import { asDirection } from './direction.ts'
import type { QueueOperation } from './queue.ts'

/** Outcome of reading one M2 response. */
export type ParsedDecision =
  | { ok: true; decision: PlanningDecision }
  | { ok: false; reason: string }

/**
 * Find the first balanced top-level JSON object in free-form model text.
 * @param text - model output, possibly wrapped in a code fence.
 * @returns the JSON substring, or undefined.
 */
export function extractJsonObject(text: string): string | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return undefined
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * Read a list of non-empty strings from several accepted key spellings.
 * @param record - untrusted chapter object.
 * @param keys - accepted key names, in priority order.
 * @returns the cleaned list, empty when nothing usable was found.
 */
function asStringList(record: Record<string, unknown>, keys: readonly string[]): string[] {
  for (const key of keys) {
    const raw = record[key]
    if (raw === undefined || raw === null) continue
    const list = Array.isArray(raw) ? raw : [raw]
    const cleaned = list
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(item => item !== '')
    if (cleaned.length > 0) return cleaned
  }
  return []
}

/**
 * Read one free-form relation string from several accepted key spellings.
 * @param record - untrusted chapter object.
 * @param keys - accepted key names, in priority order.
 * @returns the trimmed text, or ''.
 */
function asStringField(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/**
 * Parse the V2.0 §6.2 execution contract from a chapter object.
 *
 * Every field is optional so a legacy planner reply still parses; when nothing
 * blueprint-shaped is present this returns `undefined` and the prompt section
 * keeps its two-line form rather than rendering empty headings.
 * @param record - untrusted chapter object.
 * @returns the blueprint, or undefined when the reply carried none.
 */
export function asBlueprint(record: Record<string, unknown>): ChapterBlueprint | undefined {
  const source = (record.blueprint !== null && typeof record.blueprint === 'object')
    ? record.blueprint as Record<string, unknown>
    : record
  const blueprint: ChapterBlueprint = {
    questions: asStringList(source, ['questions', 'questions_to_answer']),
    dimensions: asStringList(source, ['analysis_dimensions', 'dimensions', 'required_analysis_dimensions']),
    research: asStringList(source, ['research_requirements', 'research', 'evidence_needed']),
    required: asStringList(source, ['required_content', 'required']),
    expected: asStringList(source, ['expected_findings', 'expected']),
    avoid: asStringList(source, ['avoid', 'content_to_avoid', 'must_avoid']),
    completion: asStringList(source, ['completion_criteria', 'done_when', 'completion']),
    previous: asStringField(source, ['relationship_to_previous_chapters', 'relationship_previous', 'previous']),
    next: asStringField(source, ['relationship_to_future_chapters', 'relationship_next', 'next']),
  }
  const hasContent = blueprint.questions.length > 0
    || blueprint.dimensions.length > 0
    || blueprint.research.length > 0
    || blueprint.required.length > 0
    || blueprint.expected.length > 0
    || blueprint.avoid.length > 0
    || blueprint.completion.length > 0
    || blueprint.previous !== ''
    || blueprint.next !== ''
  return hasContent ? blueprint : undefined
}

function asGate(value: unknown, fallback: GateState): GateState {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return upper === 'OPEN' || upper === 'HOLD' || upper === 'FALLBACK' || upper === 'FINAL'
    ? upper
    : fallback
}

/**
 * Normalize one untrusted chapter object.
 * @param raw - untrusted value.
 * @param index - position, used for a generated id.
 * @param version - current plan version.
 * @returns the chapter, or undefined when it has no usable content.
 */
export function asChapter(raw: unknown, index: number, version: number): Chapter | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const title = asString(record.title ?? record.name).trim()
  const objective = asString(record.objective ?? record.task ?? record.goal).trim()
  const id = asString(record.stage_id ?? record.id ?? record.chapter_id ?? record.task_id).trim()
  if (title === '' && objective === '' && id === '') return undefined
  const nestedBlueprint = record.blueprint !== null && typeof record.blueprint === 'object' ? asBlueprint(record.blueprint) : undefined
  const blueprint = asBlueprint(record) ?? nestedBlueprint
  const completionRaw = (record.completion !== null && typeof record.completion === 'object' && !Array.isArray(record.completion))
    ? record.completion as Record<string, unknown>
    : undefined
  const completionStatus = asString(completionRaw?.status).trim().toLowerCase()
  const completion = completionRaw === undefined
    ? undefined
    : {
        status: (['satisfied', 'missing', 'error', 'optional', 'unavailable'].includes(completionStatus)
          ? completionStatus
          : 'missing') as TaskCompletion['status'],
        missing: asStringList(completionRaw, ['missing', 'missing_objectives', 'unmet']),
        note: asString(completionRaw.note ?? completionRaw.reason).trim(),
      }
  const phase = asString(record.phase ?? record.phase_id ?? record.parent_phase).trim()
  const dependencies = asStringList(record, ['dependencies', 'depends_on', 'requires', 'needs'])
  const framework = asStringList(record, ['framework', 'analysis_framework', 'research_framework'])
  const inputs = asStringList(record, ['inputs', 'established_findings', 'available_findings'])
  const expectedOutput = asString(record.expected_output ?? record.expectedOutput ?? record.deliverable).trim()
  const scope = asStringList(record, ['scope', 'scope_boundaries'])
  const exclusions = asStringList(record, ['exclusions', 'out_of_scope', 'not_here'])
  const covers = asStringList(record, ['covers', 'satisfies', 'phase_outcomes', 'covers_outcomes'])
  const premise = asString(record.premise ?? record.builds_on_decision ?? record.based_on).trim()
  const adds = asString(record.adds ?? record.new_judgment ?? record.adds_judgment).trim()
  const supplementFor = asString(record.supplement_for ?? record.supplementFor).trim()
  const sectionTitle = asString(record.section_title ?? record.sectionTitle).trim()
  const headingRaw = record.heading_plan ?? record.headingPlan
  // Optional legacy display metadata cannot reject an otherwise valid task.
  const headingPlan = Array.isArray(headingRaw) && headingRaw.length <= 24 && headingRaw.every(item =>
    item !== null && typeof item === 'object' && [2, 3, 4].includes(item.level)
    && typeof item.title === 'string' && item.title.trim() !== '' && item.title.length <= 120 && !/[\r\n]/u.test(item.title))
    ? headingRaw.map(item => ({ level: item.level, title: item.title.trim() })) as Chapter['headingPlan'] : undefined
  const sectionIntent = asString(record.section_intent ?? record.sectionIntent).trim()
  const transitionIntent = asString(record.transition_intent ?? record.transitionIntent).trim()
  const presentationRaw = asString(record.presentation_mode ?? record.presentationMode).trim().toLowerCase()
  const operationDirections: Record<string, string> = { GATHER: 'DIVERGE', GENERATE: 'DIVERGE', EXTRACT: 'EXTRACT', EVALUATE: 'CONVERGE', SYNTHESIZE: 'FINALIZE' }
  const directionRaw = asString(record.direction ?? record.cognitive_direction ?? operationDirections[asString(record.strategy).toUpperCase()]).trim()
  const direction = directionRaw === '' ? undefined : asDirection(directionRaw, 'CONVERGE')
  const presentationMode: Chapter['presentationMode'] = presentationRaw === 'new-section' || presentationRaw === 'new_section'
    ? 'new-section'
    : presentationRaw === 'sub-section' || presentationRaw === 'sub_section'
      ? 'sub-section'
      : presentationRaw === 'continue'
        ? 'continue'
        : undefined
  const fieldAliases: Record<string, string[]> = {
    title: ['title', 'name'], objective: ['objective', 'task', 'goal'], strategy: ['strategy'], status: ['status'],
    phase: ['phase', 'phase_id', 'parent_phase'], dependencies: ['dependencies', 'depends_on', 'requires', 'needs'],
    framework: ['framework', 'analysis_framework', 'research_framework'], inputs: ['inputs', 'established_findings', 'available_findings'],
    expectedOutput: ['expected_output', 'expectedOutput', 'deliverable'], scope: ['scope', 'scope_boundaries'], exclusions: ['exclusions', 'out_of_scope', 'not_here'],
    direction: ['direction', 'cognitive_direction'], covers: ['covers', 'satisfies', 'phase_outcomes'],
    premise: ['premise', 'builds_on_decision', 'based_on'], adds: ['adds', 'new_judgment', 'adds_judgment'],
    supplementFor: ['supplement_for', 'supplementFor'],
    evidenceIndependent: ['evidence_independent'], sectionTitle: ['section_title', 'sectionTitle'],
    sectionIntent: ['section_intent', 'sectionIntent'], transitionIntent: ['transition_intent', 'transitionIntent'],
    presentationMode: ['presentation_mode', 'presentationMode'], blueprint: ['blueprint', 'questions', 'questions_to_answer', 'research', 'research_requirements', 'evidence_needed', 'analysis_dimensions', 'dimensions', 'required_content', 'required', 'expected_findings', 'expected', 'avoid', 'completion_criteria', 'done_when'],
  }
  const updateFields = Object.entries(fieldAliases).filter(([, names]) => names.some(name => Object.hasOwn(record, name))).map(([field]) => field)
  if (updateFields.includes('strategy') && operationDirections[asString(record.strategy).toUpperCase()] !== undefined && !updateFields.includes('direction')) updateFields.push('direction')
  if (headingPlan !== undefined) updateFields.push('headingPlan')
  if (updateFields.includes('blueprint')) updateFields.push('blueprintFrom')
  return {
    updateFields,
    id: id !== '' ? id : `C${index + 1}`,
    title: title !== '' ? title : objective.slice(0, 60),
    objective: objective !== '' ? objective : title,
    strategy: asStrategy(record.strategy),
    status: asStatus(record.status, 'TENTATIVE'),
    origin: version,
    ...record.evidence_independent === true ? { evidenceIndependent: true } : {},
    ...phase === '' ? {} : { phase },
    ...dependencies.length === 0 ? {} : { dependencies },
    ...framework.length === 0 ? {} : { framework },
    ...inputs.length === 0 ? {} : { inputs },
    ...expectedOutput === '' ? {} : { expectedOutput },
    ...scope.length === 0 ? {} : { scope },
    ...exclusions.length === 0 ? {} : { exclusions },
    ...covers.length === 0 ? {} : { covers },
    ...premise === '' ? {} : { premise },
    ...adds === '' ? {} : { adds },
    ...supplementFor === '' ? {} : { supplementFor },
    ...sectionTitle === '' ? {} : { sectionTitle },
    ...headingPlan === undefined ? {} : { headingPlan },
    ...sectionIntent === '' ? {} : { sectionIntent },
    ...transitionIntent === '' ? {} : { transitionIntent },
    ...presentationMode === undefined ? {} : { presentationMode },
    ...direction === undefined ? {} : { direction },
    ...completion === undefined ? {} : { completion },
    ...blueprint === undefined ? {} : { blueprint, blueprintFrom: 'planner' as const },
  }
}

/**
 * Convert one raw chapter list into validated chapters.
 * @param raw - untrusted value.
 * @param version - plan version the chapters belong to.
 * @returns validated chapters in order.
 */
export function asChapters(raw: unknown, version: number): Chapter[] {
  if (!Array.isArray(raw)) return []
  const chapters: Chapter[] = []
  for (const [index, entry] of raw.entries()) {
    const chapter = asChapter(entry, index, version)
    if (chapter !== undefined) chapters.push(chapter)
  }
  return chapters
}

/**
 * Parse and validate one M2 response.
 * @param text - raw model text.
 * @param version - the plan version the request carried.
 * @returns a validated decision or a failure reason.
 */
export function parseDecision(text: string, version: number): ParsedDecision {
  const json = extractJsonObject(text)
  if (json === undefined) return { ok: false, reason: 'no JSON object in planner output' }
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    return { ok: false, reason: `invalid JSON: ${String((error as Error).message ?? error)}` }
  }
  if (parsed === null || typeof parsed !== 'object') return { ok: false, reason: 'planner output is not an object' }
  const record = parsed as Record<string, unknown>
  const rawTasks = record.chapters ?? record.tasks ?? record.future_stages ?? record.future_chapters ?? record.stages
  const allowedStrategies = new Set(['RESEARCH', 'EXPLORE', 'ANALYZE', 'DEEPEN', 'SUMMARIZE', 'CHALLENGE', 'CONVERGE', 'VERIFY', 'REVIEW', 'FINALIZE', 'UNDERSTAND', 'GATHER', 'GENERATE', 'EVALUATE', 'SYNTHESIZE', 'EXTRACT'])
  const strategyTasks = [...(Array.isArray(rawTasks) ? rawTasks : []), ...(Array.isArray(record.operations) ? record.operations.filter(op => op?.op === 'INSERT').map(op => op.task) : [])]
  for (const task of strategyTasks) if (typeof task?.strategy === 'string' && !allowedStrategies.has(task.strategy.trim().toUpperCase())) {
    return { ok: false, reason: `unsupported strategy ${task.strategy}; use a declared strategy or supported cognitive-operation alias` }
  }
  const chapters = asChapters(record.chapters ?? record.tasks ?? record.future_stages ?? record.future_chapters ?? record.stages, version)
  const declared: DecisionKind = asDecision(record.decision)
  const final = record.final === true
    || record.ready_to_finalize === true
    || declared === 'FINAL'
    || asGate(record.planning_gate ?? record.gate, 'OPEN') === 'FINAL'
  // A FINAL decision never carries more work; anything else may.
  const gate: GateState = final ? 'FINAL' : asGate(record.planning_gate ?? record.gate, 'OPEN')
  const next = asString(
    record.next_stage_id
    ?? record.next_chapter_id
    ?? (record.execution_instruction !== null && typeof record.execution_instruction === 'object'
      ? (record.execution_instruction as Record<string, unknown>).stage_id
      : undefined),
  ).trim()
  const instruction = record.execution_instruction
  if (instruction !== null && typeof instruction === 'object' && chapters.length === 0) {
    const objective = asString((instruction as Record<string, unknown>).objective).trim()
    if (objective !== '') {
      chapters.push({
        id: next !== '' ? next : `C${chapters.length + 1}`,
        title: asString((instruction as Record<string, unknown>).title).trim() || objective.slice(0, 60),
        objective,
        strategy: asStrategy((instruction as Record<string, unknown>).strategy),
        status: 'COMMITTED',
        origin: version,
      })
    }
  }
  // A `local_blueprint` describes the chapter that should run next. When the
  // planner sends a blueprint without a chapter list, the blueprint *is* the
  // chapter: its objective, title and contract all come from there.
  const blueprintRaw = record.local_blueprint ?? record.localBlueprint
  if (blueprintRaw !== null && typeof blueprintRaw === 'object') {
    const blueprintRecord = blueprintRaw as Record<string, unknown>
    const blueprintId = asString(blueprintRecord.chapter_id ?? blueprintRecord.id).trim()
    const existing = blueprintId === '' ? -1 : chapters.findIndex(chapter => chapter.id === blueprintId)
    const parsedBlueprint = asBlueprint(blueprintRecord)
    if (existing >= 0) {
      if (parsedBlueprint !== undefined) chapters[existing] = { ...chapters[existing], blueprint: parsedBlueprint, blueprintFrom: 'planner' } as Chapter
    } else if (chapters.length === 0 && parsedBlueprint !== undefined) {
      const objective = asString(blueprintRecord.objective).trim()
      const title = asString(blueprintRecord.title).trim()
      if (objective !== '' || title !== '') {
        chapters.push({
          id: blueprintId !== '' ? blueprintId : (next !== '' ? next : 'C1'),
          title: title !== '' ? title : objective.slice(0, 60),
          objective: objective !== '' ? objective : title,
          strategy: asStrategy(blueprintRecord.strategy),
          status: asStatus(blueprintRecord.status, 'COMMITTED'),
          origin: version,
          blueprint: parsedBlueprint,
        })
      }
    }
  }
  const globalPlan = asGlobalPlan(record.global_plan ?? record.globalPlan, version)
  const activationRecord = (record.activation !== null && typeof record.activation === 'object')
    ? record.activation as Record<string, unknown>
    : undefined
  const declaredModeRaw = asString(
    activationRecord === undefined ? record.mode : (activationRecord.mode ?? record.mode),
  ).trim().toUpperCase()
  const declaredMode = declaredModeRaw === 'DIRECT' || declaredModeRaw === 'ASSISTED' || declaredModeRaw === 'FULL'
    ? declaredModeRaw
    : undefined
  const planningLevelRaw = activationRecord === undefined
    ? record.planning_level ?? record.planningLevel
    : (activationRecord.planning_level ?? activationRecord.planningLevel)
  const fallbackLevel: PlanningLevel = declaredMode === undefined ? 'L2' : levelForMode(declaredMode)
  const planningLevel = asPlanningLevel(planningLevelRaw, fallbackLevel)
  const candidates = asCandidates(record.candidates)
  const editorial = asFindings(record.editorial)
  const replanTrigger = asTrigger(record.replan_trigger ?? record.replanTrigger ?? record.trigger)
  const rollbackChapterId = asString(record.rollback_chapter_id ?? record.rollbackChapterId).trim()
  // A decision can name the plan version it was reasoning about. When it names
  // an older one, the runtime must not apply it over a plan that moved on.
  const basedOnRaw = record.base_plan_version ?? record.plan_version ?? record.based_on_version
  const basedOn = typeof basedOnRaw === 'number' && Number.isFinite(basedOnRaw) ? basedOnRaw : undefined
  const lockChapterIds = Array.isArray(record.lock_chapters ?? record.locked_chapters ?? record.lock)
    ? (record.lock_chapters ?? record.locked_chapters ?? record.lock as unknown[])
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(value => value !== '')
    : []
  const strategicPlan = asStrategicPlan(record.strategic_plan ?? record.strategicPlan, version, planningLevel)
  const complexity = asComplexityOverride(record.complexity ?? record.activation_complexity)
  const remainingComplexity = asRemainingOverride(record.remaining_complexity ?? record.remainingComplexity)
  const reopenRaw = (record.reopen ?? record.reopening) as Record<string, unknown> | undefined
  const reopen = reopenRaw !== null && typeof reopenRaw === 'object'
    ? {
        issue: asString(reopenRaw.issue ?? reopenRaw.question).trim(),
        evidence: asString(reopenRaw.evidence ?? reopenRaw.new_evidence).trim(),
        scope: asString(reopenRaw.scope).trim(),
        expectedContribution: asString(reopenRaw.expected_contribution ?? reopenRaw.expected).trim(),
        completion: asString(reopenRaw.completion ?? reopenRaw.done_when).trim(),
        budget: typeof reopenRaw.budget === 'number' && Number.isFinite(reopenRaw.budget) ? reopenRaw.budget : 1,
      }
    : undefined
  const evidenceRaw = asString(record.evidence_requirement ?? record.evidenceRequirement).trim().toLowerCase()
  const evidenceRequirement: 'none' | 'external' | 'verify' | undefined = evidenceRaw === 'none' || evidenceRaw === 'external' || evidenceRaw === 'verify'
    ? evidenceRaw as 'none' | 'external' | 'verify'
    : undefined
  const requiredObjectives = Array.isArray(record.required_objectives ?? record.objectives)
    ? (record.required_objectives ?? record.objectives as unknown[])
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(value => value !== '')
    : []
  const parseCompletion = (candidate: unknown): TaskCompletion | undefined => {
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined
    const completionRaw = candidate as Record<string, unknown>
    const completionStatusRaw = asString(completionRaw.status).trim().toLowerCase()
    if (!['satisfied', 'missing', 'error', 'optional', 'unavailable'].includes(completionStatusRaw)) return undefined
    return {
      ...asString(completionRaw.task_id ?? completionRaw.taskId).trim() === '' ? {} : { taskId: asString(completionRaw.task_id ?? completionRaw.taskId).trim() },
      ...typeof (completionRaw.output_revision ?? completionRaw.revision) === 'number' ? { revision: Number(completionRaw.output_revision ?? completionRaw.revision) } : {},
      status: completionStatusRaw as TaskCompletion['status'],
      missing: asStringList(completionRaw, ['missing', 'missing_objectives', 'unmet']),
      note: asString(completionRaw.note ?? completionRaw.reason).trim(),
      satisfiedObjectives: asStringList(completionRaw, ['satisfied_objectives', 'covered_objectives']),
    }
  }
  const completion = parseCompletion(record.completion)
  const completionsRaw = record.completions ?? record.completion_assessments
  const completions = Array.isArray(completionsRaw)
    ? completionsRaw.map(parseCompletion).filter((entry): entry is TaskCompletion => entry !== undefined).slice(0, 6)
    : undefined
  // Explicit, executable search requests. A long gap description belongs in  // Explicit, executable search requests. A long gap description belongs in
  // cognitive_state.searches (read as a need), not here: these become real
  // queries, so the runtime validates length again before execution.
  const searchRequestsRaw = record.search_requests ?? record.searchRequests ?? record.web_searches
  const searchRequests = Array.isArray(searchRequestsRaw)
    ? searchRequestsRaw.map((entry, index) => {
        const item = typeof entry === 'string' ? { query: entry } : entry
        if (item === null || typeof item !== 'object') return undefined
        const object = item as Record<string, unknown>
        const query = asString(object.query ?? object.q ?? object.text).trim()
        if (query === '') return undefined
        return {
          id: `sreq-${index + 1}`,
          query,
          ...asString(object.task_id ?? object.taskId ?? object.for_task).trim() === '' ? {}
            : { taskId: asString(object.task_id ?? object.taskId ?? object.for_task).trim() },
          ...asString(object.purpose ?? object.reason ?? object.why).trim() === '' ? {}
            : { purpose: asString(object.purpose ?? object.reason ?? object.why).trim() },
        }
      }).filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    : []
  const operations: QueueOperation[] = []
  const rawOperations = record.operations ?? record.queue_operations
  if (Array.isArray(rawOperations)) {
    for (const entry of rawOperations) {
      if (entry === null || typeof entry !== 'object') continue
      const operation = entry as Record<string, unknown>
      const name = asString(operation.op ?? operation.operation ?? operation.action).trim().toUpperCase()
      if (name === 'INSERT') {
        const task = asChapter(operation.task ?? operation.chapter, chapters.length, version)
        if (task !== undefined) {
          operations.push({ op: 'INSERT', task: { ...task, status: asStatus(task.status, 'COMMITTED') }, afterId: asString(operation.after_id ?? operation.afterId).trim() || undefined })
        }
        continue
      }
      const taskId = asString(operation.task_id ?? operation.taskId ?? operation.id ?? operation.chapter_id).trim()
      if (taskId === '') continue
      if (name === 'APPROVE' || name === 'LOCK' || name === 'UNLOCK' || name === 'REMOVE' || name === 'INVALIDATE' || name === 'KEEP' || name === 'CONVERGE' || name === 'FINALIZE') {
        operations.push({ op: name, taskId })
      }
    }
  }
  const focusedPhase = asString(record.focus_phase ?? record.current_phase ?? record.phase).trim()
  return {
    ok: true,
    decision: {
      kind: declared,
      historyRequests: Array.isArray(record.history_requests) ? [...new Set(record.history_requests.filter((id: unknown) => typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id))).map(String))] : undefined,
      historyDetailOffset: Number.isSafeInteger(record.history_detail_offset) && Number(record.history_detail_offset) >= 0 ? Number(record.history_detail_offset) : undefined,
      historyOffset: Number.isSafeInteger(record.history_offset) && Number(record.history_offset) >= 0 ? Number(record.history_offset) : undefined,
      taskUpdate: record.task_update === 'replace' ? 'replace' : 'upsert',
      reason: asString(record.reason).trim(),
      ...chapters.length === 0 ? {} : { chapters },
      ...next === '' ? {} : { nextChapterId: next },
      gate,
      final,
      raw: text,
      ...globalPlan === undefined ? {} : { globalPlan },
      planningLevel,
      ...strategicPlan === undefined ? {} : { strategicPlan },
      ...complexity === undefined ? {} : { complexity },
      ...remainingComplexity === undefined ? {} : { remainingComplexity },
      ...reopen === undefined || reopen.issue === '' ? {} : { reopen },
      ...requiredObjectives.length === 0 ? {} : { requiredObjectives },
      ...evidenceRequirement === undefined ? {} : { evidenceRequirement },
      ...completion === undefined ? {} : { completion },
      ...completions === undefined || completions.length === 0 ? {} : { completions },
      ...searchRequests.length === 0 ? {} : { searchRequests },
      ...operations.length === 0 ? {} : { operations },
      ...focusedPhase === '' ? {} : { focusedPhase },
      ...record.cognitive_state === undefined && record.shared_state === undefined
        ? {} : { sharedState: record.cognitive_state ?? record.shared_state },
      ...declaredMode === undefined ? {} : { mode: declaredMode },
      ...candidates.length === 0 ? {} : { candidates },
      ...editorial.conflicts.length + editorial.repetitions.length + editorial.unintegrated.length === 0
        ? {} : { editorial },
      ...replanTrigger === undefined ? {} : { replanTrigger },
      ...rollbackChapterId === '' ? {} : { rollbackChapterId },
      ...basedOn === undefined ? {} : { basedOn },
      ...lockChapterIds.length === 0 ? {} : { lockChapterIds },
      cognition: {
        thinking: record.thinking ?? record.thought ?? record.analysis,
        hypotheses: record.hypotheses,
        directions: record.directions ?? record.paths ?? record.options,
        search: record.search ?? record.searches ?? record.evidence,
        review: record.review ?? record.reviews ?? record.recheck,
      },
    },
  }
}
