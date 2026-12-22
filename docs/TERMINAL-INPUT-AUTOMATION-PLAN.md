# Terminal input automation

Implementation notes. Schedules live in the PTY owner for the lifetime of the session. On SSH both the native PTY and the tmux proxy stay running without a viewer. Their private local socket handles CLI and desktop requests. A single owner serializes delivery and checks the foreground group again before Enter. This supersedes the initial proposal to install host cron jobs. Desktop settings apply to new remote panes when launched. See [CLI usage](CLI.md#terminal-input-automation).

Start with an agent asking to be prompted again in two hours, in the same conversation.

```sh
komla terminal schedule --in 2h "Check the build and follow up on failures."
```

This creates one reminder, submits the text with Enter once, then retires the reminder. No terminal lookup, name, cron expression or manual deletion is required. The desktop equivalent is the pane's right-click menu → More → Schedule Input… → Once → In → 2 hours → enter prompt → Schedule once. Show the resolved date, time, zone and destination before saving. Explain that delivery sends input and cannot guarantee the agent completes the task.

## Delivery order after review

1. Establish identity, authorization and safe delivery before exposing creation. Never use a caller-supplied ID as proof of identity.
2. Ship one-time local CLI reminders with expiry, cancellation and cleanup.
3. Support detached operations on both native SSH PTYs (the default) and tmux.
4. Add intervals and calendar schedules, then the desktop editor and management UI.
5. Run lifecycle and recovery tests at each step.

## 1. Establish the destination and CLI contract

- In `native/src/cli.rs`, make schedule creation the default when a timing flag is present. Also accept explicit `create`. Use the caller's `KOMLA_TERMINAL_ID` by default. Local PTYs and SSH sessions already receive it. An explicit `--terminal <id>` selects another accessible pane. Resolve in the caller's host scope. Never guess from focus or the active workspace.
- Validate the live terminal, workspace and session generation at creation. Check existing session routing for agents whose daemon can inherit a stale ID. If the target is missing or ambiguous, explain how to supply a terminal ID. Bind to the original session even when names or focus change.
- Accept one positional prompt or `--input` or `--input-file` (including stdin via `-`). Reject empty input and conflicting timing flags. Return the schedule ID, resolved target, next due time and recurrence in human and `--json` output. Use existing CLI error conventions.
- Support list, edit, pause, resume, run and delete by schedule ID. List defaults to the calling terminal when available, with an explicit host-wide view. Running a one-time reminder now consumes it. Running a recurring schedule now preserves its cadence.

```sh
komla terminal schedule --in 30m "Check CI again."
komla terminal schedule --at 2027-01-04T09:00:00+01:00 "Review the release."
komla terminal schedule --every 24h "Review the last day of commits."
komla terminal schedule --cron '0 9 * * 1-5' --timezone Europe/Oslo "Review open issues."
```

### Authorization

Allow self-reminders by default only for a verified agent in its own conversation. Make recurring self-reminders separately configurable. Check agent capabilities at creation, edit and dispatch. Require explicit user approval bound to destination, content and timing for other panes or shell commands. Editing those fields invalidates approval. Refuse unapproved operations offline. Never answer an approval request or other waiting question automatically. Desktop users may schedule directly through the editor.

## 2. Build one scheduling model for both clients

- Model once as an absolute UTC instant. Resolve relative durations exactly once at save time on the owning host. Support minutes, hours and days with a one-minute minimum. Disclose minute-level tick precision.
- Anchor intervals to the first due instant. Calendar schedules use the existing five-field cron and IANA time zone logic. Daily, weekly and monthly controls generate those expressions. Preview the next three occurrences, or the single due time for Once. Test daylight saving changes and short months against shared fixtures.
- Store an ID, revision, target binding, literal input, Enter and busy options, timing rule, next due time, state and recent outcomes. Add optional start/end bounds and execution limits for recurring schedules. Keep terminal input distinct from launching a workspace. Reuse scheduling and history infrastructure without requiring an agent launch definition.

## 3. Deliver safely on the owning host

- First prove that local PTYs and detached SSH tmux panes can identify the intended foreground session and its readiness. Document supported agents. Suspend on uncertain identity, agent exit or replacement. Require explicit reactivation for a new session. Shell commands require an explicitly selected shell target.
- Pin the owner instance and independently verified conversation before both paste and Enter. Require bracketed paste for multiline prompts. For native SSH PTYs require an acknowledged owner write and handle queue rejection. For tmux use paste-buffer with bracketed paste when supported. Preserve multiline text, reject unsafe control sequences and send Enter separately unless disabled. Never interpret prompt text as a host command. Recheck the binding immediately before sending.
- Release the global store lock before I/O. Serialize dispatch per pane, including manual runs. Persist a claim per occurrence before writing. A crash with uncertain delivery records an unknown outcome and requires review. Never automatically resend a possibly delivered prompt.
- Default to skipping busy recurring runs. For a one-time reminder, show “Waiting for idle” and retry readiness while the original session remains valid, up to one hour after the due time by default. Support `--expires-after 30m` and an advanced expiry field. Mark expired reminders terminal even after sleep or disconnection. If readiness cannot be established, surface a blocked state. When resuming after downtime, deliver an overdue one-time reminder at the next safe opportunity and skip missed recurring ticks. Show sent, skipped, waiting, blocked and failed outcomes with reasons.

## 4. Persist, sync and clean up

- Extend the desktop automation service and IPC schemas for local persistence and dispatch while Komla runs. Route GUI and CLI mutations through the same validation and storage operations.
- Route detached CLI commands to the live host owner before desktop discovery. Use the same owner for every connected desktop. Check edit revisions and avoid re-submitting uncertain writes. A restarted owner has no pending schedules.
- On confirmed terminal destruction or workspace trash, cancel pending work and delete owned schedules under the dispatch lock. Include the count in existing destruction confirmations. Restoring a workspace must not revive schedules. Reconcile confirmed orphan sessions on the host. A disconnected client, failed SSH query, rename or hidden pane is never proof of destruction.
- Remove completed one-time reminders from active lists and the pane badge. Keep a bounded history on the owner, without logging prompt bodies. Purge terminal-specific data on destruction.

## 5. Ship the UI and verify

- Deliver the one-time path end to end first, then intervals and calendar schedules. Reuse AutomationScheduleFields where applicable. Add an entry under More in every pane's context menu, a compact editor with Once / Repeat, and a list for multiple schedules. Show host, workspace, pane, next run and status. Expose editing and history in Settings → Automations.
- Update `docs/CLI.md`, CLI help and agent instructions with the one-line self-reminder example and cancellation steps. Explain local app availability and detached SSH execution.
- Test CLI parsing, missing and stale IDs, explicit targeting, clock arithmetic, busy handling, concurrent ticks, manual runs, crashes and deletion races. Check literal multiline delivery against a recording terminal.
- Reject spoofed or stale IDs, unauthorized cross-pane edits and shell sends. Exercise conversation changes inside one PTY, replacement between paste and Enter, rejected owner writes and expiry while blocked. Create, list and cancel offline on both SSH backends.
- Acceptance test: schedule from pane A, focus B, disconnect both desktops, let the SSH companion tick twice, then reconnect. Verify one submission in A, none in B, one history entry and no active reminder. Repeat locally with Komla open. Scrap A before the deadline in a second run and verify no delivery or orphan schedule.
- Capture before and after UI screenshots with `npm run app:screenshot`, run focused native, desktop and end-to-end tests, then run `npm run verify`.
