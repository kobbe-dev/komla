import { describe, expect, it } from 'vitest';

import {
  resolveOpenSettingsTarget,
  resolveSettingsPage,
} from '../../../src/renderer/lib/settings-navigation';

describe('resolveOpenSettingsTarget', () => {
  it('preserves existing string open-settings payloads', () => {
    expect(resolveOpenSettingsTarget('actions')).toEqual({
      tab: 'actions',
      generalSection: undefined,
    });
  });

  it('routes object payloads with tab and section', () => {
    expect(resolveOpenSettingsTarget({ tab: 'general', section: 'terminal' })).toEqual({
      tab: 'general',
      generalSection: 'terminal',
    });
  });

  it('defaults section-only payloads to the general tab', () => {
    expect(resolveOpenSettingsTarget({ section: 'terminal' })).toEqual({
      tab: 'general',
      generalSection: 'terminal',
    });
  });

  it('handles empty payloads', () => {
    expect(resolveOpenSettingsTarget(undefined)).toEqual({
      tab: undefined,
      generalSection: undefined,
    });
  });
});

describe('resolveSettingsPage', () => {
  it('passes current page ids through', () => {
    expect(resolveSettingsPage('plugins', undefined)).toBe('plugins');
    expect(resolveSettingsPage('ssh', undefined)).toBe('ssh');
  });

  it('sends links to the old Integrations page where each card lives now', () => {
    expect(resolveSettingsPage('integrations', undefined)).toBe('agent');
    expect(resolveSettingsPage('integrations', undefined, 'Agent integrations')).toBe('agent');
    expect(resolveSettingsPage('integrations', undefined, 'Plugins')).toBe('plugins');
    expect(resolveSettingsPage('integrations', undefined, undefined, 'settings-plugin-demo')).toBe(
      'plugins'
    );
    expect(resolveSettingsPage('integrations', undefined, 'Notifications')).toBe('notifications');
    expect(resolveSettingsPage('integrations', undefined, 'MCP and CLI access')).toBe('access');
  });

  it('sends Terminal text links from Appearance to the Terminal page', () => {
    expect(resolveSettingsPage('appearance', undefined, 'Terminal text')).toBe('terminal');
    expect(resolveSettingsPage('appearance', undefined, 'Theme')).toBe('appearance');
  });

  it('routes the terminal section to the terminal page', () => {
    expect(resolveSettingsPage('general', 'terminal')).toBe('terminal');
  });

  it('routes the voice section to the voice page', () => {
    expect(resolveSettingsPage(undefined, 'voice')).toBe('voice');
  });

  it('routes other general sections to the general page', () => {
    expect(resolveSettingsPage(undefined, 'privacy')).toBe('general');
  });

  it('returns undefined without a target', () => {
    expect(resolveSettingsPage(undefined, undefined)).toBeUndefined();
  });
});
