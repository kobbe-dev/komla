import type {
  AgentPlacement,
  CreateWorkspaceParams,
  Terminal,
  Workspace,
} from '../../../shared/types';

// Issue the whole group before awaiting any result. Setup owns the primary slot,
// including its split placement. Later tabs must follow the last setup split.
export async function dispatchAutomationGroup(
  group: NonNullable<CreateWorkspaceParams['automationGroup']>,
  workspace: Workspace,
  add: (name: string, command: string, hint?: AgentPlacement) => Terminal | Promise<Terminal>,
  attention: (id: string) => void,
  setup: (primary: (hint?: AgentPlacement) => boolean) => void
): Promise<void> {
  const pending: Promise<string | undefined>[] = [];
  const dispatch = (index: number, hint?: AgentPlacement) => {
    const { id, name, command } = group.commands[index];
    const failed = async (error: unknown) => {
      await group.record({
        id,
        name,
        status: 'failed',
        error: (error instanceof Error ? error.message : String(error)).slice(0, 1024),
      });
      return undefined;
    };
    try {
      const terminal = add(name, command, hint);
      pending.push(
        Promise.resolve(terminal).then(async (t) => {
          const checkpoint = group.record({ id, name, status: 'launched', terminalId: t.id });
          attention(t.id);
          await checkpoint;
          return t.id;
        }, failed)
      );
      return true;
    } catch (error) {
      pending.push(failed(error));
      return false;
    }
  };
  setup((hint) => dispatch(0, hint));
  if (!pending.length) dispatch(0);
  for (let i = 1; i < group.commands.length; i++) dispatch(i, 'tab');
  const ids = await Promise.all(pending);
  workspace.primaryTerminalId = ids.find(Boolean);
}
