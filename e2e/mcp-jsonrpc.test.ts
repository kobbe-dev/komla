import { test as base, expect, readServerPort, seedDefaultProject } from './electron-app';
import { mcpCall } from './mcp-helpers';

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({ branchPrefix: 'mcp/' });
    await provide();
  },
});

test.describe('MCP JSON-RPC', () => {
  test.describe.configure({ timeout: 90_000 });

  test('tools/list exposes the Komla spawn/title tools', async ({ appWindow: _appWindow }) => {
    const port = await readServerPort();

    const response = await mcpCall(port, { id: 1, method: 'tools/list' });

    expect(response.error).toBeUndefined();
    const result = response.result as { tools: Array<{ name: string }> };
    const names = result.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'spawn_agent_in_new_workspace',
        'set_workspace_title',
        'spawn_agent_new_tab',
      ])
    );
  });

  test('tools/call spawn_agent_in_new_workspace creates a workspace', async ({ appWindow }) => {
    const port = await readServerPort();

    // The MCP tool resolves the project by finding an existing workspace at `cwd`
    // (the realistic flow: an agent already running inside workspace A spawns
    // workspace B). So seed a workspace first and use its workingDirectory.
    const seedWorkspace = await appWindow.evaluate(async () =>
      window.api.createWorkspace({
        mode: 'worktree',
        projectId: 'e2e-project',
        branchName: 'mcp/seed',
      })
    );
    expect(seedWorkspace).not.toHaveProperty('__workspaceCreateError');
    const seedCwd = (seedWorkspace as { workingDirectory: string }).workingDirectory;
    expect(seedCwd).toBeTruthy();

    const response = await mcpCall(port, {
      id: 2,
      method: 'tools/call',
      params: {
        name: 'spawn_agent_in_new_workspace',
        arguments: {
          cwd: seedCwd,
          branchName: 'mcp/spawned',
        },
      },
    });

    expect(response.error).toBeUndefined();
    const result = response.result as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    if (result.isError) {
      throw new Error(`MCP spawn failed: ${result.content[0]?.text ?? 'no text'}`);
    }
    expect(result.content[0].text).toContain('mcp/spawned');

    // Round-trip: the new workspace should appear alongside the seed AND finish
    // provisioning. The MCP path forces deferBranchNaming, so the placeholder
    // shows up immediately with the correct branchName — we have to wait for the
    // background worktree creation to land (provisioning cleared, no
    // provisionError) to know the spawn actually succeeded end-to-end.
    await expect
      .poll(async () =>
        appWindow.evaluate(async () =>
          (await window.api.getWorkspaces()).map((w) => ({
            branchName: w.branchName,
            provisioning: w.provisioning ?? false,
            provisionError: w.provisionError ?? null,
          }))
        )
      )
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ branchName: 'mcp/seed' }),
          { branchName: 'mcp/spawned', provisioning: false, provisionError: null },
        ])
      );
  });
});
