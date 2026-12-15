---
name: komla
description: Komla's `komla` CLI, for when the user asks Komla to start an agent in a new workspace or tab, and to preview a page or dev server, open a folder, get a secret such as an API key from the user, or title, tag, snooze, link, trash or move this workspace to another machine. Also for setting up this project in Komla or changing its settings, such as Quick Commands, hooks, status bar items, the theme or agents it runs on a schedule. Not for the project's own setup or scripts outside Komla.
---

# Use Komla

Komla terminals have `komla` on PATH and its absolute path in `KOMLA_CLI`; when `komla` isn't found,
run `"$KOMLA_CLI"` (PowerShell: `& $env:KOMLA_CLI`). Other terminals on a computer with Komla work
too: run `~/.komla/bin/komla` (Windows: `& "$HOME\.komla\bin\komla.exe"`), or `~/.komla/helpers/komla`
on an SSH host Komla uses. It reaches Komla while the app is open. When a sandbox blocks a `komla`
command's network access, ask the user to approve running it again with network access.

Outside a Komla workspace, nothing is "this workspace", so name what a command acts on:
`komla launch --project <name>` (or `--scratch`) starts an agent in a project's new workspace,
though from inside a project's folder Komla finds the project itself; and `--workspace <id>`, from
`komla workspace list --json`, points `title`, `tag`, `snooze`, `preview`, `terminals` and the other
workspace commands at one. `--here` needs a Komla terminal.

```sh
komla launch "Fix the flaky login test"   # an agent in a new isolated workspace; --here opens a tab
komla launch --scratch "Prototype it"     # a projectless Scratch workspace, here or on an SSH host
komla launch --draft "Fix the login test" # fills in New Workspace for the user to start, starting nothing
komla launch --here -- claude --model opus "Fix it"  # starts the agent from that command, as typed
komla launch --host build-box "Fix it"    # picks the machine a new workspace starts on; local is this computer
komla preview http://localhost:3000       # offers the user the page; --open only if they asked for Komla's browser
komla secret ask API_KEY --to .env --reason "Run the webhook tests"  # the user gives a key in Komla, which writes it
komla tags                                # the user's tags, to reuse one before making another
komla tag "Blocked"                       # says on its card what it waits on; komla untag takes it off
komla snooze 2h                           # hides this workspace until then; komla wake ends it
komla snooze --until-notified             # until its next notification, such as your turn's end
komla workspace list --json               # every workspace's id, branch and tag, dont do unless user wants this
komla trash                               # moves this workspace to the Trash when your turn ends
komla trash --workspace <id>              # moves another workspace to the Trash
komla trash --permanently --workspace <id>  # DESTRUCTIVE: deletes a workspace already in the Trash for good; only when the user asks
komla workspace move --host build-box     # when the user asks to move the work: continues it there, this conversation too, when your turn ends
komla workspace link <id>                 # links another workspace, by its id, under linked-workspaces/
komla open ~/notes                        # opens a folder on this computer in Komla; no agent
komla title "Login fix" --description "Fix the flaky login test"
komla terminals                           # this workspace's terminals, and what each agent is doing
komla read <terminal>                     # what another terminal shows
komla send <terminal> "Recheck the fix"   # types it in and submits it once the user allows it; --wait waits for its turn
komla wait <terminal>                     # until its turn ends or it needs the user; never sleep
komla run --split below -- npm test       # runs it in a pane the user can watch; --wait exits as it did; not for agents
komla desktop run -- <app command>        # on an SSH host, shows the app on a virtual desktop
```

`komla <command> --help` shows a command's options and examples, such as `--from-current-branch`
for `komla launch`, which branches a new workspace from this one, and `--branch <name>`, which
opens a branch the project already has as it is rather than starting a new one; `komla --help`
lists every command.

Rules:

- Keep tags to a word or two, since a card has little room, and reuse one `komla tags` lists, such
  as "Blocked", before you make one.
- Komla already notifies the user about your turns. `komla notify` is for the Quick Commands,
  hooks and status bar items the guides set up, or if you want to add some custom notification to a process you run for them.
- A `linked-workspaces/` folder in the workspace holds other workspaces linked to it, such as the
  repository an API lives in; read and edit them there when a task spans them. Link or unlink one
  with `komla workspace link` or `unlink` when the user asks to work across workspaces.
- An agent you start with `komla launch --here` prints its terminal id. Put its whole task in the
  launch's prompt, `komla wait` on it instead of sleeping, and `komla read` its result before you
  report it. When `wait` says it's blocked, it waits for the user: read its question and ask them,
  don't answer it for them. A timeout means it's still working, so wait again.
- When you need a secret the user has, such as an API key or token, ask for it with `komla secret
  ask`, never in the chat, and never print, echo or read back the value or the file it went to;
  use the variable or the file. Ask for a value with line breaks, such as a private key, as a whole
  file with `--file`. When the user dismisses it, go on without the value.
- Run `komla desktop run` only when the user asks to see a GUI app, such as an Electron app, that
  runs on a Komla SSH host. Elsewhere the app opens as usual and needs no `komla`.

## Settings and project setup

To set up this project in Komla or change its settings, first run `komla skill <guide>` and follow
it:

- `customize`: hooks, keyboard shortcuts, the terminal, agent presets, and which guide covers
  anything else.
- `project-setup`: Setup helpful quick Commands and Workspace Setup for this project.
- `integrations`: custom status bar items, sidebar panels and plugins.
- `automations`: agents Komla starts on a schedule. Use one automation for multiple agents in
  a shared workspace.
- `appearance`: custom theming and accent color.
