# Changelog

## [1.11.0]

### New

- **Multi-project automation routines.** Run one automation across several projects with optional spacing between runs, edit or run them together from Settings, and combine matching automations into a routine. The status bar automations list now surfaces failed runs and agents waiting on you first under Needs you.
- **Multi-agent automations in a shared workspace.** Schedule a team of agents with separate prompts and terminals in one shared workspace, both locally and on offline SSH hosts.
- **Run automations in any folder.** Automations can now run directly in any folder on this computer or an SSH host without creating a project or Git branch, leaving the folder intact.
- **One-time and interval automations.** Launch workspaces once after a delay or at fixed intervals, with consistent start/end dates, remaining run counts, and upcoming-run previews.
- **Scheduled terminal input.** Schedule one-time or recurring input in a live local or SSH terminal pane—from More in the pane's context menu or via the CLI—even while Desktop is disconnected from SSH.
- **Agent-assisted settings setup.** Automations, Shortcuts, Plugins, and the Status Bar card now include buttons to start an agent to configure them via the `komla` CLI, alongside a copy-prompt button shared with project setup and themes.
- **Voice dictation with Hex.** Dictate into New Workspace using Hex via the `hex` CLI, opening Hex automatically when needed. Existing built-in voice models remain available if installed or for phone dictation.
- **Launch one prompt across projects and Scratch.** Select multiple projects and Scratch together in New Workspace to launch a separate workspace for each destination and agent in one step.
- **Komla skill in onboarding.** Turn on the Komla skill for all agents directly during setup, and let agents use the `komla` CLI even outside a Komla terminal.

### Improvements

- Switching between workspaces is faster when many workspaces are open, first visits paint the selection and loading state immediately while deferring GPU setup during brief visits, and confirmed SSH terminals warm in the background so switching doesn't wait for SSH to attach.
- Waking from sleep keeps the window responsive while SSH workspaces reconnect by batching redraws and workspace refreshes and launching far fewer SSH processes.
- Multi-select and bulk workspace actions are easier to reach: Stop and Select sit above More in workspace menus, the sidebar selection bar offers one-click Stop, Move to Trash, and Delete Permanently actions, and Overview supports Cmd/Ctrl+Click alongside Shift+Click.
- Phone and remote web views now display project icons in the workspace list and New Workspace project picker.
- `.blood` files now show the Blood logo in the file tree, tabs, file headers, and file lists.

### Fixes

- Local terminals on macOS and Linux now write keystrokes directly to the PTY so typing stays responsive even when background worker tasks stall.
- Quitting Komla now always saves workspace state and exits cleanly even when background worker threads are stuck, and startup temp-file cleanup no longer follows symlinks in worktrees or removes unrelated `.tmp` files.
- Terminal prompts stay aligned instead of overwriting the divider when switching workspaces before the renderer settles.
- New SSH terminals (desktop, phone, automations, and offline launches) now use native sessions even if a host previously saved a tmux override, while existing tmux tabs stay attached until they finish.
- SSH workspaces keep working host Git origins instead of overriding them with a local HTTPS URL, retrying plain hosted URLs over the alternate transport when needed.
- Forwarded SSH agent sockets automatically recover from another attached viewer when the active socket disappears.
- The SSH Diff panel now updates from the same host report as workspace cards, retries failed refreshes automatically, and warns with a refresh button when changes may be out of date.
- Restarting an agent fresh, opening another agent tab, or launching an SSH workspace from a phone or while offline now preserves each agent's chosen effort and model.
- Codex folder trust prompts (including Codex 0.179's updated shortcut) are reliably flagged as needing input across redraws and cleared if the agent exits.
- Unread completion badges now persist across restarts and connecting terminals—keeping the highest-priority notice on local workspaces—and clear across desktop and phone once opened.
- Fast-forwarding a target branch now succeeds even when its checked-out worktree has unrelated local edits or untracked files.
- Deleting a workspace permanently from Overview now checks Git and warns about uncommitted changes or unpushed commits, matching the sidebar.
- Agent approval prompts re-verify current permission settings after you allow them, so disabling a capability while a prompt is open takes effect immediately.
- Changing another voice setting no longer resets the selected voice model, and prompt suggestions in New Workspace stay open when focus briefly leaves and returns.
- Quick Look can now preview standalone HTML files larger than 5 MiB both locally and over SSH.
- Creating a workspace from remote web now waits up to 3 minutes for SSH setup instead of timing out after 15 seconds.
- Delete dialogs in the file tree, diff tree and File Viewer now focus Delete by default so Enter confirms immediately.
- Agents trashing a workspace via the CLI now complete and stop terminals even when its window is unavailable, no longer hang waiting for a busy turn, handle repeated trash requests cleanly, and match shared Codex processes to the active terminal while protecting busy workspaces when the caller is unknown.

## [1.10.0]

### New

- **Move Antigravity CLI sessions.** Continue on Another Machine now carries Antigravity CLI conversations across machines and resumes them on the target machine, alongside Claude Code and Codex.
- **Session transfer warning when moving workspaces.** When a workspace uses an agent whose conversation cannot be moved, Komla asks for confirmation and lets you know the agent will start a fresh session on the target machine.
- **Workspace setup plan and machine targeting.** Choose where each setup step runs independently of whether it applies to local or SSH workspaces, inspect the ordered setup plan before editing, and let agents preview proposed setup changes before asking for approval.

### Improvements

- Workspace file and Git status refreshes skip redundant scans and duplicate updates.

### Fixes

- Local Git and file status stays up to date across overlapping edits, transient Git errors, newly created remote refs and watcher failures.
- Forwarded SSH agents keep working in remote workspaces started while Desktop was offline and in shared background daemons after the terminal that started them exits.
- Choosing Copy Image from the context menu in the file viewer or Quick Look now copies without permission errors.
- File links in the terminal are now clickable even when preceded by a zero-width space.
- Codex folder trust prompts that include the quit shortcut are now detected.

## [1.9.0]

### New

- **Native SSH terminals by default.** New SSH terminals stay running when you disconnect without requiring tmux. Existing tabs reconnect the same way as before, and you can still choose tmux for each host.
- **Automation presets.** Change the agent preset or launch mode directly in the Automations list. You can also switch eligible automations to a new preset in one go.
- **SSH terminal access.** Join a running native terminal from another SSH session and search its history on the host.

### Improvements

- SSH host setup, phone access, automations and offline workspace creation now work without tmux.
- Native SSH terminals reconnect faster and stay responsive during bursts of output. They restore more scrollback, including line wrapping, colors, links and Codex image previews.
- Workspace menus in the sidebar and dashboard put common actions first. Find secondary actions such as Copy, Stop and Refresh Git Status under More.

### Fixes

- On macOS, short SSH commands now return their output and exit status even if they finish before the terminal opens.
- Scrolling in a full-screen SSH app no longer cycles through earlier prompts when the app doesn’t handle mouse scrolling.
- Copying from apps such as Claude Code in a focused native SSH terminal now updates your local clipboard.
- Closing an SSH viewer leaves the shell running, and programs can keep checking terminal settings while the desktop is disconnected.
- Workspace titles no longer flicker back to generated names during sidebar refreshes.

## [1.8.0]

### New

- **Quick Look.** Open a saved file in a separate window so you can keep it visible while working in the terminal. HTML and Markdown files keep your selected view.
- **Quit confirmation.** Komla asks before you quit or close the last window while a local agent is working. You can turn off “Confirm before quitting” in Settings → General.
- **SSH terminals without tmux (experimental).** You can now try native terminals on individual SSH hosts. Sessions still survive disconnects. tmux remains the default, and existing tabs are unaffected.
- **Codex image previews.** See images inline in local and SSH terminals, and open screenshot links in the file viewer.
- **Agent Chat is now opt-in.** Enable it in Labs to reopen recent chats, answer questions inline, queue messages while an agent works, or continue a chat in a terminal. Your existing conversations and preset preferences are saved.

### Improvements

- Komla loads less code at startup and waits until you open Overview or Agent Chat to load those views.
- Switching workspaces now updates the selection and tabs together. A single running terminal gets focus sooner.
- Cycling through many terminals is smoother because Komla reuses graphics resources during brief visits.
- Komla loads each workspace’s file tree the first time you open it, then keeps your selection and scroll position.
- Hidden windows pause Git checks for stopped workspaces. Idle terminals release graphics resources, and Komla limits how much text it keeps from closed diffs.
- Choose which actions stay visible and which go under More. Komla prioritizes the panels you pin for each project.
- Workspaces now show when an agent is waiting for you to enter a secret.
- The dev server picker can match servers to native SSH terminals even when their tabs are detached.
- Komla now logs where terminal input may be getting stuck, without recording keystrokes or terminal contents.

### Fixes

- Workspaces now show the correct running status after a stop or restart, even across multiple windows.
- Codex attachment links now open the full file path even when it wraps across terminal lines.
- Slow disks and unreachable network shares no longer tie up terminal input during free-space checks.
- Codex no longer shows duplicate completion notices or keeps spinning after a turn ends over SSH.
- If a prompt is too long to launch, you can edit it and try again.
- Kiro presets no longer pass an unsupported trust flag. Hermes and Droid now treat prompts starting with a dash as text.
- The sidebar clears its scroll shadows when the workspace list fits.

## [1.7.0]

### New

- **Move scratch workspaces.** Continue on Another Machine now works for scratch workspaces too.

### Improvements

- Agent Chat lists only the agents installed where its chats run.
- Agents can trash other workspaces, and delete from the Trash by default.

### Fixes

- Stuck background jobs no longer freeze typing in every terminal.
- Leftover agent hooks no longer fail every agent prompt after Komla's CLI is removed.

## [1.6.0]

### New

- **Agent Chat (beta).** Run Claude Code, Codex or Antigravity in a chat pane, with diffs, permission buttons and model and mode pickers, from New tab or Split → Agent Chat.
- **Low disk warnings.** Komla warns when a disk on this computer or an SSH host is running out of space.

### Improvements

- The status bar's git buttons show only the branch's ↑/↓ counts, with origin as a single cloud.
- `komla trash --permanently` lets agents delete a workspace from the Trash, once allowed in Settings › Agent access.

### Fixes

- Restarting to update on macOS restarts cleanly, and asks about unsaved edits first.

## [1.5.0]

### New

- **Signed Windows builds.** The Windows installer and app are now code signed.
- **Secret requests.** An agent can ask you for an API key with `komla secret ask`. You type it into Komla, and it goes straight into the workspace's file, never through the chat.
- **Scratch workspaces from the phone.**
- **Agents come back after a restart.** Each agent resumes its own session in its old tab or split, on SSH hosts too. This works for agents that report how to resume, such as Pi, Copilot CLI and Mistral Vibe.
- **`komla run`.** An agent can run tests or a dev server in a tab or pane where you can watch it.
- **A simpler phone app.** Workspaces that need you come first, pairing takes one tap and one passkey, and one sheet starts an agent, terminal or quick command.
- **Reorganized Settings.** Pages are grouped by task, and project settings save as you edit.
- **Continue on another machine.** Need to close your laptop? Right-click a workspace and pick Continue on Another Machine, or ask its agent to move the work. The branch, uncommitted changes and the agent's conversation go to the SSH host or this computer, and Claude Code or Codex picks up where it left off.

### Improvements

- Agents find out right away when a status bar item or sidebar panel they add fails on an SSH host.
- A status bar item shows Antigravity CLI's plan usage.
- The status bar can run along the top of the window: right-click it and choose Move to top.
- When a localhost link from an SSH workspace opens at another port, Komla says why.
- The branch and target buttons each show one set of ↑/↓ counts, the target menu leads with the next step, and a paused rebase can be continued, skipped or aborted.
- File links in the terminal open with a plain click, like URLs.
- A link to a gitignored file opens in Quick Look, and a link garbled by a line wrap opens the file it clearly meant.
- Quick Look files can be popped out into their own window so they stay open while you work.
- When an agent asks to start a permission-skipping mode, Komla asks for approval instead of refusing, with an option to always allow it.
- Same-host `komla send` prompts can be set to Always allow from the approval dialog or Settings › Agent access.
- Approval dialogs show inline diffs when an agent edits an automation prompt, Quick Command, setup step or hook.
- In a wide window, files open beside the terminals.
- Resource usage opens on a card per computer and SSH host, with what needs a look first; click one for its breakdown.
- The focused pane has a ring, and a split tab keeps its name.
- The globe lists the workspace's own servers first.
- `komla launch -- <command>` starts an agent from any command, `--host` picks the machine, `--scratch` starts a Scratch workspace locally or on an SSH host, and agents and modes can be given by name.
- `komla projects` lists projects, and `komla settings get` can inspect automations and actions across all projects.
- `komla` CLI exit codes now say what went wrong, and a tab name several terminals share lists their ids. Scripts that checked `wait` for exit code 2 (blocked) must check for 5.

### Fixes

- Terminal text no longer goes blank or garbled in long, colorful sessions across many terminals.
- Komla on Windows no longer crashes with a pipe write error when a terminal is under heavy output or exits.
- Editing or reverting a hunk in the diff viewer no longer crashes when the file shrinks.
- Antigravity CLI tabs on SSH hosts no longer stay spinning after a turn is cancelled or errors while detached.
- Large repositories no longer fail SSH workspace setup when the first clone takes over two minutes.
- Terminals no longer act as if they're inside the tmux session Komla was started from.
- Agent status lines no longer repeat down the screen in SSH terminals.
- A setup interrupted on an SSH host no longer blocks new workspaces there.

## [1.4.0]

### New

- **Agent access.** Agents outside Komla, such as a chat bot on your tailnet, can start and check on workspaces over MCP with an Agent Token. Create one in Settings › Remote or on the remote control page. Tokens limited to SSH hosts keep working while your laptop is off.
- **Scratch workspaces on SSH hosts.**
- **Automations in a Scratch workspace.** Each run gets a fresh empty folder.
- **Video and audio of any size.** They play at once in the file viewer and Quick Look, from SSH hosts too.

### Improvements

- Each project can choose where agents start its workspaces: this computer, an SSH host, or the global setting.
- Claude Code and Copilot no longer ask to trust new Scratch folders.
- Type "scratch" in New Workspace's project search to start a scratch workspace.
- Automations show their project, or Scratch, beside their name.
- Words changed within a line stand out in the diff.

### Fixes

- An agent in a local workspace now starts new workspaces on this computer, not wherever New Workspace last did.
- An agent launch on an SSH host whose branch name is taken gets a numbered branch instead of failing.
- New SSH workspaces in a project with no target branch start from the host's main when it is ahead of origin.
- The target branch no longer shows as behind after pushing it to an SSH host.
- The file tree no longer lists files already on origin's main when your local main is behind.
- A background server, such as a dev server, no longer keeps a Claude tab spinning.
- Quick Look's Back and sidebar buttons work in a narrow window.

## [1.3.0]

### New

- **Links on markers.** `komla mark` takes `--link <url>`, so an agent can put a clickable pull request marker on its workspace card. Clicking the marker on the card or in Overview opens the page, through the SSH host's tunnel for a localhost link.
- **SSH hosts catch up with origin at once.** After a push or land on this computer, connected SSH hosts fetch origin's target branch right away instead of at their next background fetch, and when a host finds that origin has moved, this computer fetches at once too.
- **A project's folders in its settings.** Project settings has a Folders card showing Komla's clone of the project and its worktrees folder, each copyable and openable, so you can tell where a project's files live, even after renaming it.

### Improvements

- The branch pickers are now named "New Branch from…" and "Open Existing Branch…", so it's clearer which one starts a new branch and which opens one that already exists.
- `komla launch --effort` works without `--preset`, picking the level for the agent the launch would start.
- The setup step and Quick Command editors say which shell runs the command, such as PowerShell 7, WSL or the SSH host's shell, and the setup failure toast's button opens the failed step's output.
- When an SSH workspace's repository was renamed and a project here still has the old URL, Komla offers to link its workspaces to that project instead of adding a second one.
- When a project's copy on an SSH host has a different origin URL, the error now names both URLs and the copy's folder.
- Phones can connect after a restart without opening Settings first. Komla keeps retrying remote control and the Tailscale Serve route, including when your computer wakes, and Settings says what failed in the meantime.

### Fixes

- Restarting to install an update on macOS now offers to restart the workspaces that were running.
- A branch rebased after it was pushed no longer shows its pushed commits as behind origin, and an SSH workspace can push it.
- A workspace started from another workspace's branch keeps the project's target branch, instead of comparing against the other branch.
- Creating an SSH workspace no longer fails after the token or password in a project's origin URL changed.
- A photo an agent adds in an SSH workspace shows in the diff, instead of "Binary file changed".
- The pull request item in the status bar hides when `gh` can't read the pull request, instead of showing a grey icon for good.
- Bold text in the terminal no longer mixes in glyphs from a fallback font, most visible on Windows.
- Files excluded in a local repository's `.git/info/exclude` stay excluded in workspaces of the project made from it.
- Adding a project never deletes a folder Komla didn't make. A folder already at the project's path gets the next free name instead.
- Voice transcription works on Windows x64 and Intel Macs.
- A background setup step or Quick Command in PowerShell that fails is now reported as failed.
- The diff of an SSH workspace whose folder is gone from its host shows no changes, instead of an error quoting the command.
- A diff that fails to refresh keeps showing the last one, instead of reporting an app error.
- An SSH workspace no longer makes Komla lag while a build in it writes files nonstop.

## [1.2.2]

### Fixes

- Moving an SSH workspace to the Trash no longer makes Komla sluggish for several seconds while it deletes the workspace's local copy. The copy is set aside at once and removed quietly in the background.

## [1.2.1]

### Fixes

- Komla no longer freezes for several seconds at a time when agents outside a Komla terminal, such as Claude Desktop's, report their status, which was most noticeable with many SSH workspaces.
- Terminals no longer stutter while the "Moved to the Trash" toast with its Undo button is showing.
- A tab keeps showing that Claude Code is working when Claude moves the session to the background mid-turn, instead of going quiet while the agent carries on.
- SSH workspaces from another installation whose files are gone no longer make Komla ask the host about them on every sync.
- When an SSH host can't be reached, such as overnight or while your Mac's screen is locked, Komla waits longer between reconnect attempts instead of retrying every 30 seconds for hours, and reconnects right away when your Mac wakes or unlocks.

## [1.2.0]

### New

- **Scratch workspaces.** Start an agent for a quick one-off, like a throwaway script or trying an idea, without picking a project or making a folder first. New Scratch Workspace is in Quick create and the sidebar's Scratch group, or pick it in the New Workspace dialog's project list to write the prompt and choose the agent before you launch. Its folder is cleaned up when the workspace is deleted for good, unless you choose Keep Folder.
- **File tree actions in the header.** A new button in the file tree's header opens Expand All, Collapse All and Rollback All Changes, so you no longer have to right-click a sliver of empty space to find them.

### Improvements

- Switching workspaces is much snappier with many terminals open. Clicking a workspace highlights it at once, terminals in hidden workspaces no longer redraw in the background, and the occasional second-long freeze when switching is gone.
- Opening, creating or restarting a workspace no longer briefly freezes the window when lots of workspaces are open.
- Stepping onto an SSH workspace after a restart, sleep or dropped connection opens it right away and connects in the background, instead of leaving the previous workspace on screen.
- Workspaces started in the background no longer resize their split panes' terminals twice the first time you open them.
- The workspace card no longer shows a "Connecting…" spinner.
- A workspace started with `komla launch`, from your phone or by an automation, now shows its project in the sidebar even if you'd hidden it, so you no longer have to search for it.
- A workspace you opened from the Working shelf moves back into its group as soon as its agent stops, instead of only once you switch away.
- A file or folder path an agent prints is now a link even without an extension or a trailing slash, as long as it's really there.
- A link to a file that isn't where the agent said, such as a path from a subfolder or a file that has since moved, opens the file it meant when only one matches, or offers up to six to pick from.

### Fixes

- Quitting Komla right after opening a workspace no longer sometimes leaves it running in the background.
- A request to review settings changes or allow a message is no longer cancelled by a stray Enter or Escape while you're typing to an agent. Only the Cancel button cancels it.
- An agent on an SSH host no longer keeps spinning after it finished while the connection was down.
- An SSH workspace launched with a long prompt now starts its agent, instead of appearing without one.
- An SSH workspace's Git status is up to date right after a commit, land or push, including on hosts with many workspaces, instead of showing it a commit ahead.
- After switching environment in the New Workspace dialog, Enter now launches the workspace instead of switching the environment back.
- A workspace moved to the Trash is always stopped first, so the Trash no longer holds workspaces that are still running.
- An SSH workspace that's missing from its host no longer shows "Failed to create SSH workspace" again every time it changes.
- A screenshot dragged from the iOS Simulator into the New Workspace dialog now attaches, instead of failing when you launch because the Simulator had already deleted it.
- A workspace an agent moves to the Trash, for example with `komla trash`, now closes if it's open, instead of staying on screen with nothing running.
- A link to a folder that an agent prints without a trailing slash now opens the folder, instead of failing with a "Couldn't show" error.
- A Trash cleanup script that fails no longer keeps the workspace out of the Trash. The workspace is trashed anyway, and a message shows what the script printed instead of the whole command line.

## [1.1.0]

### New

- **Pop the prompt draft out over other apps.** The prompt draft can float in a window of its own that stays on top of your browser or any other app, so you can write a prompt about what you're looking at without switching back and forth. Its shortcut shows and hides it, and "Put back in Komla" brings the text back.
- **Start a workspace from any app.** Give "New Workspace from any app" keys in Settings > Shortcuts, and pressing them anywhere brings Komla forward with New Workspace open and the prompt ready to type. It ships unbound, since a system-wide shortcut takes those keys from every other app.
- **See the commits your branch is behind by.** The commit graph in the status bar now shows the commits on the target branch that your branch doesn't have yet, above your own. Click one to open its diff in History.

### Improvements

- The globe button lists your dev servers faster, most noticeably in SSH workspaces and when several workspaces share a machine.
- A remote workspace shows its cloud icon from the moment it starts setting up.
- The sidebar always lists workspaces with the tighter compact spacing, so the setting for it is gone.
- The macOS installer now shows a "Drag Komla into Applications" background, with an arrow from the app to the Applications folder.
- A workspace card keeps a small spinner for work still under way, such as running tests, even while a notification badge or a busy agent holds its title row.
- Dragging a workspace or project group near the top or bottom of the sidebar scrolls the list, so you can reach a spot that's out of view without dropping it first.
- When an agent uses `komla send` to type into another terminal, Komla now asks you first, showing the exact text and where it's going. A page-steered agent can no longer run commands in your shell tabs or answer another agent's prompt on its own.
- Launch mode pickers are less crowded: "Dangerously skip permissions" is now called YOLO for Claude Code and Amp, as it already was for other agents. It's still red and passes the same flags.

### Fixes

- Switching to another workspace right after trashing one no longer lags while the trashed workspace's files are deleted.
- Escape closes the file preview while you're typing in the Markdown editor or a note.
- Opening a diff of a file containing Unicode line or paragraph separators no longer pops up a dialog offering to remove them.
- The files list no longer shows files outside the workspace that have since been deleted.
- A status item an agent on an SSH host sets with a localhost link now opens through a tunnel to that host, instead of a page that isn't there on your own computer.
- With more than one Komla attached to the same SSH host, a Done you've seen in one no longer shows as unread in the others.

## [1.0.0]

Komla is a desktop app for running many AI coding agents in parallel, each in its own workspace, with one place to see which of them need you. This is the first release under the Komla name, and it is open source under the MIT License.
