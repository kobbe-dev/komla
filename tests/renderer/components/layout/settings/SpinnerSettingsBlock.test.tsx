/**
 * @vitest-environment jsdom
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentNotificationsCard } from '../../../../../src/renderer/components/layout/settings/AgentNotificationsCard';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';
import { useConfigStore } from '../../../../../src/renderer/stores/config.store';

import type { AppConfig } from '../../../../../src/shared/types';

const updateConfig = vi.fn(async () => ({ ok: true, error: null }));

function setConfig(config: Partial<AppConfig>) {
  useConfigStore.setState({ config: config as AppConfig, updateConfig });
}

function renderCard() {
  render(
    <TooltipProvider>
      <AgentNotificationsCard />
    </TooltipProvider>
  );
}

describe('activity spinner style on the Notifications page', () => {
  beforeEach(() => {
    updateConfig.mockClear();
    window.api = {
      platform: 'darwin',
      listCustomSounds: vi.fn().mockResolvedValue([]),
    } as unknown as typeof window.api;
  });

  it('starts on Arc and saves another style', async () => {
    setConfig({});
    const user = userEvent.setup();
    renderCard();

    const styles = screen.getByRole('radiogroup', { name: 'Activity spinner style' });
    expect(within(styles).getByRole('radio', { name: 'Arc' })).toBeChecked();
    await user.click(within(styles).getByRole('radio', { name: 'Braille' }));
    expect(updateConfig).toHaveBeenCalledWith({ activitySpinner: 'braille' });
  });

  it('shows the style only while the spinner is on', async () => {
    setConfig({ showAgentSpinner: false });
    const user = userEvent.setup();
    renderCard();

    expect(
      screen.queryByRole('radiogroup', { name: 'Activity spinner style' })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Activity spinner' }));
    expect(updateConfig).toHaveBeenCalledWith({ showAgentSpinner: true });
  });

  it('keeps the style while the hooks endpoint is off, as agents report status without it', () => {
    setConfig({ disableNotificationEndpoint: true });
    renderCard();

    const styles = screen.getByRole('radiogroup', { name: 'Activity spinner style' });
    expect(within(styles).getByRole('radio', { name: 'Arc' })).toBeEnabled();
  });

  it('turns off the style while the hooks endpoint is off on Windows', () => {
    window.api.platform = 'win32';
    setConfig({ disableNotificationEndpoint: true });
    renderCard();

    const styles = screen.getByRole('radiogroup', { name: 'Activity spinner style' });
    expect(within(styles).getByRole('radio', { name: 'Arc' })).toBeDisabled();
  });
});
