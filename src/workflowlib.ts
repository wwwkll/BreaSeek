/**
 * Workflow library (V2.0 PART 4).
 *
 * Eight reusable templates and five cognitive operations. These are *data*, not
 * agents: the planner picks and composes them, and the orchestrator never runs
 * one directly. Keeping them declarative means a new template is a table entry,
 * not a new code path.
 *
 * Nothing here forces M2 to use every template. It is a menu with completion
 * criteria attached, so "how do I know this stage is done" has an answer that
 * does not depend on the model's mood.
 */
import type { StrategyName } from './config.ts'

/** The five cognitive operations a workflow is built from (V2.0 §4.3). */
export type CognitiveOperation = 'UNDERSTAND' | 'GATHER' | 'GENERATE' | 'EVALUATE' | 'SYNTHESIZE'

/** One reusable workflow template. */
export interface WorkflowTemplate {
  id: string
  name: string
  /** Typical questions this workflow suits. */
  suits: string
  /** Ordered operations. */
  path: readonly CognitiveOperation[]
  /** Stage strategies that map onto this workflow's operations. */
  strategies: readonly StrategyName[]
  /** What must be true for the workflow to be complete. */
  completion: readonly string[]
  /** What makes it fail or stall. */
  failure: readonly string[]
}

/** The eight base workflows (V2.0 §4.2). */
export const WORKFLOW_LIBRARY: readonly WorkflowTemplate[] = [
  {
    id: 'WF-01',
    name: 'DIRECT ANSWER',
    suits: 'simple facts, definitions, one-hop knowledge',
    path: ['UNDERSTAND', 'SYNTHESIZE'],
    strategies: ['ANALYZE'],
    completion: ['the core question is answered directly', 'no unnecessary expansion'],
    failure: ['the answer needs evidence that was never gathered'],
  },
  {
    id: 'WF-02',
    name: 'RESEARCH',
    suits: 'gathering and verifying facts before judging',
    path: ['UNDERSTAND', 'GATHER', 'EVALUATE', 'SYNTHESIZE'],
    strategies: ['RESEARCH', 'VERIFY', 'ANALYZE'],
    completion: ['key questions have supporting information', 'sources are distinguished from assumptions'],
    failure: ['the answer lists results without a judgement'],
  },
  {
    id: 'WF-03',
    name: 'EXPLANATION',
    suits: 'mechanisms, concepts, why something happens',
    path: ['UNDERSTAND', 'GENERATE', 'EVALUATE', 'SYNTHESIZE'],
    strategies: ['ANALYZE', 'DEEPEN', 'SUMMARIZE'],
    completion: ['the mechanism is explained, not just described', 'limits or disputes are stated'],
    failure: ['the answer restates definitions without a mechanism'],
  },
  {
    id: 'WF-04',
    name: 'DIAGNOSIS',
    suits: 'failures, symptoms, root-cause work',
    path: ['UNDERSTAND', 'GATHER', 'GENERATE', 'EVALUATE', 'SYNTHESIZE'],
    strategies: ['RESEARCH', 'ANALYZE', 'VERIFY', 'CHALLENGE'],
    completion: ['symptoms are separated from causes', 'causes carry a verification method', 'the fix targets the cause'],
    failure: ['a list of possibilities with no priority or test'],
  },
  {
    id: 'WF-05',
    name: 'DESIGN',
    suits: 'systems, architectures, products, plans',
    path: ['UNDERSTAND', 'GATHER', 'GENERATE', 'EVALUATE', 'SYNTHESIZE'],
    strategies: ['EXPLORE', 'ANALYZE', 'DEEPEN', 'VERIFY', 'CONVERGE'],
    completion: ['each requirement has a corresponding design', 'modules and their interactions are explicit', 'verified work is marked apart from assumptions'],
    failure: ['concept-level prose that cannot guide implementation'],
  },
  {
    id: 'WF-06',
    name: 'DECISION',
    suits: 'choosing between options under constraints',
    path: ['UNDERSTAND', 'GENERATE', 'EVALUATE', 'SYNTHESIZE'],
    strategies: ['EXPLORE', 'ANALYZE', 'CONVERGE'],
    completion: ['criteria are explicit', 'options are compared on those criteria', 'the recommendation names its conditions'],
    failure: ['a recommendation whose conditions are unstated'],
  },
  {
    id: 'WF-07',
    name: 'EXPLORATION',
    suits: 'open, creative or ambiguous questions',
    path: ['UNDERSTAND', 'GENERATE', 'EVALUATE', 'GENERATE', 'SYNTHESIZE'],
    strategies: ['EXPLORE', 'CHALLENGE', 'CONVERGE'],
    completion: ['several genuinely different directions were opened', 'the survivors are ranked with reasons'],
    failure: ['directions that are variations of one idea'],
  },
  {
    id: 'WF-08',
    name: 'PRODUCTION',
    suits: 'documents, reports, deliverables',
    path: ['UNDERSTAND', 'GENERATE', 'EVALUATE', 'SYNTHESIZE'],
    strategies: ['SUMMARIZE', 'ANALYZE', 'CONVERGE', 'FINALIZE', 'REVIEW'],
    completion: ['the deliverable structure is complete', 'internal consistency was checked'],
    failure: ['sections that repeat each other without adding information'],
  },
]

/**
 * Look up one template.
 * @param id - workflow id such as `WF-05`.
 * @returns the template, or undefined.
 */
export function workflowById(id: string): WorkflowTemplate | undefined {
  return WORKFLOW_LIBRARY.find(template => template.id === id)
}

/**
 * Describe a template as one compact prompt line.
 * @param template - the template.
 * @returns a single line naming path, completion and failure.
 */
export function describeWorkflow(template: WorkflowTemplate): string {
  return `${template.id} ${template.name}: ${template.path.join(' → ')} · done when: ${template.completion.join('; ')} · fails when: ${template.failure.join('; ')}`
}

/**
 * The library as a prompt block: short enough to send every round, complete
 * enough that the planner can cite an id instead of inventing a structure.
 * @returns the rendered block.
 */
export function renderWorkflowLibrary(): string {
  return WORKFLOW_LIBRARY.map(template => `- ${describeWorkflow(template)}`).join('\n')
}

/**
 * Map a workflow id to the chapter strategies it implies.
 * @param id - workflow id.
 * @returns the strategies, empty when the id is unknown.
 */
export function strategiesFor(id: string): readonly StrategyName[] {
  return workflowById(id)?.strategies ?? []
}
