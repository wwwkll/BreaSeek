/** Structured planning protocol: parsing, validation, and decision coercion. */
import { asDecision, asStatus, asStrategy, coerceStrategy, asExpressionIntent, asGlobalStage, asDivergenceReview } from './plan.ts'
import type { Chapter, ChapterBlueprint, ChapterNormalizationNote, DecisionKind, GateState, PlanningDecision, TaskCompletion } from './plan.ts'
import { asGlobalPlan, asPlanningLevel, levelForMode } from './globalplan.ts'
import type { PlanningLevel } from './globalplan.ts'
import { asCandidates } from './candidates.ts'
import { asFindings } from './editorial.ts'
import { asTrigger } from './rollback.ts'
import { asStrategicPlan } from './strategic.ts'
import { asComplexityOverride, asRemainingOverride } from './complexity.ts'
import { coerceDirection, isDeliveryDirectionWord } from './direction.ts'
import type { CognitiveDirection } from './direction.ts'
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
  // A strategy alias such as EVALUATE still names a cognitive move even when
  // `direction` is omitted; the derived move is used for the parsed task but is
  // never registered as an explicit patch field (see updateFields below).
  const operationDirections: Record<string, string> = { GATHER: 'DIVERGE', GENERATE: 'DIVERGE', EXTRACT: 'EXTRACT', EVALUATE: 'CONVERGE', SYNTHESIZE: 'FINALIZE' }
  const rawStrategyName = asString(record.strategy).trim().toUpperCase()
  const strategyDirection = operationDirections[rawStrategyName] ?? (coerceStrategy(record.strategy) === 'FINALIZE' ? 'FINALIZE' : undefined)
  const explicitDirectionRaw = asString(record.direction ?? record.cognitive_direction).trim()
  const expressionIntentRaw = asString(record.expression_intent ?? record.expressionIntent ?? record.expression).trim()
  // Parser corrections are recorded, never silently swallowed (handoff §3.1):
  // a `direction: "DELIVERY"` is an expression intent, and an unusable enum
  // value is dropped so it cannot overwrite a valid historical value.
  const normalization: ChapterNormalizationNote[] = []
  let direction: CognitiveDirection | undefined
  let directionProvided = false
  if (explicitDirectionRaw === '') {
    direction = strategyDirection === undefined ? undefined : coerceDirection(strategyDirection)
  } else if (isDeliveryDirectionWord(explicitDirectionRaw)) {
    direction = strategyDirection === undefined ? 'CONVERGE' : (coerceDirection(strategyDirection) ?? 'CONVERGE')
    directionProvided = true
    normalization.push({ field: 'direction', from: explicitDirectionRaw, to: direction, reason: 'direction-delivery' })
  } else {
    const coerced = coerceDirection(explicitDirectionRaw)
    if (coerced === undefined) normalization.push({ field: 'direction', from: explicitDirectionRaw, reason: 'illegal-direction' })
    else { direction = coerced; directionProvided = true }
  }
  let expressionIntent = asExpressionIntent(expressionIntentRaw === '' ? undefined : expressionIntentRaw)
  let expressionIntentProvided = expressionIntent !== undefined
  if (expressionIntentRaw !== '' && expressionIntent === undefined) {
    normalization.push({ field: 'expressionIntent', from: expressionIntentRaw, reason: 'unknown-expression-intent' })
  }
  // Recover the delivery intent the planner put in the wrong field. This is
  // the one case where an omitted expression_intent is filled in, and it is
  // recorded so planning feedback can show the repair.
  if (directionProvided && isDeliveryDirectionWord(explicitDirectionRaw) && expressionIntent === undefined) {
    expressionIntent = 'DELIVERY'
    expressionIntentProvided = true
    normalization.push({ field: 'expressionIntent', from: '(omitted)', to: 'DELIVERY', reason: 'direction-delivery' })
  }
  const presentationMode: Chapter['presentationMode'] = presentationRaw === 'new-section' || presentationRaw === 'new_section'
    ? 'new-section'
    : presentationRaw === 'sub-section' || presentationRaw === 'sub_section'
      ? 'sub-section'
      : presentationRaw === 'continue'
        ? 'continue'
        : undefined
  // Field presence means "actually assigned a usable value", not "the key was
  // in the JSON". Registering an empty/misspelled enum let a partial update
  // erase a valid historical value on the merged task.
  const has = (...keys: string[]): boolean => keys.some(key => Object.hasOwn(record, key))
  const rawTitle = asString(record.title ?? record.name).trim()
  const rawObjective = asString(record.objective ?? record.task ?? record.goal).trim()
  const updateFields: string[] = []
  const assign = (field: string, applied: boolean): void => { if (applied) updateFields.push(field) }
  assign('title', rawTitle !== '')
  assign('objective', rawObjective !== '')
  assign('strategy', coerceStrategy(record.strategy) !== undefined)
  assign('status', ['COMMITTED', 'TENTATIVE', 'LOCKED', 'RUNNING', 'COMPLETED', 'CANCELLED'].includes(asString(record.status).trim().toUpperCase()))
  assign('phase', phase !== '')
  assign('dependencies', has('dependencies', 'depends_on', 'requires', 'needs'))
  assign('framework', has('framework', 'analysis_framework', 'research_framework'))
  assign('inputs', has('inputs', 'established_findings', 'available_findings'))
  assign('expectedOutput', expectedOutput !== '')
  assign('scope', has('scope', 'scope_boundaries'))
  assign('exclusions', has('exclusions', 'out_of_scope', 'not_here'))
  assign('covers', has('covers', 'satisfies', 'phase_outcomes', 'covers_outcomes'))
  assign('premise', premise !== '')
  assign('adds', adds !== '')
  assign('supplementFor', supplementFor !== '')
  assign('evidenceIndependent', record.evidence_independent === true)
  assign('sectionTitle', sectionTitle !== '')
  assign('sectionIntent', sectionIntent !== '')
  assign('transitionIntent', transitionIntent !== '')
  assign('presentationMode', presentationMode !== undefined)
  assign('direction', directionProvided)
  assign('expressionIntent', expressionIntentProvided)
  if (headingPlan !== undefined) updateFields.push('headingPlan')
  if (blueprint !== undefined) { updateFields.push('blueprint'); updateFields.push('blueprintFrom') }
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
    ...dependencies.length === 0 && !updateFields.includes('dependencies') ? {} : { dependencies },
    ...framework.length === 0 && !updateFields.includes('framework') ? {} : { framework },
    ...inputs.length === 0 && !updateFields.includes('inputs') ? {} : { inputs },
    ...expectedOutput === '' ? {} : { expectedOutput },
    ...scope.length === 0 && !updateFields.includes('scope') ? {} : { scope },
    ...exclusions.length === 0 && !updateFields.includes('exclusions') ? {} : { exclusions },
    ...covers.length === 0 && !updateFields.includes('covers') ? {} : { covers },
    ...premise === '' ? {} : { premise },
    ...adds === '' ? {} : { adds },
    ...supplementFor === '' ? {} : { supplementFor },
    ...sectionTitle === '' ? {} : { sectionTitle },
    ...headingPlan === undefined ? {} : { headingPlan },
    ...sectionIntent === '' ? {} : { sectionIntent },
    ...transitionIntent === '' ? {} : { transitionIntent },
    ...presentationMode === undefined ? {} : { presentationMode },
    ...direction === undefined ? {} : { direction },
    ...expressionIntent === undefined ? {} : { expressionIntent },
    ...normalization.length === 0 ? {} : { normalization },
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
 * Detect an explicit contradiction between the two reader-facing planning
 * fields on one task.
 *
 * `direction` says what research move the task makes; `expression_intent` says
 * what the reader gets. Most pairs are compatible (a CONVERGE task may deliver),
 * so only unambiguous contradictions are rejected here, with a precise reason
 * instead of silently guessing which field the planner meant (handoff §3.1).
 * @param task - untrusted task object.
 * @returns a precise conflict description, or undefined when the pair is usable.
 */
function expressionIntentConflict(task: Record<string, unknown>): string | undefined {
  const directionRaw = asString(task.direction ?? task.cognitive_direction).trim()
  const intent = asExpressionIntent(task.expression_intent ?? task.expressionIntent ?? task.expression)
  if (directionRaw === '' || intent === undefined) return undefined
  const direction = isDeliveryDirectionWord(directionRaw) ? 'DELIVERY' : coerceDirection(directionRaw)
  if (direction === undefined) return undefined
  if (direction === 'FINALIZE' && intent !== 'DELIVERY') {
    return `direction FINALIZE conflicts with expression_intent ${intent}; FINALIZE means the reader gets DELIVERY. Set expression_intent DELIVERY, or use direction CONVERGE with expression_intent ${intent}`
  }
  if (direction === 'DELIVERY' && intent !== 'DELIVERY') {
    return `direction DELIVERY conflicts with expression_intent ${intent}; DELIVERY belongs in expression_intent, not direction. Set expression_intent DELIVERY, or use a legal direction DIVERGE|EXTRACT|CONVERGE|FINALIZE`
  }
  if ((direction === 'DIVERGE' || direction === 'EXTRACT') && intent === 'DELIVERY') {
    return `direction ${direction} conflicts with expression_intent DELIVERY; a delivery part follows convergence. Use direction CONVERGE or FINALIZE for DELIVERY, or set expression_intent FINDING|ANALYSIS while still diverging`
  }
  return undefined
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
  const taskLabel = (task: unknown, index: number): string => {
    if (task === null || typeof task !== 'object') return `#${index + 1}`
    const label = asString((task as Record<string, unknown>).id ?? (task as Record<string, unknown>).task_id
      ?? (task as Record<string, unknown>).chapter_id ?? (task as Record<string, unknown>).stage_id).trim()
    return label === '' ? `#${index + 1}` : label
  }
  for (const [index, task] of strategyTasks.entries()) {
    if (task === null || typeof task !== 'object') continue
    if (typeof task.strategy === 'string' && !allowedStrategies.has(task.strategy.trim().toUpperCase())) {
      return { ok: false, reason: `unsupported strategy ${task.strategy}; use a declared strategy or supported cognitive-operation alias` }
    }
    const conflict = expressionIntentConflict(task as Record<string, unknown>)
    if (conflict !== undefined) return { ok: false, reason: `task ${taskLabel(task, index)}: ${conflict}` }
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
  const globalStage = asGlobalStage(record.global_stage ?? record.globalStage)
  const divergenceRaw = record.divergence_review ?? record.divergenceReview
  const divergenceParsed = asDivergenceReview(divergenceRaw)
  if (!divergenceParsed.ok) return { ok: false, reason: divergenceParsed.reason }
  // Optional single-point review request: only an explicit `true` travels;
  // absent or any other value leaves the contract exactly as before.
  const requestReviewRaw = record.request_review ?? record.requestReview
  const requestReview = requestReviewRaw === true ? true : undefined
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
      ...globalStage === undefined ? {} : { globalStage },
      ...divergenceParsed.review === undefined ? {} : { divergenceReview: divergenceParsed.review },
      ...requestReview === undefined ? {} : { requestReview },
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
