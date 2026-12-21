# Komla CLI

Komla bundles a `komla` CLI that agents and hooks use to work with the desktop: launch agents,
send notifications, set status items and change settings. An MCP server exposes the same
operations to clients that require MCP, and the [Komla SDK](#sdk) to TypeScript code.

## Commands

Komla-managed terminals include `komla` on `PATH`. They also expose its absolute path as
`KOMLA_CLI`, which is a fallback for hooks and integrations that must not depend on shell startup
files preserving `PATH`. The desktop installs its native build; SSH hosts receive a Linux or macOS
build automatically.

Other terminals can use it too, by its path: `~/.komla/bin/komla` on the desktop
(`%USERPROFILE%\.komla\bin\komla.exe` on Windows) and `~/.komla/helpers/komla` on an SSH host. It
finds the running app through the port file in Komla's data folder. Outside a workspace, commands
that act on "this workspace" take `--workspace <id>`, and `komla launch` takes `--project <name>` or
`--scratch` unless it runs inside a project's folder.

```bash
komla skill project-setup
komla notify --source my-agent --event Stop
komla notify "Review ready" --body "Authentication changes are waiting." --color '#8b5cf6'
komla settings get actions --scope current-project
komla context --json
komla agent presets
komla launch --name "Investigate cache" --branch investigate-cache "Investigate the cache"
komla workspace title "Cache investigation" --description "Trace stale cache reads."
komla open ~/notes
komla status set tests "142/150 passing" --tone warning --link https://github.com/org/repo/pull/812
komla status clear tests
komla launch --here "Review the current implementation."
komla preview open http://localhost:5173
```

`komla --help` prints an index of the commands, one line each, grouped by what they're for, with
the commands Komla and its integrations run last. `komla <command> --help` (or `komla help
<command>`) prints that command's page: its usage, what it does, its options and examples. A
command's first words show each command they start, such as every `status` command for `status`;
`workspace tag` and its siblings show `tag`'s page. Each command is one entry in
`native/src/help.rs`, wrapped at 80 columns when printed. The agent guides point there for options
and keep only when and how to use them.

The exit status says what kind of failure it was, so a script needn't parse the output: 0 when it
worked; 1 when it failed or Komla refused it; 2 for a wrong command line, which sends nothing; 3 for
a workspace, terminal, project, preset or the like that doesn't exist or that several share (any
`*_NOT_FOUND` or `*_AMBIGUOUS` code); 4 when no Komla could be found or it refused the connection;
5 when an agent waits for the user (`wait`'s `blocked`, or `send`'s `TERMINAL_BLOCKED`); and 124
when a wait or `secret ask` ran out of time. `run --wait`, and `wait` on the terminal `run` opened,
exit with the command's own code once it ended, which may coincide with these. Commands that talk to Komla find it before they check
the rest of their arguments, so with Komla closed a wrong command line exits 4, not 2; only an
unknown command exits 2 either way. Other transport failures, such as a reply cut short, exit 1.
With `--json` an error Komla returned is printed as JSON on stdout, with the same status; errors the
CLI raises itself, such as a wrong command line, go to stderr as text.
`cli::exit` in `native/src/cli.rs` defines them, and the index of `komla --help` lists them.
`notify` run as a hook always exits 0, as [Notifications](#notifications) explains.

`komla preview <url>` offers the user a page, such as a dev server an agent started, without opening
it. The workspace asks where to open it, in a callout from its globe button: Open in browser opens
the page in the default browser through a tunnel from an SSH host, and Open in Komla in the
workspace's browser. The callout shows only while the workspace is on screen, so an agent in
another workspace waits, marked by a globe on its sidebar card, instead of interrupting. It takes no
focus and stays until answered or dismissed, so typing to the agent, Escape included, leaves it up.
Remember for this project opens the project's later previews there without asking, once their
workspace is on screen; the globe button's list says so, with Ask each time to undo it. The globe
button lists the page with its servers or links, and a dot marks the offer until the user opens that
list or opens the page, from the callout, the list, a terminal's link or through `--open` for it. A
later preview in the same workspace replaces the offer. `--open` opens the page in Komla's browser
right away, as `komla desktop run --browser` does for a desktop; without a URL it shows the
workspace's browser, or a new one that finds its dev server. Without a URL or `--open`, it fails with `PREVIEW_URL_REQUIRED`. The MCP tool
`open_browser_preview` takes `open` for the same choice. `--open` takes a browser's blank tab.

A browser Setup step opens its pages as the workspace is created; with no pages it finds the dev
server the workspace starts. After that the browser comes back with the workspace, as every
browser does, showing the tabs it had when the workspace stopped. To show a page under a path, or
one of several servers, the server's step names the page once the server listens, and Komla shows
it in the browser the browser step opened, in a tab of its own unless one shows it already. Steps
don't share variables, so the step that starts the server picks its port too:

```bash
PORT=$(npx get-port-cli); (npx wait-on "tcp:$PORT" && komla preview --open "http://localhost:$PORT/admin") & npm run dev -- --port "$PORT"
```

Setup steps, background ones too, have `komla` on PATH, and its commands act on the step's
workspace: a terminal has `KOMLA_TERMINAL_ID`, and a background step `KOMLA_WORKSPACE_ID`.

`komla secret ask <name> --to <file>` asks the user for a value an agent needs, such as an API key,
without it passing through the agent's terminal or chat: a key button beside the globe asks for it
in a callout, with the agent's `--reason`, a masked field and where Komla writes it, and a key on
the sidebar card marks a workspace that waits for one while another is on screen. As a preview's
callout, it takes no focus; the key button moves to its field. Komla sets `<name>` to the value in
that dotenv file, relative to the workspace's folder, replacing the line that set it, still exported
when the file exported it, and keeping the rest, or with `--file <file>` in place of the name and
`--to`, writes the value as the whole file. It quotes the value so Node's dotenv and a shell's
`source` both get it as it is; a value no quoting does that for, one with a line break or with a
single quote as well as `\`, `"`, `$` or `` ` ``, the callout refuses, for the agent to ask for it
as a whole file. It refuses to set a name in a file that is a link (`INVALID_SECRET_FILE`), since
that would replace the file the link points to. It writes the file readable by the user alone,
through a temporary file renamed over it, so a link there is replaced rather than followed, as a
Secret file is; on an SSH workspace it writes it on the host, the value going through stdin rather
than a command line. Before showing the request, Komla asks Git whether it ignores the file; when
Git would commit it, the callout says so, and the user writes it anyway or declines
(`SECRET_TARGET_NOT_IGNORED`). Keep for this project also keeps the value in the project's Secret
file step that writes that file in the folder of workspaces like this one, the last of them when
there are several, since Workspace Setup starts them in order. Without one, it adds a step that
writes it as each workspace is created: in every workspace, or only in those like this one when
another step writes the file in the others'. The command waits for the answer, or for `--timeout
<seconds>`, and prints only the outcome, `Saved <name> to <file>.`, never the value; `--json` prints
`{"secret": {workspaceId, file, name, kept}}`. A dismissed request fails with `SECRET_DISMISSED`,
and one that ran out or that its caller stopped waiting for with `SECRET_TIMEOUT`, which takes the
callout away. A write that fails shows the error in the callout, which stays for the user to try
again or dismiss. The file is then the workspace's like any other, so an agent there can still read
it: the command keeps the value out of the chat, its transcript and the terminal, not out of the
workspace. The user can turn it off with `secret.ask` in Settings → Agent access.

`komla workspace list [--all] [--project <name-or-id>] [--json]` lists the workspaces, with those in the Trash under
`--all` and those of one project under `--project`: each one's `id`, `name`, `project`, `branch`, `path`, `environment`, `agentActive`, the
`attention` it shows, its `tag` and the `linkedWorkspaceIds` it's linked to, its `markers` (each
one's `key`, `label` and `spinner`), and the label of the `progress` it shows. Through an SSH host's tunnel it lists that host's
workspaces only. `komla projects [--json]` lists the projects in Komla (`id` and `name`) that `--project` takes on `launch`, `workspace list`, `agent presets` and `settings`. `--workspace <id>` makes any command that acts on a workspace (`tag`, `mark`, `progress`, `title`,
`snooze`, `status set`, `notify`, `launch`, `context` and the rest) act on that one in
place of the calling terminal's, so one script can keep every workspace current. It never
reaches past the SSH host a request came from. `komla trash` stops all terminals and moves the workspace to
the Trash even if agents are working. Run it last. It stops its own terminal too, so you may not see a reply. Repeating it for a
workspace in the Trash succeeds without doing anything. With `--workspace <id>` it never queues. `notify -- <command>` refuses it, since it shows the terminal it runs in working.

`komla trash --permanently --workspace <id>` is destructive and can't be undone: it deletes a
workspace that is already in the Trash for good, as emptying the Trash does. Its worktree and
Komla's data for it go, and so does its branch unless the branch has commits found nowhere else.
It takes only a workspace named with `--workspace` (`WORKSPACE_TARGET_REQUIRED` without one), so it
never deletes the calling workspace, and only one in the Trash (`WORKSPACE_NOT_TRASHED`): plain
`komla trash` moves a workspace there first, and `komla workspace list --all --json` shows the ids.
Unlike plain `trash`, it never queues while Komla is away. The result is
`{"deleted": {workspaceId, branchDeleted}}`. The user can turn it off with `workspace.delete` in
Settings → Agent access, where it fails with `CAPABILITY_DISABLED`.

`komla workspace move --host <local|name>` is Continue on Another Machine for an agent: once the
calling agent's turn ends, Komla stops the workspace and creates it on that machine
on the same branch (a number goes on the name if another workspace there has it; a copy the Trash
kept from an earlier move away is deleted for good instead), then fills it before
any of its terminals start. A Git bundle carries the branch's commits that origin doesn't have, a
commit of the working tree with untracked files, and one of the index, so what was staged stays
staged; ignored files stay behind. Claude Code's folder for the workspace (its conversations and
memory) and the Codex sessions that name the folder go to the same places on the new machine, with
the old folder's path in them made the new one's, and the agent resumes its latest session by id
(`claude --resume <id>`, `codex resume <id>`), told to carry on if the request came mid-turn.
Other agents start a new session. A scratch workspace moves to a new scratch folder there, under
its name, with its files copied but for `node_modules`, `.venv`, `__pycache__`, `.pytest_cache`,
`.mypy_cache`, `.ruff_cache`, `.next`, `.turbo`, `.parcel-cache` and `.gradle` folders and links;
from an SSH host, up to 256 MB of them. The old workspace goes to the Trash, with no Undo, and can't be
restarted while it moves; the window that shows it says when it moved, or why it couldn't. A host
away, or a worktree with unresolved merge conflicts or off its branch (as mid-rebase), fails the
move before anything stops; one that fails later starts the workspace again where it was. A turn
that is interrupted or runs past 30 minutes keeps the workspace where it is. The result is `{"move": {workspaceId,
host, afterTurn}}`, where `host` is the SSH host's name or `local`. It refuses `--workspace`
(`WORKSPACE_TARGET_NOT_ALLOWED`), a workspace that is neither a branch of a Git project nor a scratch
one, one already there, or one whose window has unsaved files (`WORKSPACE_NOT_MOVABLE`), a second move
while one waits or runs (`WORKSPACE_MOVE_IN_PROGRESS`), another tab still working
(`WORKSPACE_BUSY`), and, from an SSH host, asks the user before moving to any other machine unless
the host is already allowed to start or move workspaces on that machine (`HOST_MOVE_DECLINED` /
`HOST_MOVE_UNAPPROVED`). The user can turn it off with `workspace.move` in Settings → Agent access.

`komla workspace link <id>...` links the workspace to each of the others, both ways, as Link
Workspaces on a workspace's card does: each gets a symlink to the other in its `linked-workspaces/`
folder, which Git ignores, so an agent can read and edit both for a task that spans repositories.
Komla links local workspaces to local ones and SSH workspaces to others on the same host
(`WORKSPACE_LINK_UNSUPPORTED`), once each is ready and out of the Trash (`WORKSPACE_NOT_ACTIVE`).
`komla workspace unlink <id>...` removes those links, including one to a workspace that's gone.
Both print the ids the workspace is linked to afterward, and the user can turn them off with
`workspace.link` in Settings → Agent access.

`komla tag <tag>` gives the workspace its one tag, shown on its card while no agent is busy there
until it's taken off or replaced, so scripts use tags for a state that sorts workspaces, such as
what one waits on. `komla mark <key> <label>` shows anything else a script wants on that one
workspace, such as its pull request's number, on its card; `komla progress <label>` shows work
under way, such as CI running, with a spinner; and `komla notify` says how the work ended:

```bash
komla mark pr "PR #12" --tone info --link https://github.com/org/repo/pull/12 --workspace "$id"
komla progress "CI running" --tone info --tooltip "build 7 of 9" --workspace "$id"
# The checks ended: clear the progress, unless another script has shown its own since, and say how.
komla progress --clear "CI running" --workspace "$id"
komla notify "CI failed" --badge CI --color error --workspace "$id"
# The pull request merged: take its marker off, and say so.
komla unmark pr --workspace "$id" && komla notify "PR #12 merged" --badge PR --color success --workspace "$id"
```

A tag Komla doesn't have yet joins the user's tag list, with `--tone` (`neutral`, `info`,
`attention`, `success`, `warning` or `error`) and `--icon` (as `status set` takes it, its shape
shown in the tag's color); a tag in the list keeps the look the user gave it in Settings. A full
list (50 tags) refuses new ones (`TAG_LIST_FULL`). `--tooltip` adds hover text for this workspace,
until its tag changes. `--if <tag>` changes only a workspace that has that tag, and `untag <tag>`
takes off only that tag, so a script that finishes late leaves alone a tag the user put on since.
The user removes any tag from the card's Tag menu.

A marker isn't a tag. It never joins the tag list, the sidebar's filters or the Filtered shelf, and
the workspace keeps its tag. The card shows one marker in the tag's place while no agent is busy
there, as a spinning tag showed, work under way first, with a count of the other markers and the
tag it hides; the hover card shows them all, and the tag shows again once the markers are gone. Its key is the script's own name for it, up to 40 letters,
digits, dots, dashes and underscores, such as `pr` or `deploy`, so scripts that use different keys
never replace each other's markers, and `mark` with a key the workspace has replaces that marker
in its place. A workspace has at most 5 markers besides its progress, and refuses another (`MARKERS_FULL`). `mark` takes
`--tone` and `--tooltip` as `tag` does, `--link` an `http://` or `https://` page that clicking the
marker opens, as `status set --link` does, and `--spinner` shows the marker as work under way. A
marker is saved with its workspace, but one with a spinner isn't: it ends when Komla quits. That
sets it apart from `komla status set`, whose item shows in the status bar while the workspace is
open and is gone when Komla quits.
`komla unmark <key>` takes the marker off; `--if <label>`, on `mark` or `unmark`, changes only a
marker that still shows that label, so a script that finishes late leaves alone a marker another
run put on since. `komla unmark --all` takes every marker off, progress too, and leaves the tag be;
it's asked for by name (`all: true` in the `workspace.mark` operation), as a key left out is an
error rather than every marker. The user removes any marker from the card's menu.

Progress is the marker under the key `progress`, with a spinner: `komla progress <label>` is
`komla mark progress <label> --spinner`, and `progress --clear` is `komla unmark progress`. That
key takes only a marker with a spinner, and progress never counts toward the 5. It
takes `--tone` and `--tooltip` as `mark` does, but only with a label. `--if <label>` changes only a
workspace that shows progress of that label, and `progress --clear <label>` clears only that, so a
script that finishes late leaves alone progress another one shows since, and `tag <tag> --if
<label>` puts the tag on in its place, as when the checks end in a review.

`tag --spinner`, from before progress had its own command, shows progress in the same way and leaves
the tag and the list be. That progress goes as the spinning tag did: a later `tag` without `--if` or
a bare `untag` replaces it, and `untag <label>` clears it, and a tag of that label too.

`komla tags [--json]` lists the user's tags in the list's order, so an agent can pick a tag the
user already has. Each tag has its `name` and `tone`; `hasIcon` marks one with an icon,
`pullRequestState` (`in-review` or `needs-changes`) marks a tag Komla puts on workspaces whose
pull request stands so, and `hidden` marks one the user hides in the sidebar, whose workspaces move
to the Filtered shelf while nothing there needs the user. The list belongs to the user, so `tags`
takes no `--workspace` and works the same through an SSH host's tunnel.

`komla launch [prompt]` starts agents: it creates a workspace and launches exactly one agent there.
`--here` opens a tab in the calling workspace instead, where `--name` names the tab, and refuses
the options that only a new workspace takes (`--project`, `--description`, `--branch`,
`--from-current-branch`, `--host`). `komla agent launch`, its older form that opens a tab unless `--new-workspace` is given,
still works for scripts that use it, but help and the guides no longer name it. Use
`--prompt-file` for longer instructions or stdin, and `--preset` with an optional `--mode` and
`--effort`, by the names `komla agent presets` lists (case doesn't matter; a name two share shows
its id). Each also takes the id `komla agent presets --json` gives. Komla gives every mode and level
an id of its own, so without `--preset` one starts the agent it belongs to, a draft's mode too;
with both, `--mode` decides the agent and `--effort` must be one of its levels.
`--mode` or `--effort` by name without `--preset` picks one of the agent the launch would start
anyway: the pinned one, else the calling workspace's, else the first active one; a draft names a
mode by name only with `--preset`. An id several other agents share, as presets made from one template
before Komla gave each its own could, is refused (`AGENT_MODE_AMBIGUOUS`, `AGENT_EFFORT_AMBIGUOUS`).
If that agent no longer exists, a `--mode` or `--effort` name is
refused (`AGENT_PRESET_NOT_FOUND`) rather than dropped. Each preset's
`effort` lists the `levels` its level picker shows under the picker's `title`, which an agent may
have renamed, such as to Model; a preset whose picker is hidden lists none, and without `--effort`
the agent starts at its default level. A level it doesn't list is refused
(`AGENT_EFFORT_NOT_FOUND`, with `availableLevels`). A level's arguments are the user's own, so one
that skips permission prompts is marked `isolatedOnly` and starts only on an SSH host the user
marked isolated (`AGENT_EFFORT_REQUIRES_ISOLATION`); unlike a mode, it has no robot button to allow
it elsewhere. The presets list also marks the modes agents may not start `launchable:
false`, with an `unavailableReason` that tells the user how to allow them, and the modes agents may
start without asking only isolated `isolatedOnly: true`. Its `default` names a mode only when one is pinned. Each
mode's robot button in Settings → Agents decides where agents may start it: anywhere without asking,
asking unless the new agent runs on an SSH host the user marked isolated (Treat as isolated in the
host's settings, on for new hosts), or never. By default agents may start modes that still ask before
acting anywhere, and ones that skip permission prompts (such as `--dangerously-skip-permissions` or
`--yolo`) without asking only on isolated SSH hosts; outside an isolated host Komla asks the user to
allow it once or always allow that mode from then on (`AGENT_MODE_DECLINED` if declined,
`AGENT_MODE_UNAPPROVED` if unanswered). A tab runs where its workspace does; a new workspace runs
where it will be created. Agents may always start the launch mode pinned in Komla CLI launch defaults
without asking, while it stays pinned. A mode set to Never is refused (`AGENT_MODE_REQUIRES_USER`).
Without `--mode`, the pinned agent
starts in its pinned mode and any other agent in its Default mode, never in the calling workspace's
mode or the one it last started in. A workspace launch goes in the calling workspace's project,
or the one `--project <id-or-name>` names; `--scratch` (or `--project Scratch` when no project is
named Scratch) starts a projectless Scratch workspace in a new empty folder instead, on this
computer or on an SSH host, and refuses `--project`, `--branch` and `--from-current-branch`.
Outside every workspace `--project` or `--scratch` is required, and leaving both out lists the
projects (`PROJECT_REQUIRED`). So does a directory that workspaces of
different projects share, unless only one of those projects has a terminal running there, or that
several SSH workspaces without a project share, unless only one of them does (`PROJECT_AMBIGUOUS`).
A launch in an SSH workspace's own project starts beside it on its host, also from its Local copy.
Any other workspace launch starts on the device it ran on: an SSH host, or this computer. From this
computer, a Git project starts where its own settings' Where agents here start workspaces says,
else on the SSH host Settings' one pins, else here. It never goes wherever New Workspace last
started one. Each preset `komla agent presets` lists names, as its `environment`, where a launch
in the calling workspace's project starts; the text says it once, by the SSH host's name, as where a launch without `--host` starts. An SSH
`environment` in any result carries the host's `hostName` beside its `hostId` while the host
exists. A chosen or
pinned host that isn't set up yet, or no longer exists, refuses worktree launches from this
computer (`SSH_HOST_NOT_READY`) rather than starting them here, since agents may start the pinned
mode anywhere. On an SSH host, a launch from outside its workspaces, such as `ssh host
'~/.komla/helpers/komla launch --project web "…"'`, reaches Komla on the host
itself if it runs there, else the desktop whose companion route was written last and whose port
still accepts connections, and always starts the workspace on that host. Other commands outside a
workspace reach a desktop the same way, which acts only on that host's workspaces; agent hooks
(`komla notify`) and `komla mcp` reach only the host's own Komla.
`-C <path>` supplies context outside a managed terminal. `--from-current-branch` starts
the new worktree from the branch checked out in the calling workspace instead of the project's base
branch; uncommitted changes are not copied.

`komla launch --branch <name>` opens a branch that already exists: when the project has a branch of
that name, locally or as `origin/<name>` from its last fetch, the new workspace checks that branch
out rather than starting a new one. A local branch behind `origin/<name>` is fast-forwarded to it,
and the branch tracks `origin/<name>` when origin has it. Launch doesn't fetch, so run `git fetch`
first for a branch pushed since. This is how to bring existing branches into Komla, such as
worktrees moved from another tool: `komla launch --project api --branch feature/login "Continue
the login work"`. A name no branch has starts a new branch from the project's target branch, or
from the calling workspace's branch with `--from-current-branch`. The project's branch prefix goes
before a name that doesn't start with it, so with a prefix such as `me/` set, `--branch login`
means `me/login`, and only branches under the prefix can be opened this way. A branch another
workspace has open is refused rather than renamed, and so is one checked out in a worktree outside
Komla, since Git checks a branch out in one worktree at a time: remove that worktree first. A
launch that lands on an SSH host, from an SSH workspace, an SSH host's shell or with agent launches
set to start there, only starts new branches. When the host already has the name, or another
workspace there has it open, a number goes on its end, such as `fix-login-2`, since the host finds
that out only after the launch answered; `komla workspace list` and the MCP `workspace_status` tool
show the branch the workspace got. Open an existing branch there from New Workspace, with Open on
the branch in its branch picker.

`komla launch [options] -- <command> [arguments]` starts the agent from that command instead of a
preset, as `komla launch --here -- claude --model opus "fix the flaky test"` or `komla launch
--project api -- codex "…"`. The words after `--` go to the terminal's shell quoted, as
typed: Komla fills in no `{{branchName}}` or other variable in them. Everything else a launch does
still applies: a new workspace or tab, its branch and setup, and the tab is an agent, whose turns
show from its hooks, so `komla wait` and `send --wait` follow it. The command names its own agent
and carries its prompt, so a prompt, `--prompt-file`, `--preset`, `--mode`, `--effort` and
`--draft` are refused beside it (`INVALID_AGENT_COMMAND_OPTIONS`). An agent the command runs is the
active preset that starts the same program, by name (`claude` for Claude Code's), and the result's
`agent` names it; a restart resumes that preset's session. A program no preset starts leaves the
new workspace with no agent preset, and a restart runs the command again. Since the command runs
whatever it names, as `komla run` does, it needs `terminal.run` on as well as the launch's own
capability (`CAPABILITY_DISABLED`), and an SDK client or sidebar panel declares both; a panel shows
the whole command in its confirmation, and one too long to show is refused
(`TOO_LONG_TO_CONFIRM`). The launch-mode limits above judge a preset's modes, not a command's own
arguments. With Komla away, a command has no offline fallback.

`komla launch --host <local|name>` picks the machine a new workspace starts on, over everything
above that would choose it: `local` for this computer, or an SSH host by its name, its id, or
`user@hostname[:port]`. A Git project starts on any host that is set up (`SSH_HOST_NOT_READY`) if
it has a remote (`SSH_HOST_PROJECT_NEEDS_REMOTE`); a folder project only here
(`SSH_HOST_PROJECT_UNSUPPORTED`), and never for an agent on an SSH host. From an SSH workspace,
the same host shares its clone, and another machine starts the project afresh, so
`--from-current-branch` starts only on that host (`CURRENT_BRANCH_ON_ANOTHER_MACHINE`); from this
computer, it needs the branch on origin to start on a host (`CURRENT_BRANCH_NOT_PUSHED`). A workspace on a host with no project of its own can't move here
(`PROJECT_NOT_ON_THIS_COMPUTER`). A command run on an SSH host acts only on that host, so from
there `--host` naming this computer or another host asks the user first, showing what would start,
and starts nothing if they decline (`HOST_LAUNCH_DECLINED`) or don't answer within two minutes
(`HOST_LAUNCH_UNAPPROVED`). Always allow in that question lets that host's agents start or move
workspaces on that one machine without asking; Let agents here start or move workspaces on, in the
host's settings, picks the machines, or any machine. A launch from a command runs whatever it names
and so always asks. Remote control's
callers that may not use this computer still can't (`SSH_HOSTS_ONLY`). A host Komla doesn't know is
never connected to (`SSH_HOST_NOT_FOUND`): from this computer, an address such as
`dev@new-box` opens Add SSH Host with it filled in, for the user to add before launching again.
The result's `destination.host` names the SSH host the workspace runs on. `--host` doesn't apply
to `--here` or `--draft`, and has no offline fallback.

`komla launch --draft` starts nothing: it opens New Workspace in the window showing the calling
workspace, brought forward, with the prompt, project, agent (`--preset`), mode (`--mode`) and, with
`--from-current-branch`, the starting branch filled in, and answers `state: drafted` with
`destination.kind: draft`. The user changes the draft and starts it, or closes it, so the limits on
which modes agents may start don't apply, and a sidebar panel's page drafts from a click without
the confirmation a launch shows. New Workspace has no name, description, branch or effort to fill
in, so `--draft` refuses them (`INVALID_DRAFT_OPTIONS`), as it does `--here`. Outside every
workspace without `--project`, it opens on no project for the user to pick. It needs Komla, so it
has no offline fallback.

Typed commands call desktop-owned Komla Operations directly. `komla mcp` has one separate purpose:
it is a command-based stdio MCP adapter for clients that require MCP. It has no public `list` or
`call` subcommands, and agents should use the typed CLI commands when invoking Komla themselves.
Repository commands are the exception: `komla git snapshot` and
`komla git target <push|pull|merge-remote|merge-source|sync>` operate directly on the repository
selected by `-C <path>` and `--target <branch>`, without a desktop connection. Target operations
return JSON with `success`, `message`, and an optional `errorCode`; callers must check `success` for
Git failures. `sync` instead prints the ref to rebase onto or merge from: the target, fast-forwarded
to `origin/<target>` when it was strictly behind and no worktree was using it, or `origin/<target>`.
The desktop starts the executable's internal Remote Companion role automatically; it is not a
public CLI command and should not be added to agent instructions or invoked manually.

## Agents that work with other agents

`komla terminals`, `read`, `send` and `wait` let an agent steer one it started with `komla launch
--here`, and collect its result, without sleeping and polling. They act on the calling workspace's
terminals, or `--workspace`'s, named by id (`launch --here` prints it) or by a tab name only one
terminal has. A name several tabs share changes nothing and lists their ids to pick from
(`TERMINAL_AMBIGUOUS`, with them as `details.candidates`); `TERMINAL_NOT_FOUND` when nothing
matches. Each terminal's `state` comes from its
Attention: `working`, `blocked` (input-required), `done`, `error`, `idle`, or `exited` once its
program isn't running on this computer, and `message` carries a done's, error's or question's text.

```bash
komla launch --here --preset codex "Review src/x.ts only. Don't edit files."   # … as terminal b2
komla wait b2                          # until its turn ends, it needs the user, or it exits
komla read b2 --lines 100              # its screen, below 100 lines of history
komla send --wait b2 "Recheck the error path"
komla wait server --output "ready in" && komla preview http://localhost:5173
```

`komla run [--name <name>] [--split right|below] [--wait] [--notify] -- <command> [arguments]` opens
a terminal in the calling workspace that runs a command where the user can watch it, such as tests
or a dev server (`terminal.run`, behind the `terminal.run` capability). It is for programs, not
agents: `komla launch` starts those. The words after `--` are a program and its arguments: Komla
quotes each for the terminal's shell (POSIX, or PowerShell on Windows outside WSL) and starts
`komla notify -- <command>` there as a Terminal Command, and the shell stays open after it. Many
such commands never end, such as a dev server or a watcher, so the tab never shows as an agent
working, raises no done or notification, and doesn't keep the computer awake: Komla takes what
`notify --` reports as the terminal's `commandRun` (running, then its `exitCode`), which only its
tab shows, as a dot while it runs and the exit code once it failed. `--notify` shows it as
`komla notify --` alone does instead, working and then Done or Failed with a notification, for a
command that ends and that the user should hear about, such as a long build. Either way,
`notify --` puts the code in its done's or error's hook input (`exit_code`), and a wait's result
returns it. The tab is named
`--name`, or after the command, cut to 40 characters. With `--split`, the windows split the pane
showing the calling terminal, keeping that pane focused, and open a tab when no window shows it;
without it, they open and select a tab as for `launch --here`. With `--wait` it then waits as
`wait` does, giving the command's start the minute a new terminal gets, and exits with the
command's code, 1 when it stopped without one (as after Ctrl-C), or 124 on a timeout with it still
running. `--` ends the options of every command, so a command's own flags such as `--cwd` stay its
own.

`read` parses the terminal's retained output (the last 50,000 characters) into a fresh headless
xterm at the terminal's size and prints its text, so it shows what the pane shows. `send` types the
text, with only its lines and tabs, as one bracketed paste when the program enabled bracketed paste,
as agent TUIs do, then presses Enter 100 ms later. A program without bracketed paste, such as a plain
shell, takes each line as typed, with Enter after each. A final newline isn't a second Enter. It refuses the calling terminal (`TERMINAL_IS_CALLER`) and, unless `--force`, an
agent waiting for the user (`TERMINAL_BLOCKED`, with the question in the message): an agent should
ask the user rather than answer a permission prompt for them.

`wait` returns a `reason`: `done`, `error`, or `idle` when the agent stopped working and no done or
error followed within 3 seconds; `blocked`; `exited`; `output` for `--output`, matched against output
printed after the wait began, with escape sequences removed; `timeout` (180 seconds by default, at
most 3600), a check-in after which the agent goes on; and `not_started`. An agent that isn't working
answers at once with how its last turn ended, except a terminal under a minute old with no Attention
yet, whose first turn it waits up to a minute for. `send --wait` waits for the turn the message starts.
Sent to an agent that isn't working, that is the next turn it starts, or a done or error raised
since, however quick. Sent to an agent mid-turn, which queues the message, the turn under way and
its end don't count: the message's turn starts when its prompt is submitted (`UserPromptSubmit` and
the like), or when the agent works again after at least 3 seconds idle, not after a pause between
tools. A question raised since the message ends the wait as `blocked`. When the agent is idle and no
turn starts within 10 seconds it is `not_started`, so read the terminal. A message `--force` sends
to a waiting agent answers it, so the work it lets go on is the message's turn. `send` refuses a message with nothing left to type (`EMPTY_MESSAGE`). The result's `message` is the done's, error's or
question's text as it was raised, which the terminal stops showing once the user sees it there. The
CLI exits 0 for `done`,
`idle` and `output`, 5 for `blocked`, 124 for `timeout` and 1 otherwise. A wait ends when its caller
disconnects. With `--workspace`, the CLI still names its own terminal (`X-Komla-Caller-Terminal-Id`),
which `send` and `wait` refuse.

`send` asks the user before it types, in a prompt in the window showing the workspace that names the
sender, the terminal and the text. Allowing it lets that sender, a terminal or a caller outside any
terminal, message that terminal until either exits or Komla restarts, so a loop of `send --wait`
asks once. For same-host, unforced messages, the prompt also offers **Always allow** (which can be
toggled anytime as **Always allow komla send** in Settings → Agent access) to skip future prompts
from any sender on the same machine. A message `--force` sends to a waiting agent, or a cross-host
message (such as between this computer and an SSH host, including a `local-copy` terminal in an SSH
workspace), always asks and isn't covered by **Always allow**; a forced message also shows the
question it would answer and isn't remembered. The user declining is `TERMINAL_SEND_DECLINED`; no answer within two
minutes, the caller disconnecting or no window to ask in is `TERMINAL_SEND_UNAPPROVED`. Nothing is
typed in either case. Nothing is typed either, and no allowance is kept, when either terminal
exits or starts another program while the prompt is open, or when a forced message's question
changes (`TERMINAL_CHANGED`); a question an agent raises meanwhile still refuses an unforced
message (`TERMINAL_BLOCKED`). An allowance is also forgotten when a terminal is restarted. A sidebar
panel's own confirmation before it sends counts, so a click there asks once and starts no allowance.
A caller names its own terminal in a header, and Komla has no token to check it against, so this
stops an agent sending without the user knowing, not a local program that claims an allowed
sender's identity.

`terminals`, `read` and `wait` belong to the `terminal.read` capability and `send` to
`terminal.send`, which the user can turn off in Settings → Agent access. They have no MCP tools.

## Scheduled workspace launches

Choose **Settings → Automations → New automation**. Choose **Once** to launch
after a delay or at a specific local date and time, **Interval** for fixed
elapsed time, or **Calendar** for a wall-clock schedule. Each occurrence
starts a fresh workspace with the configured agent or team.

For CLI changes, read `komla settings get automations --scope scratch --json`
and include every automation to keep when you run
`komla settings apply automations --scope scratch --file automations.json`.
For a project use `--project <name-or-id>` instead of `--scope scratch`.
Use one of these values in the automation's `schedule` field.

| Launch timing | Schedule |
| --- | --- |
| Once, two hours after saving | `{"cron":"@in 2h","timeZone":"UTC"}` |
| Once, at an exact instant | `{"cron":"@once 2027-06-15T09:00:00+02:00","timeZone":"Europe/Oslo"}` |
| Every 24 elapsed hours | `{"cron":"@every 24h","timeZone":"UTC"}` |
| At 09:00 every weekday | `{"cron":"0 9 * * 1-5","timeZone":"Europe/Oslo"}` |

Durations use whole minutes, hours or days from one minute through 365 days.
Saving resolves a delay to an absolute time and appends the first run time
to an interval. Keep that timestamp when editing to preserve its cadence.
The scheduler checks each minute. Local launches require Komla to be open.
SSH launches use the host's cron while the desktop is disconnected.

A one-time automation turns off before launch, including **Run now**. An
expired launch outside its missed-run grace is recorded as skipped. The
automation keeps its history and workspace links. Edit its time to schedule
it again. Intervals start only the latest eligible run after downtime.

## Terminal input automation

To prompt the same conversation again, run a command from that terminal. No
terminal lookup is needed. The CLI uses `KOMLA_TERMINAL_ID` and verifies the
active Codex thread from `CODEX_THREAD_ID` and Komla's hooks.

```bash
komla terminal schedule --in 2h "Check CI and fix regressions."
komla terminal schedule --at 2027-06-15T09:00:00+02:00 "Review the release."
komla terminal schedule --every 24h --limit 7 "Summarize new issues."
komla terminal schedule --cron '0 9 * * 1-5' --timezone Europe/Oslo "Check CI."
komla terminal schedule list --json
komla terminal schedule edit <id> --every 4h "Check CI and report failures."
komla terminal schedule pause <id>
komla terminal schedule resume <id>
komla terminal schedule run <id>
komla terminal schedule delete <id>
```

- Choose one timing flag. Durations use whole minutes, hours or days from
  `1m` through `365d`. `--in` and `--at` fire once. `--every` measures elapsed
  time. Five-field cron uses UTC unless given an IANA time zone. Use ISO
  timestamps including offsets for `--at`, `--start` and `--end`.
- Supply the prompt directly, via `--input`, or via `--input-file <path|->`.
  Add `--no-enter` to insert without submitting. Multiline prompts require
  bracketed paste. Review pending text before resuming an interrupted paste.
- A one-time reminder waits for idle for up to one hour after its due time.
  Use `--expires-after 30m` to change that window. Repeating schedules skip
  busy runs unless you specify `--wait-idle`. Missed runs never accumulate.
  A manual run consumes a one-time reminder. `--limit` counts successful sends.
- Use `--json` for IDs, Unix times in milliseconds and recent outcomes.
  Up to 32 schedules per conversation are supported. Editing replaces the
  timing and delivery options. A send records terminal input, not task success.
- Local `--terminal <id>` requests another pane in the workspace. Use
  `--shell` for a shell command. These operations require desktop approval.
  Agent access controls sending and recurring self-reminders. Detached SSH
  agents can manage only their own verified conversation. Use the desktop
  editor for SSH shell commands and other panes.
- Right-click a pane and select **More → Schedule Input…**, or choose a
  terminal in **Settings → Automations**. The editor supports
  agents reporting program status and explicit shell targets. Shell schedules
  can execute commands without further confirmation.
- Keep Komla open for local schedules. On SSH, the native PTY owner or
  Komla's tmux proxy keeps schedules in memory and runs them without an
  attached desktop. Open a new pane if the existing owner predates scheduling.
  Each client reads the same host schedules when it opens the editor.
  Stopping the owner, closing the terminal or restarting the host clears them.

## Notifications

For custom lifecycle hooks, prefer the installed CLI:

```bash
komla notify --source my-agent --event Stop
komla notify "Review ready"
komla notify "Review ready" --body "Authentication changes are waiting."
komla notify "Tests failed" --kind error --body "3 integration tests failed." --color '#ef4444'
komla notify "CI failed on main" --badge CI --icon ci.svg --icon-color foreground --color error
```

The positional title appears in the workspace badge, or `--badge`'s shorter text with the title on
hover. `--body` replaces the card's normal secondary line while the notification is active,
`--kind` controls lifecycle behavior and default styling, and `--color` overrides the badge and
pane-border color: `success`, `warning`, `error`, `info`, `attention` and `muted` follow the theme
as Komla's own notifications do, and any other CSS color value fills the badge. `--icon` replaces
the kind's glyph with an image, as `komla status set --icon` takes it (an SVG, PNG, WebP, GIF or
JPEG file or SVG markup, up to 32 KB); `--icon-color` shows only its shape, in `foreground`,
`muted`, a status tone or a hex color. Quote hex colors because `#` starts a comment in common shells.

The CLI carries terminal and
current-directory context and uses durable SSH delivery automatically. Lifecycle hooks use `--event`
and may include detail with `--message`. With `--event`, the CLI prints nothing to stdout unless it
is a terminal (with `--source antigravity` it first prints the JSON reply Antigravity hooks require, `{}` or `{"decision":"stop"}` for `Stop`, even when Komla can't be reached), exits 0 even when delivery fails (the error goes to stderr), and stops waiting for
Komla after 10 seconds, so a missed notification never fails the agent's hook.
`PreToolUse`, `PostToolUse`, `PostToolUseFailure` and Gemini’s `BeforeTool` map to `activity`:
they restore the working indicator without creating attention or recording a user prompt. Pair them
with root `Stop` and `UserPromptSubmit` hooks (`AfterAgent` and `BeforeAgent` for Gemini). Forward original JSON on stdin, retaining session, turn, and subagent
identity. Completion hooks wait 750 ms before applying; fresh activity cancels pending completion.
An `input-required` hook whose `hookInput.permissionID` names the request waits 500 ms, so an
automatic approval can answer first; other `input-required` hooks apply at once. `activity` naming
the same `permissionID` cancels the request, even when it arrives first, as do a new prompt, the end
of the turn, an error or an interrupt. Other activity and other requests don't, since a parallel tool
call can start while the request waits, and an `idle` during the wait is dropped. The OpenCode
plugin names the `permissionID` in `PermissionRequest`, and sends a `PreToolUse` naming it when the
request is approved. Claude Code's `PermissionRequest` (also for `AskUserQuestion`, whose first
question becomes the text) shows its prompt at once; the `Notification` (`permission_prompt`) that
repeats it 6 seconds later, in the same session, is dropped, and a `PostToolUse` or
`PostToolUseFailure` with the same `tool_name` and `agent_id`, whose `tool_input` holds the
prompt's (an answered question adds its `answers`), clears the `input-required` once no other
prompt in the terminal waits, as when it is answered on another device. The CLI forwards tool ends
without their `tool_response`.
`StopFailure` maps to `error` and ends the turn with an error badge; an `error` from any other hook
or from `--kind error` only shows its badge. `Interrupt` and `SessionEnd` map to `interrupted`,
which stops the working indicator without a notification; `interrupted` is accepted only from those
hooks. Claude's `PostCompact` completes the turn after a manual `/compact` (`trigger` `manual`),
unless a `Stop` is held for background work (below) or the last prompt's turn has not ended (by a
`Stop`, `StopFailure`, `SessionEnd`, or an Esc the terminal title confirms), as `/code-review`'s has
not while its review runs as a background subagent; an automatic one sends nothing. For 15 seconds
after an interrupt or a failed turn, `activity` is treated as late news from that turn, unless a new
prompt arrives or the terminal title shows the agent working again. A `komla` CLI older than these
hooks, which an SSH host keeps when another device prepared it last, sends them as `generic`; Komla
reads them by `hook_event_name` in the same way, and drops an automatic `PostCompact`.
With `--source antigravity`, `PreInvocation` starts the turn on its first model call (a prompt
submit, whose prompt is the payload's `lastUserInput`) and is `activity` after that, `PostToolUse` is `activity`, and `Stop` completes the turn only when
`fullyIdle` is true. Antigravity runs hooks from the folder containing `hooks.json`, so the CLI takes
the workspace from `workspacePaths` instead of the current directory. Antigravity has no hook for
approval prompts or questions, so while its turn is working, a terminal alert from the same terminal
other than its end-of-turn "ready for input" one is shown as `input-required` right away. Terminal
alerts from a terminal whose program reports its state (below) are ignored, since the reports say
the same.
The OpenCode plugin file serves OpenCode 1.18.29 and later (`server()`) and OpenCode 2
(`Plugin.define` `setup()`). OpenCode 2 runs plugins in a service its sessions share, so its reports
pass `--cwd` with the session's folder and blank `KOMLA_TERMINAL_ID`, `KOMLA_WORKSPACE_ID` and
`TMUX`, which would name the terminal that started the service; there it reports
`session.execution.succeeded`, `failed` and `interrupted` (not `superseded`) as `Stop`,
`StopFailure` and `Interrupt`, and permission and form events as `PermissionRequest`.
OpenCode’s plugin sends `PreToolUse` from ordinary `tool.execute.before` calls; its question tool
continues to send `PermissionRequest`. When a root session goes idle after `session.error`, the plugin
sends `Interrupt` for `MessageAbortedError` and `StopFailure` with the error's message otherwise, in
place of `Stop`; idle straight after a `retry` status, which an abort during the retry wait leaves
without an error, also sends `Interrupt`. A later `busy` or `retry` status clears the error, since
the turn went on, and `ContextOverflowError` is ignored because OpenCode compacts and continues.
Synthetic message parts, which OpenCode writes itself, are not sent as prompts. Known subagent and older-turn lifecycle events are ignored.
OpenCode child (subagent) sessions report their tool activity under the root session and never send
`Stop`. An `idle` notification shows nothing: it only ends a turn whose `Stop` never came, and
after the same source's `Stop` it is ignored. A `Stop` whose `background_tasks` lists a running
`subagent`, or a running `shell` whose `command` does not look like a server, watcher or app
(judged from the first stage of the last command in an `&&`, `||` or `;` chain), is held: the
working indicator stays on and the turn completes on the next `Stop` without one, or after 30
minutes if none arrives. A manual `/compact` during the hold does not complete the turn. Claude's
`<task-notification>` and `<agent-message>` resume prompts start the working indicator but are not
recorded as user prompts.
Hooks lacking identity cannot provide complete stale-event protection. Legacy notifications without a hook event remain immediate.

Codex's default OSC title spinner provides a secondary completion signal for hook-identified
terminals: an observed working title must return to the same text without its spinner for two
seconds. New hooks or working titles cancel the pending fallback, and unknown titles do not imply
completion. After inferred completion, a matching late completion hook is acknowledged without
notifying again; renewed activity or a new prompt allows completion to notify again. Generic OSC
9/99/777 notifications continue to use the existing delayed fallback.

Any program can report its state in its own terminal with the Program Status Protocol
(`OSC 7501 ; state=idle|working|blocked|done|error : app=<name> [: kind=…] [: msg=<base64>] ST`,
and `state=clear` as it quits), as Codex 0.163, Claude Code 2.1.295 (`claude-code`), Antigravity
1.4 (`antigravity`), Grok Build (`grok-build`), Pi (`pi`), Mistral Vibe 3.0 and Devin do. Komla
answers the support query (`OSC 7501 ; ? ST`) that Claude Code, Antigravity and Pi send before they
report; on Windows only through the ConPTY it bundles, since Windows' own drops the answer.
tmux forwards neither, so in SSH workspaces the Remote Companion's PTY proxy runs the shell,
answers the query and carries the reports past tmux; hosts without the companion, and terminals
started before it was installed, rely on hooks. While a terminal's program reports, the reports
alone drive that terminal's working indicator, done, `input-required` (with the decoded `msg`, such
as Claude's "approve Bash: npm install") and `error`; `idle` after `working` ends the turn quietly, as programs
report a cancelled turn. The `app` is the attention source, matching the agent's hook `--source`.
Reports with an `id` are records of the program's own, such as a Claude background subagent's, and
don't change the terminal's state. A later `done` with a `msg` fills in a done shown without one,
as Claude may send its summary a moment after its done. Hooks naming a reporting terminal, or naming
no terminal when the one terminal of their workspace where their agent reports is unambiguous, then
only name the workspace, dismiss the terminal's attention at a user prompt, and record replies;
another agent's hooks there, as Grok runs Claude Code's, say nothing else. A notice sent by hand
(no `--event`) shows as usual. A `StopFailure` turns the turn's end into an error, whether it ends
`done` or `idle`, unless the program works again first. OpenCode 2 ends every
turn `idle`, never `done`: when the program's own hooks reach Komla, an `idle` that ends a turn
stops the working indicator at once, and a `Stop` or `StopFailure` arriving before it or within
1.5 seconds after shows the done or the error; an `Interrupt`, or no hook, leaves it quiet. When the program's own hooks
reach Komla, its `done` waits up to 1.5 seconds for the `Stop`, whose reply becomes the done's
text and whose `background_tasks` hold the done as above until the program works and is done again,
or for 30 minutes. `komla notify` drops a hook Grok Build runs (`GROK_HOOK_EVENT` is set) for
another agent's `--source`, as Grok also runs the hooks Claude Code, Codex and Cursor read, and
likewise a hook Cursor (`CURSOR_VERSION` and `CURSOR_PROJECT_DIR`) or Devin (`DEVIN_PROJECT_DIR`)
runs, as both run Claude Code's. It also drops `--source claude-code` hooks from print and SDK
mode (`CLAUDE_CODE_ENTRYPOINT` starting with `sdk`), such as a `claude -p` another agent runs;
`komla notify -- claude -p …` still reports such a run. A Claude Code background session
(`CLAUDE_JOB_DIR`) runs in Claude's daemon, which keeps the environment of the terminal that started
it, whatever session it runs. Claude can move a terminal's session there mid-turn, leaving the
terminal's `claude` to show it without reporting a status, so `komla notify` keeps the terminal each
interactive session's `UserPromptSubmit` and `Stop` went to, in `claude-sessions/` in Komla's data
folder, for 30 days. A background session whose transcript folder holds the `continued-in` record
of such a session reports to that session's terminal; hooks from any other background session,
such as an agent the daemon starts, are dropped. Komla's terminals don't inherit `CLAUDE_JOB_DIR` or
`CLAUDE_CODE_ENTRYPOINT` from the process that started Komla.

A program can also tell Komla how to resume it with the Program Resume Protocol (rev 0.5, `OSC 7577
; pid=… : time=… : argv=<base64>,… [: cwd=<base64>] : mac=<hex> ST`, or `clear=1` in place of
`argv`), as Pi, Copilot CLI 1.0.119 and Mistral Vibe 3.2 do. Each local terminal gets its own random
`OSC7577_TOKEN`, and Komla takes only reports whose `mac` is the SHA-256 of the body before `:mac=`,
then `:`, then that token, whose `time` is within 60 seconds and no older than the pid's last
report, and whose pid is running. Komla drops the token it inherited as it starts, so no process it
starts gets it, and background setup steps and other commands get none. A visible setup step's
terminal gets one, but Komla doesn't keep its reports, as the step starts its program again. WSL
terminals get none either, as their pids can't be checked. Komla keeps a report only when its
program is one an agent preset starts, matched by name; a launcher or shell a preset starts the
agent with, such as `npx` or `bash`, doesn't count. It saves it with the workspace by terminal, in
`workspaces.json`, which only the user can read. A report from a program no preset starts, such as
an editor the agent opens, leaves the agent's report alone. The program's `clear`, its own exit
while its shell runs on, closing its tab, or a new program starting in its terminal forgets the
report. Quitting Komla, stopping the workspace, or the terminal ending keeps it. Restarting the
workspace runs the primary terminal's saved command in the primary terminal, marked as the primary's
when saved, and every other saved command in its terminal's place in the workspace's saved layout,
or a tab of its own, with each argument quoted whole. Its other terminals, as shells, don't come
back, and the splits they were in close up; local and SSH workspaces do the same. A primary agent
without one, or whose `cwd` no longer exists, runs its preset's continue command, or a new session
when another tab resumes a session of the same agent; other commands whose `cwd` is gone, or whose
preset was removed, are skipped, though on an SSH host, whose folders are checked as the command
runs there, such a terminal starts and says the folder is gone. A command that fails to start is kept for the next restart. In an
SSH workspace, the companion's PTY proxy, which runs each terminal's shell on the host, offers the
token, passes on only the reports signed with it by a running program, and sends a signed `clear`
once that program exits while the shell runs on; it repeats the latest ones, signed with the time
then, whenever a client attaches. The token is derived from the terminal's id with a key of the
installation's, `program-resume.key`, readable by the user alone, and the commands run on the host.
The host's clock has to be within a minute of this computer's. See
`docs/adr/0014-resume-agents-from-the-commands-they-report.md`.

Codex 0.161 and later run every session's hooks in one shared `codex app-server` process, with the
environment of the terminal that started it, so a Codex hook's `terminalId` and `workspaceId` may
belong to another session. Komla places a `--source codex` hook in the workspace matching its `cwd`,
and keeps its terminal only if that terminal belongs to the workspace. While Codex reports in a
workspace, the reports drive its terminals' working indicators, `input-required` and `error`, and
Codex's hooks no longer do. Codex reports `working` until its background terminals exit, then `done` (0.164) or `idle`, and
the terminal spins until then and shows a done, as Codex before 0.164 ends every turn `idle`. Codex
also reports `working` a moment as it starts, within a second of its first report, which shows
nothing unless a `UserPromptSubmit` arrives meanwhile, as when it starts with a prompt. A
`UserPromptSubmit` binds its session to the terminal there that reported `working` without a
session yet. A turn whose `PreToolUse` command looks like a server or watcher ends at its `Stop`
(done) or `Interrupt` (quiet), and so does every later turn of the session while the server keeps
Codex `working`. An `Interrupt`, a confirmed Esc, or an `idle` within 2 seconds of an Esc or
Ctrl-C ends a turn without a notification. Codex killed before it could report `clear` counts as
quit once Enter, Ctrl-C or Ctrl-D finds another foreground process in its local terminal. Hooks
still name the workspace and record replies, and when they arrive first, the `Stop`'s reply and the
command a `PermissionRequest` names become the text of the done and the input-required.

Remote delivery retains the latest prompt start separately from subsequent events and delivers the
start first, so coalescing during a disconnect does not lose turn identity. The companion opts into
`X-Komla-Hook-Pending: retry`: HTTP 202 means completion or a named permission request is still
settling or being persisted, not acknowledged. It retains that event for retry while allowing newer activity to replace it; HTTP 200
acknowledges durable acceptance. Clients without this header continue waiting for acceptance.

`komla notify [<title>] -- <command>` runs a command with the terminal's input and output and
reports it as the `command` source: `UserPromptSubmit` without a prompt when it starts, then `Stop`
titled Done, `StopFailure` titled Failed with the exit code, or `Interrupt` when it fails after
Ctrl-C. A title replaces Done and Failed. It passes SIGTERM and SIGHUP on to the command, exits with
the command's exit code, and the command still runs when Komla can't be reached. Komla treats the
`command` source as no agent: its turn end stops only its own spinner, it marks the terminal
`commandActive` while nothing else works there, and it runs no `agent.done` hooks or agent
telemetry.

## Confirmed settings

Agents should use `komla settings`; the CLI carries project context and keeps these resources
independent of the MCP enablement setting:

```text
komla settings get|apply actions --scope global
komla settings get|apply actions --scope current-project
komla settings get|apply actions --project <name-or-id>
komla settings get actions --scope all
komla settings get|apply workspace-setup [--project <name-or-id>]
komla settings preview workspace-setup [--project <name-or-id>] [--file <path>]
komla settings get|apply automations [--scope scratch | --project <name-or-id>]
komla settings get automations --scope all
komla settings get|apply appearance
```

`komla settings schema <resource>` (`GET /settings/<resource>/schema`) prints the fields a settings
file takes, with their limits, defaults and descriptions, rendered from the Zod schema Komla
validates it with; `--json` prints the JSON Schema. The descriptions live on the schemas as
`.meta({ description })`, so the agent guides keep only when and how to use a resource. Status bar
items add what their commands print. Quick Commands, Workspace Setup, automations and appearance
answer `SCHEMA_UNAVAILABLE` naming their guide, because Komla checks them beyond their HTTP
schemas.

The CLI resolves the scoped transport internally. Project Setup uses one environment-independent
workflow for local, SSH, and SSH Local-copy terminals; its destination values select where each
step runs.
Self-integration likewise uses one set of instructions, with a short section for SSH hosts.

No identity header or `cwd` is needed from a managed terminal. Unmanaged callers may use the
unscoped origin routes with `X-Komla-Terminal-Id`, or a URL-encoded `cwd` fallback. The SSH gateway
scopes workspace and remote-path identity to the forwarded host.
Apply commands remain open while Komla presents an in-app confirmation dialog. Komla activates the
app, restores and shows the resolved workspace window, and focuses it when dispatching that dialog.
The input is the complete desired state for that resource. JSON CLI output uses stable domain
results and errors rather than MCP response envelopes.

Once the user applies `status-items`, `sidebar-panels` or `plugins`, Komla runs each new or
changed item's `command` and `popoverCommand` and panel's `command` once where it will run them:
on this computer once for `local`, for one workspace for `local-per-workspace`, and otherwise in
one workspace on this computer and one on each connected SSH host, among those that show it. It
never runs buttons or hooks, which may change things, nor anything before the user approves it,
and it logs in to no host. The result's `checks` lists each run under `runs`, with `ranOn`,
`workspace`, and an `error` for one that failed, which `failed` counts, or `stillRunning` for one
apply stopped waiting for after 60 seconds, which runs on to its own timeout unreported.
`notConnected` names the SSH hosts that weren't connected, where nothing ran; `notChecked` the
items and panels that couldn't run for another reason, such as no workspace showing them, with
why; and `error` why Komla couldn't check them at all. A failed check leaves the settings applied and the exit status 0, so
the agent fixes the command and applies again.

`plugins` lists the folders in `~/.komla/plugins/` with a `komla-plugin.json`, each with its
`state` (`on`, `off` or `changed`) and the status bar items and hooks it adds, and under `invalid`
the ones Komla can't read, with why, so each id is listed once. Apply takes
only the plugins to change, as `{"plugins": [{"id": "github-prs", "enabled": true}]}`, and the
confirmation lists every command a plugin turned on runs. An entry with a `manifest` writes it as
the plugin's `komla-plugin.json`, in a new folder `<id>` for a new plugin, so an agent on an SSH
host can make a plugin too; scripts a plugin ships still have to be copied to this computer. Turning one on records a digest of its
files, so a plugin whose files change shows as `changed` and stops until it is turned on again (ADR
0007). `komla settings schema plugins` also prints the manifest's fields.

Appearance covers the theme, a custom theme's colors, the accent color and the corner radius, and
it is the same in every project. GET responses include the read-only built-in `themes` and any
`problems` with the current custom theme; callers omit both from PUT bodies. Komla rejects
unreadable custom themes with `INVALID_APPEARANCE`, listing each problem in `details`. While the
confirmation is open, the window previews the proposed appearance without saving it until the
user applies it. With Match system appearance on, GET reports the theme showing, and PUT replaces
the light theme for a light theme and the dark theme otherwise; its result reports the theme it
replaced.

`komla settings preview workspace-setup` accepts the same complete JSON as apply on stdin or
from `--file`. It validates the proposal without asking for approval, running commands or saving
changes. The `local` and `ssh` arrays list steps in launch order, with timing, execution location
and any detected warnings. The primary agent has a null `stepIndex`. Other indices are zero-based.
With no SSH hosts, `ssh` is null. SSH automations skip setup. Preview does not test commands,
check secret contents or connect to a host.

For preview and apply, a step can specify `scope` (`all`, `local` or `ssh`) together with `runOn`
(`workspace` or `this-computer`) in place of `destination`. For example,
`"scope": "all", "runOn": "this-computer"` uses the local workspace or an SSH workspace's Local
copy. GET continues to return `destination`. Use only one format per step. Omit
`scope` and `runOn` for browser and note steps. Agents and Saved Prompts require `workspace`.

Workspace Setup GET responses include read-only `setupCapabilities`: the current execution
environment and SSH availability. Whether new workspaces start on an SSH host is marked separately
from SSH being merely configured. The SSH capability also reports whether project Terminal Commands run in the SSH Local
copy, and whether a Local copy can run for the SSH host the setup targets (`localCopySupported`): it
can't on Windows, or when rsync is missing on this computer or the SSH host. Callers omit this metadata from PUT bodies.

## SDK

`@komla/sdk` (`packages/sdk/`) is a typed TypeScript client for the same Komla Operations the typed
CLI commands run, for scripts, hooks and, later, plugins ([ADR 0008](adr/0008-a-typed-sdk-over-komla-operations.md)):

```ts
import { connectKomla } from '@komla/sdk';

const komla = connectKomla({ capabilities: ['workspace.tag'] });
const { workspaces } = await komla.workspace.list();
await komla.workspace.progress({ label: 'CI running' }, { workspace: workspaces[0].id });
```

Each method is one operation, named by its type: `komla.workspace.tag(input)` sends
`{ "type": "workspace.tag", ...input }`, which `komla tag` also sends. `komla.execute(request)` sends
a request as it is. Results and errors are the ones `--json` prints: a call resolves to the result
and throws a `KomlaError` with Komla's `code`, `message`, HTTP `status` and `details`. The SDK adds
`CAPABILITY_NOT_DECLARED`, `INVALID_CAPABILITY`, `KOMLA_NOT_RUNNING`, `KOMLA_UNREACHABLE` and
`UNEXPECTED_RESPONSE`. A call's `{ workspace: id }` acts on that workspace, as `--workspace` does.
A call that changes nothing (`context.get`, `agent.presets`, `workspace.list`, `project.list`, `tag.list`) waits
10 seconds for Komla, as the CLI does; the SDK doesn't time out others, which Komla may have
carried out already. A change whose answer breaks off throws `UNEXPECTED_RESPONSE`, as it may have
run. The types don't show that `workspace.snooze` needs `until` or `untilNotified`, and
`status.set` needs `text` or `segments`; Komla answers `INVALID_OPERATION` with the issues.

`komla.workspace.notify({ title, body, kind, color, badge, icon, iconColor, source })` shows a
notification as `komla notify <title>` does (see [Notifications](#notifications)): `kind` is
`input-required`, `turn-complete`, `error`, `idle` or `generic` (the default), and `icon` is SVG
markup or an image data URL. It goes on the calling terminal's pane, or only the workspace's card
for a named workspace. While the user has turned the hooks endpoint off it is refused with
`NOTIFICATIONS_DISABLED`, as `komla notify` is. `connectKomla` run from a hook (`KOMLA_HOOK_ID` is
set) sends `source: "hook"` unless the call names one, so the notification sets off no hooks.
Agents' lifecycle hooks (`--event`) aren't an operation and stay on `/api/v1/notify`.

A client lists in `capabilities` the capabilities it uses beyond reading, from the ids in
Settings → Agent access (`KOMLA_CAPABILITIES`). It refuses any other
operation with `CAPABILITY_NOT_DECLARED` before sending it, and its type has no method for one. So
code that shows outside text, such as a pull request title, can't be turned into code that
launches an agent. A client that declares nothing can read, and do what the CLI does without a
capability: `workspace.notify`, `workspace.wake` and `status.refresh`. `agent.launch` needs
`agent.launch.tab` or `agent.launch.workspace` by its `destination`. Komla still checks each
capability the user turned off.

`connectKomla` finds Komla as the CLI does. In a managed terminal on an SSH host it uses the tmux
session's `KOMLA_API_URL`, `KOMLA_TERMINAL_ID` and `KOMLA_WORKSPACE_ID` and reads them again before
each call. Otherwise it uses those variables from the process. Without them it reads the `port`
file in Komla's data folder: `KOMLA_DATA_DIR`, else the folder above the `bin` (or `helpers/bin`)
that `KOMLA_CLI` sits in, else `~/.komla`. It then sends the caller's folder as `cwd`, and finds
Komla again after a call it couldn't reach. That helps a route found by the port file, as Komla may
restart on another port; `KOMLA_API_URL` names the same route again. It posts to
`/api/v1/commands` with the headers and `cwd` query described under
[Confirmed settings](#confirmed-settings), and `X-Komla-Target-Workspace-Id` for `workspace`. It
doesn't search the companion routes on an SSH host outside every workspace, and it doesn't queue
commands or notifications while Komla is away; the CLI does both. `komla settings` isn't a Komla
Operation, so the SDK doesn't cover it yet.

`createKomlaClient({ transport, capabilities })`, from `@komla/sdk/client`, uses no Node APIs, and
`httpTransport({ route })` takes a route of the caller's own. The request and result types in
`packages/sdk/src/generated.ts` are rendered from the Zod schemas Komla validates requests with
(`schema.ts`), the result schemas (`result-schema.ts`) and the capability table
(`capabilities.ts`) in `src/main/services/komla-operation/`. The operation service checks
capabilities from that table, and its return types come from the result schemas.
`tests/main/services/komla-sdk-types.test.ts` fails while the generated file is out of date, and
`npm run generate:sdk` rewrites it. `komla-operation.service.test.ts` checks every result it
produces against its schema.

## MCP

### HTTP setup

#### Claude Code

Add the MCP server via CLI:

```bash
claude mcp add --transport http --scope user komla http://localhost:52863/api/v1/mcp
```

The `--scope user` flag ensures the MCP server is available in all workspaces, not just the current directory.

Or manually add to `~/.claude.json`:

```json
{
  "mcpServers": {
    "komla": {
      "type": "http",
      "url": "http://localhost:52863/api/v1/mcp"
    }
  }
}
```

**Note:** Komla must be running for the MCP server to work.

#### Codex CLI

Add the MCP server via CLI:

```bash
codex mcp add komla --url http://localhost:52863/api/v1/mcp
```

Or manually add to `~/.codex/config.toml`:

```toml
[mcp_servers.komla]
url = "http://localhost:52863/api/v1/mcp"
```

#### Other MCP clients

If your client supports MCP over HTTP, use:

```text
http://localhost:52863/api/v1/mcp
```

Example generic JSON shape:

```json
{
  "mcpServers": {
    "komla": {
      "type": "http",
      "url": "http://localhost:52863/api/v1/mcp"
    }
  }
}
```

### Tools

#### `spawn_agent_in_new_workspace`

Spawn an AI coding agent in a new isolated Komla workspace. Branches from the project's configured base branch (e.g. main), or from the calling workspace's current branch with `fromCurrentBranch`. Only use when the user explicitly requests it.

| Parameter           | Required | Description                                                                              |
| ------------------- | -------- | ---------------------------------------------------------------------------------------- |
| `cwd`               | Yes      | Current working directory of the calling agent. Used to derive the project automatically |
| `name`              | No       | Workspace display name. Defaults to branch name                                          |
| `description`       | No       | One sentence summary of the work                                                         |
| `branchName`        | No       | Branch name for the worktree. Will be prefixed with project's default prefix if needed   |
| `initialPrompt`     | No       | Prompt to pass to the AI agent on startup                                                |
| `fromCurrentBranch` | No       | Branch from the calling workspace's current branch; uncommitted changes are not copied   |

**Example usage in Claude Code:**

> Create a Komla workspace for the "komla" project with branch "feature/new-feature"

#### `set_status_item`

Show a short status in Komla's status bar while the calling workspace is open, such as test results, a build or deploy state, or the pull request for the work. `komla status set <id> <text>` and `komla status clear [id]` are the CLI forms. Setting an id again replaces its item. Items live until Komla quits; a workspace shows at most 20. For something that stays on the workspace's card, saved with it, use `komla mark`.

| Parameter         | Required | Description                                                                               |
| ----------------- | -------- | ----------------------------------------------------------------------------------------- |
| `cwd`             | Yes      | Current working directory of the calling agent                                            |
| `id`              | Yes      | Up to 40 letters, digits, dots, dashes and underscores, such as `tests`                   |
| `text`            | No       | What the item shows, up to 60 characters. Omit it to clear the item                       |
| `tone`            | No       | `success`, `warning`, `error` or `info`, shown as a dot in the theme's color              |
| `style`           | No       | `pill` shows the item on a tinted pill, as the agents item is                             |
| `tooltip`         | No       | Longer detail shown on hover, up to 500 characters                                        |
| `link`            | No       | HTTP(S) URL the item opens in the default browser when clicked                            |
| `popover`         | No       | A sandboxed HTML page shown in a popover on click; `link` then shows as a button below it |
| `popoverMarkdown` | No       | Plain Markdown in place of the page, for a line or two of text                            |

#### `spawn_agent_new_tab`

Spawn a new AI agent in a new tab within the current Komla workspace. Only use when the user explicitly requests it.

| Parameter | Required | Description                                    |
| --------- | -------- | ---------------------------------------------- |
| `cwd`     | Yes      | Current working directory of the calling agent |
| `prompt`  | No       | Prompt to pass to the new AI agent             |

#### `open_browser_preview`

Offer the user a page, as `komla preview` does: the workspace asks whether to open it in the default browser or in Komla's browser, and the globe button marks it.

| Parameter | Required | Description                                                                          |
| --------- | -------- | ------------------------------------------------------------------------------------ |
| `cwd`     | Yes      | Current working directory of the calling agent                                       |
| `url`     | No       | HTTP(S) URL of the page; required unless `open` is set                               |
| `open`    | No       | Open the page in Komla's browser now, or without `url`, show the workspace's browser |

#### `request_secret`

Ask the user for a value, as `komla secret ask` does, and wait for their answer. It returns only
whether the value was written.

| Parameter | Required | Description                                                         |
| --------- | -------- | ------------------------------------------------------------------- |
| `cwd`     | Yes      | Current working directory of the calling agent                      |
| `file`    | Yes      | The file to write, relative to the workspace's folder, such as .env |
| `name`    | No       | The variable to set in that dotenv file; without it, the whole file |
| `reason`  | No       | One line on why the agent needs it, which the user reads            |

#### `set_workspace_title`

Set or update the title for an existing Komla workspace by matching the agent's current working directory.

| Parameter | Required | Description                                                                          |
| --------- | -------- | ------------------------------------------------------------------------------------ |
| `cwd`     | Yes      | Agent current working directory (can be the workspace root or a nested subdirectory) |
| `title`   | Yes      | Concise workspace title to display in the Komla sidebar                              |

**Example usage in Claude Code:**

> Set workspace title to "Fix MCP title updates" for cwd `/Users/me/.komla/worktrees/komla/agent-mcp-title`

### Outside Agents

An agent that runs outside Komla's terminals, such as a chat bot on another machine on your
tailnet, calls MCP on remote control's server instead, at `https://<computer>.<tailnet>.ts.net/remote/mcp`
(Settings › Remote copies the address), with an Agent Token as
`Authorization: Bearer komla_agent_…`. Approve one under Agent tokens in the desktop's
Settings › Remote, or under Agent access in the remote control page's Settings: name the agent, pick its projects,
where it may work (SSH hosts only, unless you let it reach this computer too) and how long it
works, up to never expiring. When the SSH host under Where agents here start workspaces has direct access on,
it serves the same tools itself at `https://<host>.<tailnet>.ts.net:<port>/remote/mcp`, which keeps
working while your computer is off; Settings › Remote gives a token limited to SSH hosts that
address. A revoke reaches that host the next time Komla connects to it. See
[ADR 0013](adr/0013-outside-agents-reach-komla-through-remote-control.md).

| Tool               | What it does                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `list_projects`    | The token's projects, by id and name                                                                                         |
| `list_workspaces`  | Their workspaces: id, name, project, branch, whether the agent works, and the attention it shows                             |
| `launch_workspace` | Starts an agent in a new workspace: `project` and `prompt`, and optional `name`, `description`, `branch`, `agent` and `mode` |
| `workspace_status` | One workspace's state, by the id `launch_workspace` gave                                                                     |

A launch starts only the modes you let agents start. A token for SSH hosts only, and every token
while Allow access to this computer is off in Settings › Remote, sees and starts only workspaces on
SSH hosts. `project.list`, the operation `list_projects`
runs, is also open to the SDK.

## Architecture

```
typed CLI ──┐
MCP adapter ┼─► Komla Operations ─► workspace, agent, preview, and settings services
@komla/sdk ─┘
```

Electron owns context resolution, preset and mode selection, validation, authorization, workspace
lifecycle, persistence, and UI effects. The Rust executable parses commands, carries managed
terminal context, and renders results; it does not duplicate those business rules, and neither does the SDK. MCP
enablement controls the MCP adapter only. Individual Agent Capability controls apply consistently
to typed CLI commands, their MCP equivalents and SDK calls.

The HTTP MCP server runs inline in Komla's HTTP server on port 52863 using Streamable HTTP. The
installed executable exposes the same adapter over stdio with `komla mcp`.

In a managed terminal on an SSH host, `komla title`, `snooze`, `wake`, `tag`, `untag`, `mark`,
`unmark` and `trash` queue when Komla can't be reached, because it is away or a sandbox blocks the connection, and
answer `Komla couldn't be reached, so this waits on the host until it can.` (`{"queued":true}` with
`--json`). A command run while earlier ones still wait queues behind them, answering `Komla hasn't
received earlier commands from this host yet, so this waits behind them.`, except that while the
companion's desktop answers it first gives the companion up to 5 seconds to deliver them and the
hooks written before it, then goes to Komla directly. The CLI writes the request it would have sent, with the terminal's context and the time,
to `outbox/` beside the companion's hook inbox, readable only by the user. The companion posts the
outbox to `/api/v1/commands` in order once its desktop answers, interleaved with hooks in the order
both were written; on a tie the command goes first, and a command waits for older hooks for at
most 30 seconds of the desktop answering. It sends `X-Komla-Queued-Ms`, how long the
command waited by the host's clock, from which Komla counts a relative snooze by its own. Komla
runs each as any other operation. The companion drops a command Komla rejects, such as a snooze
that ran out. It retries a server error, backing off to a minute and giving up after ten tries,
and a 404, as for a workspace created on the host that Komla hasn't added yet, every 10 seconds
for a minute. A command the user turned off is refused instead of queued, with the `CAPABILITY_DISABLED`
message the desktop wrote to the companion's config as `turnedOffCommands`, which it rewrites when
the setting changes. See [ADR 0006](adr/0006-queue-agent-commands-on-the-ssh-host-while-komla-is-away.md).
`komla workspace list` on an SSH host that can't reach Komla lists the workspaces whose manifests
are on the host, newest first, without the tags, links, attention and agent state only the desktop knows,
and says so on stderr.

`komla progress`, `tag --spinner` and `mark --spinner` never queue, as progress ends with Komla: they
fail while Komla can't be reached, and while earlier commands still wait on the host, rather than overtake commands
that might undo them.

Komla's HTTP server listens on 127.0.0.1 only and answers only requests whose `Host` header is an
IP address or `localhost` or a `.localhost` name, on any port, since SSH tunnels arrive through
other ports. Others get 403, so
a web page that points its own domain at 127.0.0.1 (DNS rebinding), such as a site open in Komla's
browser, can't reach the API. Every route also refuses requests with an `Origin` header or a
`Sec-Fetch-Site` other than `none`, which browsers send for web pages and Komla's own clients and
agents' MCP clients don't, so pages reaching Komla through an SSH host's gateway, which rewrites
`Host`, are refused too. Browser-based MCP clients, such as the MCP Inspector, can't connect.

On SSH hosts, enabling MCP configures each agent to launch `~/.komla/helpers/komla mcp` over
stdio rather than a tunnel URL, because agent configuration files are shared by every Komla
installation that uses the host. Inside a managed terminal the adapter re-reads the tmux session
environment before each request, so calls reach whichever desktop currently owns the terminal.
When no desktop can be reached, the adapter answers `initialize` and `tools/list` itself, offering
only `spawn_agent_in_new_workspace`, which creates the worktree on the host and starts the calling
workspace's agent in tmux, using the agent command saved in that workspace's manifest; the next
device to connect adds the workspace. Other tools report that Komla isn't connected. Requests go
back to Komla once a desktop reconnects; Komla's MCP endpoint is stateless, so no new handshake is
needed.

## Development

The adapters are implemented in `src/main/services/http-server/`: `router.ts` matches each request
to one of `routes/`, and `mcp-tools.ts` registers the MCP tools. `http-server.service.ts` keeps the
server's lifecycle and port file. Typed requests delegate to `KomlaOperationService`. The MCP
transport creates a stateless `McpServer` and `StreamableHTTPServerTransport` per request, then
delegates its tools to the same operation module. Rules stay out of the adapters: hook acceptance
lives in `notification-delivery.service.ts`, settings in `settings-management.service.ts` and
approvals in `settings-approval.service.ts`.
