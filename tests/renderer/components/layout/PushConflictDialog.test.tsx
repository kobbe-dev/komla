/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { PushConflictDialog } from '../../../../src/renderer/components/layout/PushConflictDialog';
import { usePushConflictStore } from '../../../../src/renderer/stores/push-conflict.store';

describe('PushConflictDialog', () => {
  beforeEach(() => {
    usePushConflictStore.setState({ conflict: null });
  });

  it('offers rebase first, with git’s message as a sentence', async () => {
    render(<PushConflictDialog />);
    let resolution: Promise<string> | undefined;
    act(() => {
      resolution = usePushConflictStore
        .getState()
        .requestResolution('Remote has new commits', { allowRebase: true });
    });

    expect(screen.getByText('Remote has new commits.')).toBeInTheDocument();
    const choices = screen
      .getAllByRole('button')
      .map((button) => button.textContent)
      .filter((text) => text?.includes('and push'));
    expect(choices).toEqual([
      'Rebase and pushKeeps history linear',
      'Merge and pushAdds a merge commit',
    ]);
    expect(screen.getByRole('button', { name: /rebase and push/i })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: /rebase and push/i }));
    await expect(resolution).resolves.toBe('rebase-and-push');
  });

  it('offers only merge where rebasing is not allowed', async () => {
    render(<PushConflictDialog />);
    let resolution: Promise<string> | undefined;
    act(() => {
      resolution = usePushConflictStore
        .getState()
        .requestResolution('Remote has new commits on main.');
    });

    expect(screen.getByText('Remote has new commits on main.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rebase and push/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /merge and push/i })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: /merge and push/i }));
    await expect(resolution).resolves.toBe('pull-and-push');
  });
});
