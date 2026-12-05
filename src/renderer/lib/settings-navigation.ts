export type OpenSettingsDetail = string | { tab?: string; section?: string } | undefined;

export interface OpenSettingsTarget {
  tab: string | undefined;
  generalSection: string | undefined;
}

export function resolveOpenSettingsTarget(detail: OpenSettingsDetail): OpenSettingsTarget {
  if (typeof detail === 'string') {
    return { tab: detail, generalSection: undefined };
  }
  if (detail) {
    return {
      tab: detail.tab ?? (detail.section ? 'general' : undefined),
      generalSection: detail.section,
    };
  }
  return { tab: undefined, generalSection: undefined };
}

/** Where the cards of the old Integrations & MCP page live now. */
function integrationsPageFor(card: string | undefined, cardId: string | undefined): string {
  if (
    card === 'Plugins' ||
    cardId?.startsWith('settings-plugin') ||
    cardId === 'settings-card-plugins'
  )
    return 'plugins';
  if (card === 'Notifications' || cardId === 'settings-card-notifications') return 'notifications';
  if (card === 'MCP and CLI access' || cardId === 'settings-card-mcp-and-cli-access')
    return 'access';
  return 'agent';
}

export function resolveSettingsPage(
  tab: string | undefined,
  generalSection: string | undefined,
  card?: string,
  cardId?: string
): string | undefined {
  if (generalSection === 'terminal') return 'terminal';
  if (generalSection === 'voice') return 'voice';
  if (generalSection) return 'general';
  // Links from before Settings split Integrations & MCP up, and moved Terminal text.
  if (tab === 'integrations') return integrationsPageFor(card, cardId);
  if (
    tab === 'appearance' &&
    (card === 'Terminal text' || cardId === 'settings-card-terminal-text')
  )
    return 'terminal';
  return tab;
}
