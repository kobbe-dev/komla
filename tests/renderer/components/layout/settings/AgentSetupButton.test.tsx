/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentSetupButton } from '../../../../../src/renderer/components/layout/settings/AgentSetupButton';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';

const openNewWorkspaceDialog = vi.hoisted(() => vi.fn());

vi.mock('../../../../../src/renderer/stores/dialogs.store', () => ({ openNewWorkspaceDialog }));

describe('AgentSetupButton', () => {
  const copyToClipboard = vi.fn();

  beforeEach(() => {
    openNewWorkspaceDialog.mockReset();
    copyToClipboard.mockReset();
    Object.assign(window, { api: { copyToClipboard } });
  });

  it('starts an agent in a new workspace with the prompt', () => {
    render(<AgentSetupButton prompt="Set it up" prefill={{ projectId: 'p1' }} />, {
      wrapper: TooltipProvider,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Set up with an agent' }));

    expect(openNewWorkspaceDialog).toHaveBeenCalledWith({
      prompt: 'Set it up',
      prefill: { projectId: 'p1' },
    });
  });

  it('copies the prompt for an agent that is already running', () => {
    render(<AgentSetupButton prompt="Set it up" />, { wrapper: TooltipProvider });

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));

    expect(copyToClipboard).toHaveBeenCalledWith('Set it up');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(openNewWorkspaceDialog).not.toHaveBeenCalled();
  });
});
