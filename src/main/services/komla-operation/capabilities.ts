import type { KomlaOperation } from './operation';
import type { AgentCapabilityId } from '../../../shared/constants/agent-capabilities';

/**
 * A capability, or one for each value of a request field, which may need another as well while a
 * request field is set (`also`).
 */
export type KomlaOperationCapability =
  | AgentCapabilityId
  | {
      by: 'destination';
      capabilities: Record<'tab' | 'workspace', AgentCapabilityId>;
      also?: { command: AgentCapabilityId };
    }
  | null;

/**
 * The capability the user must leave on for each operation, which the operation service checks
 * before it runs one. The SDK gets the same table (ADR 0008), so a client can tell which
 * capabilities to declare.
 */
export const KOMLA_OPERATION_CAPABILITIES = {
  'terminal.list': 'terminal.read',
  'terminal.read': 'terminal.read',
  'terminal.schedule': 'terminal.send',
  'terminal.send': 'terminal.send',
  // It only follows what a terminal shows.
  'terminal.wait': 'terminal.read',
  'terminal.run': 'terminal.run',
  'context.get': null,
  'agent.presets': null,
  'agent.launch': {
    by: 'destination',
    capabilities: { tab: 'agent.launch.tab', workspace: 'agent.launch.workspace' },
    // A command runs whatever it names, as `komla run` does, so turning that off stops it too.
    also: { command: 'terminal.run' },
  },
  'workspace.list': null,
  'tag.list': null,
  'project.list': null,
  'workspace.title': 'workspace.title',
  'workspace.snooze': 'workspace.snooze',
  // Waking only undoes a snooze, so a job's hook can still end one.
  'workspace.wake': null,
  'workspace.tag': 'workspace.tag',
  // Shown in the tag's place, so the user turns both off with one toggle.
  'workspace.progress': 'workspace.tag',
  'workspace.mark': 'workspace.tag',
  'workspace.trash': 'workspace.trash',
  'workspace.delete': 'workspace.delete',
  'workspace.move': 'workspace.move',
  // As `komla notify`: no Agent Capability, but off with the hooks endpoint.
  'workspace.notify': null,
  'workspace.link': 'workspace.link',
  'workspace.unlink': 'workspace.link',
  'folder.open': 'folder.open',
  'status.set': 'status.set',
  'status.clear': 'status.set',
  // It runs only a command the user's status-items.json names, and adds nothing to the status
  // bar, so the user's own hooks can refresh items agents can't set.
  'status.refresh': null,
  'preview.open': 'preview.open',
  'desktop.open': 'preview.open',
  'secret.ask': 'secret.ask',
} as const satisfies Record<KomlaOperation['type'], KomlaOperationCapability>;

/** The capabilities an operation needs, none or more, the one its type or destination names first. */
export function komlaOperationCapabilities(operation: KomlaOperation): AgentCapabilityId[] {
  const capability: KomlaOperationCapability = KOMLA_OPERATION_CAPABILITIES[operation.type];
  if (capability === null) return [];
  if (typeof capability === 'string') return [capability];
  // The schema allows only the values the table names, so each has a capability.
  const fields = operation as Partial<Record<string, unknown>>;
  const value = fields[capability.by] as 'tab' | 'workspace' | undefined;
  const needed = value === undefined ? [] : [capability.capabilities[value]];
  for (const [field, also] of Object.entries(capability.also ?? {})) {
    if (fields[field] !== undefined && !needed.includes(also)) needed.push(also);
  }
  return needed;
}
