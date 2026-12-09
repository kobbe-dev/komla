import { describe, expect, it } from 'vitest';

import {
  agentCapabilitiesUpdate,
  isAgentCapabilityEnabled,
  turnedOffQueuedCommands,
} from '../../../src/shared/constants/agent-capabilities';

describe('agentCapabilitiesUpdate', () => {
  it('turns on-by-default actions off and back on, leaving the others', () => {
    const config = { agentDisabledCapabilities: ['workspace.trash'] };

    expect(
      agentCapabilitiesUpdate(config, ['agent.launch.workspace', 'agent.launch.tab'], false)
    ).toEqual({
      agentDisabledCapabilities: ['workspace.trash', 'agent.launch.workspace', 'agent.launch.tab'],
    });
    expect(
      agentCapabilitiesUpdate(
        { agentDisabledCapabilities: ['workspace.trash', 'agent.launch.tab'] },
        ['agent.launch.tab'],
        true
      )
    ).toEqual({ agentDisabledCapabilities: ['workspace.trash'] });
  });

  it('names the commands an SSH host would queue that the user turned off', () => {
    expect(
      turnedOffQueuedCommands({ agentDisabledCapabilities: ['workspace.tag', 'status.set'] })
    ).toEqual({
      'workspace.tag':
        '`komla tag` is turned off in Komla. Ask the user to turn it on in Settings → Agent access.',
      // A marker shows beside the tag, so the tag's toggle turns `komla mark` off too.
      'workspace.mark':
        '`komla tag` is turned off in Komla. Ask the user to turn it on in Settings → Agent access.',
    });
    expect(turnedOffQueuedCommands({})).toEqual({});
  });

  it('keeps permanent delete off until the user turns it on', () => {
    expect(isAgentCapabilityEnabled('workspace.delete', {})).toBe(false);
    expect(isAgentCapabilityEnabled('workspace.delete', { agentDisabledCapabilities: [] })).toBe(
      false
    );
    const on = agentCapabilitiesUpdate({}, ['workspace.delete', 'workspace.trash'], true);
    expect(on).toEqual({
      agentDisabledCapabilities: [],
      agentEnabledCapabilities: ['workspace.delete'],
    });
    expect(isAgentCapabilityEnabled('workspace.delete', on)).toBe(true);
    const off = agentCapabilitiesUpdate(on, ['workspace.delete'], false);
    expect(off).toEqual({ agentDisabledCapabilities: [], agentEnabledCapabilities: [] });
    expect(isAgentCapabilityEnabled('workspace.delete', off)).toBe(false);
  });

  it('lists an action once however often it is turned off', () => {
    expect(
      agentCapabilitiesUpdate({ agentDisabledCapabilities: ['status.set'] }, ['status.set'], false)
    ).toEqual({ agentDisabledCapabilities: ['status.set'] });
  });
});
