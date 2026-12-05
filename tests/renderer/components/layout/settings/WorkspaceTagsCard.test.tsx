/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceTagsCard } from '../../../../../src/renderer/components/layout/settings/WorkspaceTagsCard';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';
import { useConfigStore } from '../../../../../src/renderer/stores/config.store';

import type { WorkspaceTagDefinition } from '../../../../../src/shared/lib/workspace-tags';
import type { AppConfig } from '../../../../../src/shared/types';

const addToast = vi.fn();
vi.mock('../../../../../src/renderer/stores/toast.store', () => ({
  useToastStore: { getState: () => ({ addToast }) },
}));

const updateConfig = vi.fn(async (_updates: Partial<AppConfig>) => ({ ok: true }));

function savedTags(): WorkspaceTagDefinition[] | undefined {
  return updateConfig.mock.lastCall?.[0].workspaceTags;
}

function renderCard(workspaceTags: WorkspaceTagDefinition[]) {
  useConfigStore.setState({
    config: { workspaceTags } as AppConfig,
    updateConfig,
  } as never);
  render(
    <TooltipProvider>
      <WorkspaceTagsCard />
    </TooltipProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('WorkspaceTagsCard', () => {
  it("offers no spinner for a tag: work under way is a script's progress", () => {
    renderCard([{ name: 'CI running', tone: 'info' }]);

    expect(screen.queryByRole('button', { name: /spinner|spinning/i })).toBeNull();
  });

  it('takes an image file as the icon and refuses another file', async () => {
    renderCard([{ name: 'Deployed', tone: 'success' }]);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, {
      target: { files: [new File(['<svg/>'], 'rocket.svg', { type: 'image/svg+xml' })] },
    });
    await waitFor(() =>
      expect(savedTags()?.[0].icon).toBe(`data:image/svg+xml;base64,${btoa('<svg/>')}`)
    );

    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt')] } });
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.any(String), 'error'));
  });

  it("removes a tag's icon from its menu", async () => {
    const user = userEvent.setup();
    renderCard([
      { name: 'Iconic', tone: 'info', icon: `data:image/svg+xml;base64,${btoa('<svg/>')}` },
    ]);

    await user.click(screen.getByRole('button', { name: 'Iconic options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove Icon' }));
    expect(savedTags()?.[0].icon).toBeUndefined();
  });

  it('shows a tag as its dot and name, with its colors and Delete in its menu', async () => {
    const user = userEvent.setup();
    renderCard([
      { name: 'Blocked', tone: 'error' },
      { name: 'In review', tone: 'info', pullRequestState: 'in-review' },
    ]);

    // No swatches or delete buttons until the menu opens.
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.getByText('from PRs')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Blocked options' }));
    expect(await screen.findByRole('menuitemradio', { name: 'Red' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await user.click(screen.getByRole('menuitemradio', { name: 'Green' }));
    expect(savedTags()?.find((tag) => tag.name === 'Blocked')?.tone).toBe('success');

    await user.click(screen.getByRole('button', { name: 'Blocked options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(savedTags()?.map((tag) => tag.name)).toEqual(['In review']);
  });

  it('opens a name field from New tag and adds the tag', async () => {
    const user = userEvent.setup();
    renderCard([{ name: 'Blocked', tone: 'error' }]);

    expect(screen.queryByRole('textbox', { name: 'New tag name' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'New tag' }));
    await user.type(screen.getByRole('textbox', { name: 'New tag name' }), 'blocked');
    expect(screen.getByText('Already a tag')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();

    await user.clear(screen.getByRole('textbox', { name: 'New tag name' }));
    await user.type(
      screen.getByRole('textbox', { name: 'New tag name' }),
      'Waiting on design{Enter}'
    );
    expect(savedTags()?.map((tag) => tag.name)).toEqual(['Blocked', 'Waiting on design']);
    expect(screen.queryByRole('textbox', { name: 'New tag name' })).toBeNull();
  });

  it('sums up tagging from pull requests in one line', () => {
    renderCard([
      { name: 'In review', tone: 'info', pullRequestState: 'in-review' },
      { name: 'Needs changes', tone: 'warning', pullRequestState: 'needs-changes' },
    ]);

    expect(
      screen.getByText('Tags PRs In review / Needs changes, via gh every 5 min')
    ).toBeInTheDocument();
  });
});
