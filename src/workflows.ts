/**
 * Workflow seam.
 *
 * Everything that changes *how an answer is produced* sits behind this one
 * interface, so replacing the workflow does not touch the switch, the tool
 * registration, or the prompt-section wiring in `plugin.ts`.
 *
 * To replace the whole flow:
 * 1. implement `Workflow` in a new module;
 * 2. add it to `WORKFLOWS` under a new mode name;
 * 3. add that name to `CogConfig['mode']` and to the validation in `config.ts`;
 * 4. select it in `cordis.patch.yml` with `mode: <name>`.
 *
 * Invariants a replacement must keep are listed in `docs/02-运行与配置/MAINTENANCE.md`.
 */
import type { CogConfig } from './config.ts'
import type { Orchestrator } from './orchestrator.ts'
import type { SerialOrchestrator } from './serial.ts'

type Log = (message: string, ...args: unknown[]) => void

/** One orchestration strategy the plugin can run. */
export interface Workflow {
  /** Stable name, matching the `mode` value that selects it. */
  readonly name: string
  /** Attach the runtime observations; the returned function removes them. */
  attach(): () => void
  /** Text for the dynamic `cog-1:executor` system-prompt section. */
  sectionText(agent: any, context?: any): string
  /** Snapshot for the status tool. */
  status(agent: any): Record<string, unknown>
  /** Listeners the strategy needs beyond `attach()`. */
  extraListeners?(ctx: any): () => void
}

/** Build one workflow from the plugin's own dependencies. */
export type WorkflowFactory = (
  ctx: any,
  config: CogConfig,
  log: Log,
  tracer: any,
) => Workflow

/**
 * Wrap the async orchestrator as a `Workflow`.
 * @param OrchestratorClass - the concrete class, injected to avoid a cycle.
 * @returns the factory.
 */
function cogFactory(OrchestratorClass: typeof Orchestrator): WorkflowFactory {
  return (ctx, config, log, tracer) => {
    const orchestrator = new OrchestratorClass(ctx, config, log, tracer)
    return {
      name: 'cog',
      attach: () => orchestrator.attach(),
      sectionText: (agent, context) => orchestrator.sectionText(agent, context),
      status: agent => orchestrator.status(agent),
    }
  }
}

/**
 * Wrap the plan-then-execute control condition as a `Workflow`.
 * @param SerialClass - the concrete class, injected to avoid a cycle.
 * @returns the factory.
 */
function serialFactory(SerialClass: typeof SerialOrchestrator): WorkflowFactory {
  return (ctx, config, log, tracer) => {
    const serial = new SerialClass(ctx, config, log, tracer)
    return {
      name: 'serial',
      attach: () => serial.attach(),
      sectionText: agent => serial.sectionText(agent),
      status: agent => ({
        plugin: 'cog-1',
        workflow: 'serial',
        enabled: config.enabled,
        orchestrated: false,
        note: 'serial mode plans once, then executes without a gate',
        agent: String((agent as { id?: string })?.id ?? ''),
      }),
      extraListeners: (context: any) => {
        const off = context.on('agent/turn-stopping', (payload: any) => serial.onTurnStopping(payload))
        return () => off()
      },
    }
  }
}

/** The selectable workflows. `off` is handled by the caller: it builds nothing. */
export const WORKFLOWS: Record<'cog' | 'serial', WorkflowFactory> = {
  cog: cogFactory as unknown as WorkflowFactory,
  serial: serialFactory as unknown as WorkflowFactory,
}

/**
 * Bind concrete classes into the registry. Called once from `plugin.ts`, which
 * owns the imports; this keeps the seam module free of import cycles.
 * @param classes - the strategies the registry may build.
 */
export function bindWorkflows(classes: {
  Orchestrator: typeof Orchestrator
  SerialOrchestrator: typeof SerialOrchestrator
}): void {
  WORKFLOWS.cog = cogFactory(classes.Orchestrator)
  WORKFLOWS.serial = serialFactory(classes.SerialOrchestrator)
}

/**
 * Build the workflow selected by configuration.
 * @param mode - configured mode.
 * @param args - plugin dependencies.
 * @returns the workflow, or `undefined` for `off`.
 */
export function createWorkflow(
  mode: CogConfig['mode'],
  ...args: Parameters<WorkflowFactory>
): Workflow | undefined {
  if (mode === 'off') return undefined
  const factory = WORKFLOWS[mode]
  return factory === undefined ? undefined : factory(...args)
}
