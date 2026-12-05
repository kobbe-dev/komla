/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SecretRequestButton } from '../../../../src/renderer/components/terminal/SecretRequestCallout';
import { TooltipProvider } from '../../../../src/renderer/components/ui/tooltip';
import { useSecretRequestsStore } from '../../../../src/renderer/stores/secret-requests.store';

import type { SecretRequest } from '../../../../src/shared/types/secret-request';

const answerSecretRequest = vi.fn();

const request: SecretRequest = {
  id: 'request-1',
  workspaceId: 'ws-1',
  name: 'STRIPE_SECRET_KEY',
  file: '.env',
  reason: 'Run the webhook tests',
  asker: 'Claude',
  canKeep: true,
};

function show(...requests: SecretRequest[]): void {
  act(() => useSecretRequestsStore.setState({ requests }));
}

function renderButton(workspaceId = 'ws-1') {
  return render(
    <TooltipProvider>
      <SecretRequestButton workspaceId={workspaceId} />
    </TooltipProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  answerSecretRequest.mockResolvedValue({});
  (window as unknown as { api: unknown }).api = { answerSecretRequest };
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 900,
    y: 0,
    top: 0,
    left: 900,
    right: 924,
    bottom: 28,
    width: 24,
    height: 28,
    toJSON: () => ({}),
  });
  useSecretRequestsStore.setState({ requests: [] });
});

describe('SecretRequestButton', () => {
  it('shows nothing while no agent in the workspace waits for a value', () => {
    renderButton();
    show({ ...request, workspaceId: 'ws-2' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'An agent asks for a value' })).toBeNull();
  });

  it('asks for the value, masked, and sends it with the keep choice', async () => {
    renderButton();
    show(request);

    const dialog = screen.getByRole('dialog', { name: 'Claude needs STRIPE_SECRET_KEY' });
    expect(dialog).toHaveTextContent('Run the webhook tests');
    expect(dialog).toHaveTextContent('→ .env');
    const field = screen.getByLabelText('STRIPE_SECRET_KEY');
    expect(field).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show value' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide value' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    // It never takes focus from what the user is typing in.
    expect(document.activeElement).not.toBe(field);

    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(field, { target: { value: 'sk_test_1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep for project' }));
    fireEvent.click(save);

    await waitFor(() =>
      expect(answerSecretRequest).toHaveBeenCalledWith('request-1', {
        kind: 'save',
        value: 'sk_test_1',
        keep: true,
      })
    );
  });

  it('shows why writing failed, and lets the user try again', async () => {
    answerSecretRequest.mockResolvedValueOnce({ error: 'Permission denied' });
    renderButton();
    show(request);
    fireEvent.change(screen.getByLabelText('STRIPE_SECRET_KEY'), { target: { value: 'v' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('refuses a pasted value with line breaks, which the field would drop', () => {
    renderButton();
    show(request);
    const field = screen.getByLabelText('STRIPE_SECRET_KEY');
    const paste = (text: string) =>
      fireEvent.paste(field, { clipboardData: { getData: () => text } });

    expect(paste('-----BEGIN KEY-----\nabc\n-----END KEY-----\n')).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('has line breaks');
    // One line copied with its line break is still one line.
    expect(paste('sk_test_1\n')).toBe(true);
  });

  it('dismisses the request', async () => {
    renderButton();
    show(request);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() =>
      expect(answerSecretRequest).toHaveBeenCalledWith('request-1', { kind: 'dismiss' })
    );
  });

  it('writes a file Git would commit only once the user agrees, or declines it', async () => {
    renderButton();
    show({ ...request, file: 'config/dev.env', notIgnored: true });
    expect(screen.getByRole('dialog')).toHaveTextContent('Git would commit config/dev.env');
    fireEvent.change(screen.getByLabelText('STRIPE_SECRET_KEY'), { target: { value: 'v' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Write it anyway' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Don’t write it' }));
    await waitFor(() =>
      expect(answerSecretRequest).toHaveBeenCalledWith('request-1', {
        kind: 'decline-not-ignored',
      })
    );
  });

  it('asks for a whole file without a name, says where it goes, and offers no keep without a project', () => {
    renderButton();
    show({
      ...request,
      name: undefined,
      file: 'secrets/gcp.json',
      hostName: 'devbox',
      canKeep: false,
    });
    expect(screen.getByLabelText('secrets/gcp.json').tagName).toBe('TEXTAREA');
    const dialog = screen.getByRole('dialog', { name: 'Claude needs secrets/gcp.json' });
    expect(dialog).toHaveTextContent('→ secrets/gcp.json on devbox (replaces it)');
    expect(screen.queryByRole('checkbox', { name: 'Keep for project' })).toBeNull();
  });

  it('starts a later request afresh', () => {
    renderButton();
    show(request);
    fireEvent.change(screen.getByLabelText('STRIPE_SECRET_KEY'), { target: { value: 'v' } });
    show({ ...request, id: 'request-2', name: 'OTHER_KEY' });
    expect(screen.getByLabelText('OTHER_KEY')).toHaveValue('');
  });

  it('moves to the field from the key button', () => {
    renderButton();
    show(request);
    fireEvent.click(screen.getByRole('button', { name: 'An agent asks for a value' }));
    expect(document.activeElement).toBe(screen.getByLabelText('STRIPE_SECRET_KEY'));
  });
});
