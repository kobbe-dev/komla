import { secretFileProblem } from './secret-file';
import { setupStepPane } from './setup-panes';
import {
  desktopPathVariableIn,
  setupLocation,
  setupRule,
  shouldRunSetupStep,
} from './setup-target';

import type { Action, SetupStep } from '../types';

export interface SetupPlanRow {
  /** Index in the proposed steps, or null for the primary agent. */
  stepIndex: number | null;
  name: string;
  location: 'local' | 'ssh' | 'local-copy' | 'window';
  when: 'creation' | 'every-start';
  warning?: string;
}

interface PlanOptions {
  steps: SetupStep[];
  agentLayoutOrder: number;
  actions: ReadonlyMap<string, Action>;
  ssh: boolean;
  localCopySupported: boolean;
}

function stepWarning(
  step: SetupStep,
  action: Action | undefined,
  location: SetupPlanRow['location'],
  supported: boolean
) {
  const fileProblem = step.kind === 'secret-file' && secretFileProblem(step.file);
  if (fileProblem) return fileProblem;
  if (step.actionId && !action) return 'Missing Quick Command';
  if (step.agent || (action && action.type !== 'command')) {
    if (setupRule(step.destination).target === 'desktop') return 'Requires workspace machine';
  }
  if (
    step.kind !== 'secret-file' &&
    !step.agent &&
    location === 'ssh' &&
    desktopPathVariableIn(action?.content ?? step.command)
  ) {
    return 'Desktop path unavailable on SSH';
  }
  if (location === 'local-copy' && !supported) return 'Local copy unavailable';
  return undefined;
}

/** Describe launch order without resolving variables, reading secrets or preparing a copy. */
export function setupPlan(options: PlanOptions): SetupPlanRow[] {
  const rows: SetupPlanRow[] = [];
  const backgroundCommands = new Set<string>();
  const agentIndex = Math.min(options.steps.length, Math.max(0, options.agentLayoutOrder));
  for (let index = 0; index <= options.steps.length; index++) {
    if (index === agentIndex) {
      rows.push({
        stepIndex: null,
        name: 'Agent',
        location: options.ssh ? 'ssh' : 'local',
        when: 'every-start',
      });
    }
    const step = options.steps[index];
    if (!step) break;
    const row = planStep(step, index, options, backgroundCommands);
    if (row) rows.push(row);
  }
  return rows;
}

function planStep(
  step: SetupStep,
  stepIndex: number,
  options: PlanOptions,
  backgroundCommands: Set<string>
): SetupPlanRow | null {
  const name = step.name || 'Unnamed';
  if (setupStepPane(step)) return { stepIndex, name, location: 'window', when: 'creation' };
  const destination = setupLocation(step.destination, options.ssh);
  if (!destination) return null;
  const action = step.actionId ? options.actions.get(step.actionId) : undefined;
  const location = destination === 'local-copy' ? destination : options.ssh ? 'ssh' : 'local';
  let warning = stepWarning(step, action, location, options.localCopySupported);
  if (!warning && isBackgroundCommand(step, action)) {
    const command = (action?.content ?? step.command).trim();
    if (!command) return null;
    const key = location + ':' + command;
    if (backgroundCommands.has(key)) warning = 'Repeated background command';
    backgroundCommands.add(key);
  }
  return {
    stepIndex,
    name,
    location,
    when: shouldRunSetupStep(step, 'start') ? 'every-start' : 'creation',
    ...(warning && { warning }),
  };
}

function isBackgroundCommand(step: SetupStep, action?: Action): boolean {
  return (
    step.placement === 'background' &&
    step.kind !== 'secret-file' &&
    !step.agent &&
    (!action || action.type === 'command')
  );
}
