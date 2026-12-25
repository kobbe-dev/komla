import {
  turnedOffCapabilityMessage,
  type AgentCapabilityId,
} from '../../shared/constants/agent-capabilities';
import {
  RISKY_PANEL_CAPABILITIES,
  type SidebarPanelOperationResult,
} from '../../shared/types/sidebar-panels';

import {
  komlaCommandContext,
  KomlaOperationError,
  type KomlaOperationContext,
} from './komla-operation/operation';

import type { KomlaOperation } from './komla-operation/schema';

/*
 * Komla Operations a sidebar panel's page sends through `komla.call`, the end of its SDK client
 * that Komla holds (ADR 0008). The page shows outside text, so it may change only what its panel
 * declares in `capabilities`, and the risky ones only from a click and once the user agrees, or,
 * for a drafted launch, once they start it from New Workspace.
 */

/** What a confirmation shows about an operation a page asks for. */
export interface PanelOperationQuestion {
  /** The panel and where it comes from, such as “Checks” from sidebar-panels.json. */
  panel: string;
  /** What it would do, such as "launch an agent in a new workspace". */
  action: string;
  /** The request's fields, such as the prompt. */
  detail: string;
}

export interface PanelOperationPanel {
  title: string;
  page?: string;
  capabilities?: readonly AgentCapabilityId[];
  plugin?: { name: string };
}

export interface PanelOperationDependencies {
  findPanel(workspaceId: string, id: string): PanelOperationPanel | undefined;
  /** Reads a request as the CLI's are read, or throws a KomlaOperationError. */
  parse(raw: unknown): KomlaOperation;
  /** The capabilities the operation needs, the one that names what it does first. */
  capabilitiesOf(operation: KomlaOperation): readonly AgentCapabilityId[];
  /** Whether the user left the capability on in Settings → Agent access. */
  isCapabilityEnabled(capability: AgentCapabilityId): boolean;
  execute(context: KomlaOperationContext, operation: KomlaOperation): Promise<unknown>;
  /** Asks the user whether the page may do it; true once they agree. */
  confirm(question: PanelOperationQuestion): Promise<boolean>;
}

export interface PanelOperationRequest {
  workspaceId: string;
  panelId: string;
  request: unknown;
  /** The workspace to act on in place of the panel's, as `--workspace` names it. */
  targetWorkspaceId?: string;
  /** The user was clicking or typing in the page as it asked. */
  activated: boolean;
}

const ACTIONS: Partial<Record<AgentCapabilityId, string>> = {
  'agent.launch.tab': 'launch an agent in a new tab',
  'agent.launch.workspace': 'launch an agent in a new workspace',
  'terminal.send': 'type into another terminal',
  'terminal.run': 'run a command in a new terminal',
  'workspace.trash': 'move a workspace to the Trash',
  'workspace.delete': 'permanently delete a workspace in the Trash',
  'workspace.move': 'move a workspace to another machine',
  'workspace.link': 'link or unlink workspaces',
  'folder.open': 'open a folder in Komla',
};

const MAX_DETAIL = 2000;

function failure(
  code: string,
  message: string,
  details?: Record<string, unknown>
): SidebarPanelOperationResult {
  return { ok: false, error: { code, message, ...(details && { details }) } };
}

function describeRequest(operation: KomlaOperation, targetWorkspaceId?: string): string {
  const detail = requestText(operation, targetWorkspaceId);
  return detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL)}…` : detail;
}

function requestText(operation: KomlaOperation, targetWorkspaceId?: string): string {
  const { type: _type, ...fields } = operation;
  const lines = Object.entries(fields).map(
    ([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`
  );
  if (targetWorkspaceId) lines.push(`workspace: ${targetWorkspaceId}`);
  return lines.join('\n');
}

export async function runSidebarPanelOperation(
  dependencies: PanelOperationDependencies,
  { workspaceId, panelId, request, targetWorkspaceId, activated }: PanelOperationRequest
): Promise<SidebarPanelOperationResult> {
  const panel = dependencies.findPanel(workspaceId, panelId);
  if (!panel?.page) {
    return failure(
      'PANEL_NOT_FOUND',
      `This workspace has no sidebar panel ${panelId} with a page.`
    );
  }
  const source = panel.plugin ? `the plugin ${panel.plugin.name}` : 'sidebar-panels.json';
  // The user agreed to the operation as the confirmation showed it.
  let userConfirmed = false;
  try {
    const operation = dependencies.parse(request);
    const capabilities = dependencies.capabilitiesOf(operation);
    const undeclared = capabilities.find((needed) => !panel.capabilities?.includes(needed));
    if (undeclared) {
      return failure(
        'CAPABILITY_NOT_DECLARED',
        `${operation.type} needs the ${undeclared} capability, which the panel ${panel.title} doesn't declare in ${source}.`,
        { capability: undeclared }
      );
    }
    // The capability that names what it does, as launching an agent with a command does.
    const capability = capabilities.find((needed) => RISKY_PANEL_CAPABILITIES.includes(needed));
    if (capability && !activated) {
      return failure(
        'NEEDS_USER_ACTION',
        `${operation.type} works only from a click or a key press in the panel.`,
        { capability }
      );
    }
    // One the user turned off would fail once run, so the user isn't asked to allow it first.
    // Checked after the click, so a page learns nothing of the user's settings without one.
    const turnedOff = capabilities.find((needed) => !dependencies.isCapabilityEnabled(needed));
    if (turnedOff) {
      return failure('CAPABILITY_DISABLED', turnedOffCapabilityMessage(turnedOff), {
        capability: turnedOff,
      });
    }
    if (capability) {
      // Past the cut, a page could hide what runs behind harmless words the user reads.
      if ('command' in operation && requestText(operation, targetWorkspaceId).length > MAX_DETAIL) {
        return failure(
          'TOO_LONG_TO_CONFIRM',
          `The command is too long to show the user in full, so Komla doesn't ask; run a shorter one, such as a script.`,
          { capability }
        );
      }
      // A draft waits in New Workspace for the user to start, which is the confirmation.
      const drafted = operation.type === 'agent.launch' && operation.draft === true;
      const agreed =
        drafted ||
        (await dependencies.confirm({
          panel: `“${panel.title}” from ${source}`,
          action: ACTIONS[capability] ?? operation.type,
          detail: describeRequest(operation, targetWorkspaceId),
        }));
      userConfirmed = agreed && !drafted;
      if (!agreed) {
        return failure(
          'DECLINED',
          `You didn't let the panel ${panel.title} ${ACTIONS[capability]}.`,
          {
            capability,
          }
        );
      }
    }
    const result = await dependencies.execute(
      {
        ...komlaCommandContext({ workspaceId, targetWorkspaceId }),
        ...(userConfirmed && { userConfirmed }),
      },
      operation
    );
    return { ok: true, result };
  } catch (error) {
    if (error instanceof KomlaOperationError) {
      return failure(error.code, error.message, error.details);
    }
    return failure('OPERATION_FAILED', 'Komla could not complete the operation.');
  }
}
