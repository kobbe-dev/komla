# Komla Automations

For a follow-up in this same Codex conversation, run
`komla terminal schedule --in 2h "Check CI and summarize failures."`.
This sends the prompt once, automatically targeting the calling terminal.
Use `--every 24h` for repeated input or `--cron '0 9 * * 1-5' --timezone Europe/Oslo`
for a calendar. Use `komla terminal schedule list --json` and
`komla terminal schedule delete <id>` to inspect or cancel. Confirm the returned
ID before reporting success. The terminal must stay alive. SSH owners work
while disconnected. For a fresh workspace on each run, use the following workflow.

A workspace automation starts one or more agents on a schedule. Each run creates one workspace for the
whole group in a project or in Scratch. Give each agent a complete prompt it can follow unattended.
Change automations with `komla settings apply automations`, following the steps in
`komla skill customize` or `komla skill project-setup`, which show the user each change first.

`komla settings get automations` lists the current project's automations, the `targets` they can
run on and the `agents` they can start; `--scope scratch` lists those that run in Scratch
workspaces instead, `--project <name-or-id>` targets another project from `komla projects`, and
`--scope all` (get only) lists every project's and Scratch's automations together. Apply
`{"automations": [...]}` alone, with the same `--scope` or `--project`: every automation to keep,
with its `id`, and new ones without one. An automation left out is deleted.

Some ideas: every morning, fix what broke in the last CI run on main; every Monday, update
dependencies; every night, find flaky tests; every Friday, draft a changelog from the week's merged
pull requests; every morning, summarize what changed overnight.

Work tied to one project belongs in that project, where the agent has its code, and `gh` and
`komla launch` know where they are. A Scratch workspace suits a run that isn't, such as a summary
across several projects, research, or an inbox that feeds more than one project. It starts with
nothing, so its prompt names every repository, folder or service it reads, and `komla launch` needs
`--project`.

## Multiple agents in one workspace

Use one automation with a `team` when the assignments are known in advance. Scheduled runs and
**Run now** start the agents together in separate terminal tabs. The primary gets focus. Each
agent shares the working directory and, in a Git project, the branch and index. Give them
independent tasks and distinct output files. No agent waits for another to finish.

For example, read `komla settings get automations --scope scratch --json` for a weekly growth
review. Replace the example paths with paths the target can read and choose terminal preset IDs
from `agents`. Include this entry alongside every existing Scratch automation the user wants to
keep in `automations.json`.

```json
{
  "automations": [
    {
      "name": "Weekly growth review",
      "target": { "kind": "local" },
      "schedule": { "cron": "0 9 * * 1", "timeZone": "UTC" },
      "prompt": "Compare onboarding in /projects/web and /projects/desktop. Write friction points to activation.md.",
      "presetId": "<activation preset id>",
      "team": {
        "primary": { "id": "activation", "name": "Activation" },
        "additional": [
          {
            "id": "demand",
            "name": "Demand",
            "prompt": "Read /research/feedback and summarize recurring requests with sources in demand.md.",
            "presetId": "<demand preset id>"
          }
        ]
      }
    }
  ]
}
```

Run `komla settings apply automations --scope scratch --file automations.json` and wait for the
user to approve or cancel. For a project, use `--project <name-or-id>` on both commands.

- Keep the primary's `prompt` and launch settings on the automation. Put only its `id` and `name`
  in `team.primary`. Give each additional agent its own prompt and launch settings. Each can use
  a different `presetId`, `launchModeId`, `reasoningLevelId` and `extraArguments`.
- Choose a unique ID and name for each agent. Keep IDs stable across edits. To change the team,
  send the complete team. Omitting `team` preserves it. Send `"team": null` to keep only the primary.
- Local Git project runs also launch configured Workspace Setup steps. Avoid duplicating those
  agents in the team. SSH teams require an updated host CLI and skip desktop Workspace Setup.

## Separate workspaces for tasks discovered during a run

A run has the `komla` CLI too, so it can hand work out: go through new GitHub issues, a customer
feedback inbox or an error tracker, and `komla launch` an agent in its own workspace for each item
worth fixing or looking into. It should skip items it launched before, by a mark it puts in each
workspace's `name`, and launch only a few at a time. When items come from more than one source, or
the user wants them grouped, it can tag each workspace with where the item came from, such as "Bug"
or "Feedback", reusing a tag from `komla tags`.

```json
{
  "automations": [
    {
      "name": "Triage issues",
      "prompt": "Go through the GitHub issues opened in the last day. For up to 5 worth fixing or looking into, skipping any whose `#<number>` is already in a workspace `name` from `komla workspace list --all --json`, run `komla launch --name \"<a few words> #<number>\" \"<prompt>\"`, ending each prompt with: keep `#<number>` in this workspace's name. Don't comment on GitHub.",
      "target": { "kind": "local" },
      "presetId": "<preset id>",
      "launchModeId": "<mode id>",
      "schedule": { "cron": "0 7 * * *" }
    }
  ]
}
```

## Automation fields

- `prompt`: a prompt that changes code should commit on the run's branch and not push, unless the
  user asks for more. A Scratch run has no repository, so one that changes code hands it to a
  project with `komla launch --project`.
- `target`: one from `targets`. `{"kind": "local"}` runs while Komla is open on this computer; an
  SSH host without a `problem` runs from its cron, also while this computer is off.
- For a fresh workspace **once**, set `schedule` to `{"cron":"@in 2h"}` or use
  `{"cron":"@once 2027-06-15T09:00:00+02:00"}`. It retires after one attempt,
  including Run now. For a fixed interval use `{"cron":"@every 24h"}`. Use
  whole minutes, hours or days from 1m through 365d. Preserve the saved
  timestamp returned by get when keeping an existing interval.
- Calendar schedules use a five-field `cron`, read in `timeZone`, such as `Europe/Oslo`, or this computer's.
- `presetId` and `launchModeId`: an agent's `id` and one of its `modes`, from `agents`. Nobody
  answers permission prompts during a run, so an agent that stops to ask waits until the user opens
  the workspace. A mode with `skipsPermissionPrompts` never stops but acts on its own; an auto
  mode asks rarely, and a sandboxed one can block the network a task needs. Unless the user named a mode,
  offer the choice, recommend skipping prompts for a task that changes files, and apply after they
  choose.
- `reasoningLevelId`: one of the agent's `levels`, from `agents`, for its effort, or whatever the
  agent's levels pick, such as a model; `""` goes back to the agent's default.
- `extraArguments`: arguments each run adds after the mode's and the level's, such as
  `--model opus`, on one line; `""` removes them. Arguments that skip permission prompts count as a
  mode that does.
- `startBranch`: the branch runs start from, instead of the project's target branch; `""` goes back.
  A Scratch workspace has no branches.
- `enabled` and `missedRunGraceMinutes`: whether it runs, and how late a run missed while Komla or
  the host was off may start (0, 30, 60, 180, 720 or 1440).

Settings history doesn't record automations. After a change, tell the user they can run, change or
delete them under Settings → Automations.
