import { Wrench } from '@phosphor-icons/react';

import { buildProjectSetupPrompt } from '../../../../shared/constants/project-setup-prompt';

import { AgentSetupButton } from './AgentSetupButton';

export function ProjectSetupSkillButton({
  projectId,
  primary,
}: {
  projectId?: string;
  primary?: boolean;
}) {
  return (
    <AgentSetupButton
      prompt={buildProjectSetupPrompt()}
      label={projectId ? 'Set up with agent' : 'Run setup skill'}
      icon={<Wrench className="mr-2 size-4" />}
      primary={primary}
      prefill={projectId ? { projectId } : undefined}
      description="Launch an agent that analyzes the project and recommends setup steps, quick commands, and trash cleanup, then edits Komla's settings after you approve."
    />
  );
}
