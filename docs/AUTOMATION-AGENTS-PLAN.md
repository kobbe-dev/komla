# Multiple agents in one automation workspace

A scheduled occurrence or **Run now** creates one workspace. Each agent starts in its own terminal there. Komla dispatches the group without a delay or a dependency on another agent becoming ready or finishing.

## Using the feature

In **Settings → Automations**, create or edit an automation. Use **Add agent** to give each assignment its own name, prompt, preset, launch mode, effort and extra arguments. Move the desired primary to the first row. It gets focus when the workspace opens. Use terminal presets for groups. Existing single-agent automations keep their normal launch path, including local Agent Chat.

For example, schedule a weekly growth review in Scratch. Give **Activation** a prompt to review onboarding discussions and write `activation.md`. Ask **Demand** to identify repeated customer requests and write `demand.md`. Both prompts can name existing paths accessible on the execution host. For discussions about one product, choose that product’s project.

| Destination | What the agents share |
| --- | --- |
| Scratch | A new, empty folder per run. |
| Git project | One worktree, branch and index per run. Coordinate edits and staging. |
| Local folder project | The existing folder, including across overlapping runs. |

Choose distinct output paths when agents write files. All agents have the permissions of their own launch configuration. There is no ordering, automatic synthesis or file isolation.

## Launch and recovery

1. Validate agent selections and compile the requested commands. Record the scheduled occurrence before starting sessions. **Run now** always requests a separate run.
2. On desktop, keep the primary in the existing Workspace Setup slot. Append other tabs after the setup steps so subsequent setup splits stay in the intended tab. Project setup prompts are additional agents. With no applicable setup, dispatch the group directly. Leave project settings unchanged.
3. On SSH, save compiled commands for host cron and manual runs. Both use a single host workspace and publish its terminal list for adoption on reconnect. Desktop project setup does not run on the SSH host.
4. Record each accepted or failed terminal request. Show counts and individual outcomes for the latest run. If the primary fails, focus the first successful agent. Preserve the workspace even when all launches fail. A launched terminal can still report an agent error later.
5. On interruption, preserve known outcomes and mark unresolved launches unknown. SSH recovery checks live sessions for unconfirmed IDs. Do not replay requests on restart. Check the workspace before choosing **Run now** again.

## Compatibility

- The primary keeps the original launch fields. `team.primary` contains its ID and name. `team.additional` contains the other rows in order. Settings edits preserve an omitted team. Send `team: null` to return to a single agent.
- Saving the first local team upgrades the local automation file to version 2. Older desktop versions cannot run or edit the upgraded file.
- SSH requires a compatible host CLI. Team schedules use separate cron ownership, IDs beginning with `team.` and edit revisions. Converting between single-agent and team definitions on SSH changes the ID. History does not migrate across that boundary.
- The workspace manifest supports up to 256 terminal entries. The editor limits groups to 256 agents.

## Code and verification

- Local dispatch and scheduling live in `src/main/services/automation.service.ts`, `automation/automation-service.ts`, `workspace/automation-group.ts` and `workspace-setup/automation.ts` under the same services directory.
- SSH dispatch and recovery live in `native/src/automation/team.rs`, with scheduling in `native/src/automation/mod.rs` and workspace creation in `native/src/offline_workspace.rs`.
- Test scheduling, duplicate occurrences, stale selections, partial failures, interrupted launches, layout hydration and settings updates with `npm run verify`. Exercise the built UI with the automation, Scratch and Workspace Setup Playwright tests. Build the native CLI before running the isolated SSH integration test.
- Remaining release checks include macOS and Windows, real edits from multiple devices, and force-quitting during SSH session startup.
