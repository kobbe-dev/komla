/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ActionListItem } from '../../../../../src/renderer/components/layout/settings/ActionListItem';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';

import type { Action, Project } from '../../../../../src/renderer/types';

const projects = [
  { id: 'seed', name: 'seed-repo', repositoryPath: '/seed' } as Project,
  { id: 'web', name: 'web-app', repositoryPath: '/web' } as Project,
];

function renderItem(action: Partial<Action>) {
  render(
    <TooltipProvider>
      <ActionListItem
        action={{ id: 'a1', title: 'Title', content: '', ...action } as Action}
        presets={[]}
        projects={projects}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        deleteDisabled={false}
      />
    </TooltipProvider>
  );
}

describe('ActionListItem', () => {
  it('says where a terminal command shows and how it runs', () => {
    renderItem({ type: 'command', content: 'npm run dev' });

    expect(screen.getByText('All projects · New tab')).toBeInTheDocument();
  });

  it('names the one project of a background command, and its SSH location', () => {
    renderItem({
      type: 'command',
      content: 'npm test',
      projectIds: ['seed'],
      background: true,
      sshExecutionLocation: 'remote',
    });

    expect(screen.getByText('seed-repo · Background · SSH host')).toBeInTheDocument();
  });

  it('counts the projects of a saved prompt', () => {
    renderItem({ type: 'prompt', content: 'Review', projectIds: ['seed', 'web'] });

    expect(screen.getByText('2 projects · Prompt')).toBeInTheDocument();
  });

  it('keeps the body in a tooltip, a saved prompt from after its heading', () => {
    renderItem({ type: 'prompt', content: '# Review the branch\n\nYou are a reviewer.\n## Steps' });

    expect(screen.getByTitle('You are a reviewer. Steps')).toHaveTextContent(
      'All projects · Prompt'
    );
  });

  it('keeps shell comments in a terminal command tooltip', () => {
    renderItem({ type: 'command', content: 'npm run build\n# npm run deploy --prod' });

    expect(screen.getByText('All projects · New tab')).toHaveAttribute(
      'title',
      'npm run build\n# npm run deploy --prod'
    );
  });
});
