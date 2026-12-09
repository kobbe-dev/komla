/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  AGENT_CAPABILITY_GROUPS,
  AgentCapabilitiesBlock,
} from '../../../../../src/renderer/components/layout/settings/AgentCapabilitiesBlock';
import { AGENT_CAPABILITIES } from '../../../../../src/shared/constants/agent-capabilities';

import type { AppConfig } from '../../../../../src/shared/types';

function renderBlock(config: Partial<AppConfig> = {}) {
  const onToggle = vi.fn();
  render(
    <AgentCapabilitiesBlock
      config={config as AppConfig}
      onToggle={onToggle}
      onSetServerDisabled={vi.fn()}
    />
  );
  return onToggle;
}

describe('AgentCapabilitiesBlock', () => {
  it('puts every agent action in exactly one group', () => {
    const grouped = AGENT_CAPABILITY_GROUPS.flatMap((group) => group.ids);
    expect(grouped).toHaveLength(new Set(grouped).size);
    expect([...grouped].sort()).toEqual(AGENT_CAPABILITIES.map(({ id }) => id).sort());
  });

  it('shows one switch per group, on unless every action in it is off', () => {
    renderBlock({
      agentDisabledCapabilities: ['workspace.trash', 'workspace.move', 'workspace.link'],
    } as Partial<AppConfig>);

    expect(
      screen
        .getAllByRole('switch')
        .slice(1)
        .map((toggle) => toggle.getAttribute('aria-label'))
    ).toEqual(AGENT_CAPABILITY_GROUPS.map(({ label }) => label));
    expect(
      screen.getByRole('switch', { name: 'Trash, move and link workspaces' })
    ).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Ask you for secrets' })).toBeChecked();
    expect(screen.queryByRole('switch', { name: 'komla launch' })).not.toBeInTheDocument();
  });

  it('shows permanent delete off until it is turned on, and turns it on alone', async () => {
    const user = userEvent.setup();
    const onToggle = renderBlock();
    const deleteSwitch = screen.getByRole('switch', {
      name: 'Permanently delete workspaces in the Trash',
    });
    expect(deleteSwitch).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Trash, move and link workspaces' })).toBeChecked();

    await user.click(deleteSwitch);
    expect(onToggle).toHaveBeenLastCalledWith(['workspace.delete'], true);
  });

  it('turns all the actions of a group off and on together', async () => {
    const user = userEvent.setup();
    const onToggle = renderBlock();

    await user.click(screen.getByRole('switch', { name: 'Start agents, commands and previews' }));
    expect(onToggle).toHaveBeenLastCalledWith(
      ['agent.launch.workspace', 'agent.launch.tab', 'terminal.run', 'preview.open', 'folder.open'],
      false
    );
  });

  it('turns a group that is off back on as a whole', async () => {
    const user = userEvent.setup();
    const onToggle = renderBlock({
      agentDisabledCapabilities: ['terminal.read', 'terminal.send'],
    } as Partial<AppConfig>);

    await user.click(screen.getByRole('switch', { name: 'Read and type in other terminals' }));
    expect(onToggle).toHaveBeenLastCalledWith(['terminal.read', 'terminal.send'], true);
  });

  it('keeps an action turned off one by one off when its group is switched off and on', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const block = (disabled: string[]) => (
      <AgentCapabilitiesBlock
        config={{ agentDisabledCapabilities: disabled } as unknown as AppConfig}
        onToggle={onToggle}
        onSetServerDisabled={vi.fn()}
      />
    );
    const { rerender } = render(block(['terminal.send']));
    const group = () => screen.getByRole('switch', { name: 'Read and type in other terminals' });

    await user.click(group());
    expect(onToggle).toHaveBeenLastCalledWith(['terminal.read', 'terminal.send'], false);
    rerender(block(['terminal.read', 'terminal.send']));
    await user.click(group());
    expect(onToggle).toHaveBeenLastCalledWith(['terminal.read'], true);
  });

  it('says how many actions of a partly-on group are on', () => {
    renderBlock({ agentDisabledCapabilities: ['workspace.tag'] } as Partial<AppConfig>);

    expect(screen.getByText(/^3 of 4 on · komla title/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Title, tag, status and snooze' })).toBeChecked();
    // Groups wholly on or off just list their commands.
    expect(screen.getAllByText(/of \d+ on/)).toHaveLength(1);
  });

  it('shows a switch per command one by one, and the groups again', async () => {
    const user = userEvent.setup();
    const onToggle = renderBlock({
      agentDisabledCapabilities: ['secret.ask'],
    } as Partial<AppConfig>);

    await user.click(screen.getByRole('button', { name: 'One by one' }));
    for (const capability of AGENT_CAPABILITIES) {
      expect(screen.getByRole('switch', { name: capability.command })).toBeInTheDocument();
    }
    expect(screen.getByRole('switch', { name: 'komla secret ask' })).not.toBeChecked();
    expect(screen.queryByRole('switch', { name: 'Ask you for secrets' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'komla launch --here' }));
    expect(onToggle).toHaveBeenLastCalledWith(['agent.launch.tab'], false);

    await user.click(screen.getByRole('button', { name: 'Show groups' }));
    expect(screen.getByRole('switch', { name: 'Ask you for secrets' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'komla launch' })).not.toBeInTheDocument();
  });

  it('shows the Always allow komla send toggle and hides the asks-first badge when on', async () => {
    const user = userEvent.setup();
    const onSetAlwaysAllowTerminalSend = vi.fn();
    const { rerender } = render(
      <AgentCapabilitiesBlock
        config={{ alwaysAllowTerminalSend: false } as AppConfig}
        onToggle={vi.fn()}
        onSetServerDisabled={vi.fn()}
        onSetAlwaysAllowTerminalSend={onSetAlwaysAllowTerminalSend}
      />
    );

    expect(screen.getByText('Typing asks first')).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Always allow komla send' });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    expect(onSetAlwaysAllowTerminalSend).toHaveBeenCalledWith(true);

    rerender(
      <AgentCapabilitiesBlock
        config={{ alwaysAllowTerminalSend: true } as AppConfig}
        onToggle={vi.fn()}
        onSetServerDisabled={vi.fn()}
        onSetAlwaysAllowTerminalSend={onSetAlwaysAllowTerminalSend}
      />
    );
    expect(screen.queryByText('Typing asks first')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Always allow komla send' })).toBeChecked();

    // Hidden when terminal.send itself is turned off.
    rerender(
      <AgentCapabilitiesBlock
        config={
          {
            alwaysAllowTerminalSend: true,
            agentDisabledCapabilities: ['terminal.send'],
          } as AppConfig
        }
        onToggle={vi.fn()}
        onSetServerDisabled={vi.fn()}
        onSetAlwaysAllowTerminalSend={onSetAlwaysAllowTerminalSend}
      />
    );
    expect(
      screen.queryByRole('switch', { name: 'Always allow komla send' })
    ).not.toBeInTheDocument();
  });
});
