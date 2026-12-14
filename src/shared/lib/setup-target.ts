import { setupStepPane } from './setup-panes';

import type { SetupDestination, SetupStep } from '../types/project';

export type WorkspaceScope = 'all' | 'local' | 'ssh';
export type ExecutionTarget = 'workspace' | 'desktop';

interface SetupRule {
  scope: WorkspaceScope;
  target: ExecutionTarget;
}

// Keep the existing project, sync and CLI format at the boundary.
const rules: Record<SetupDestination, SetupRule> = {
  'workspace-repository': { scope: 'all', target: 'workspace' },
  'local-workspace-repository': { scope: 'local', target: 'workspace' },
  'ssh-workspace-repository': { scope: 'ssh', target: 'workspace' },
  'ssh-local-copy': { scope: 'ssh', target: 'desktop' },
  'local-desktop': { scope: 'local', target: 'desktop' },
  desktop: { scope: 'all', target: 'desktop' },
};

export function setupRule(destination: SetupDestination = 'workspace-repository'): SetupRule {
  return rules[destination];
}

export function setupDestination({ scope, target }: SetupRule): SetupDestination {
  // Keep the target even when both machines coincide. Widening the scope later must
  // never turn a desktop secret into a remote write.
  if (scope === 'local')
    return target === 'desktop' ? 'local-desktop' : 'local-workspace-repository';
  if (scope === 'ssh') return target === 'desktop' ? 'ssh-local-copy' : 'ssh-workspace-repository';
  return target === 'desktop' ? 'desktop' : 'workspace-repository';
}

export function setupLocation(destination: SetupDestination | undefined, ssh: boolean) {
  const { scope, target } = setupRule(destination);
  if (scope !== 'all' && scope !== (ssh ? 'ssh' : 'local')) return null;
  return ssh && target === 'desktop' ? 'local-copy' : 'workspace';
}

export function shouldRunSetupStep(step: SetupStep, phase: 'create' | 'start'): boolean {
  // On restart the saved layout restores browsers and notes.
  return phase === 'create' || (!setupStepPane(step) && step.trigger !== 'workspace-creation');
}

export function desktopPathVariableIn(command: string): string | undefined {
  return ['projectPath', 'localProjectPath'].find((variable) =>
    command.includes(`{{${variable}}}`)
  );
}
