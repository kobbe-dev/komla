# Analytics

## Overview

Komla's API worker receives app telemetry at `/api/v1/telemetry/*` and forwards it to the `komla/app-activity` live feed in Clanker Ops. Website activity and GitHub events appear separately in `komla/web-activity` and `komla/github`.

`src/main/services/telemetry.service.ts` sends every event; crash reports go through `src/main/services/error-reporting.service.ts`. Only packaged official builds can send telemetry or crash reports. Development runs and builds from source send neither.

## Controls

One setting, **Usage data** (Settings → General → Privacy), picks the level, see `src/shared/lib/telemetry-level.ts`:

| Level                 | Config                                                             | Sends                                                            |
| --------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `off`                 | `anonymousTelemetryEnabled: false`, `usageTelemetryEnabled: false` | Nothing.                                                         |
| `anonymous` (default) | `anonymousTelemetryEnabled: true`, `usageTelemetryEnabled: false`  | The install ping and daily heartbeat, with no install ID.        |
| `usage` (opt-in)      | `usageTelemetryEnabled: true`                                      | Everything below, each event with the install ID (`distinctId`). |

Setup's last step asks only whether to share usage analytics, with neither answer preselected, and records the answer in `usageTelemetryConsentAnswered`. The anonymous level needs no consent: it's on by default and turned off in Settings or by the environment (below). `UsageAnalyticsConsentBanner` asks configs that never answered.

**Crash reports** have their own switch (`errorReportingEnabled`, on by default), also offered as a ticked checkbox on that setup step.

`DO_NOT_TRACK=1`, or `KOMLA_TELEMETRY=off` (`0`, `false`), in the app's own environment turns off all telemetry and crash reports, whatever the settings say (`src/main/lib/telemetry-env.ts`). Komla reads its own process environment only, so a variable set in a shell profile applies when Komla is started from that shell, not from the Dock, Start menu or a desktop launcher. Settings doesn't show the override.

## App Events

Every event carries `appVersion`, `platform`, `arch` and `distribution`. New desktop events come from `official` builds made by `scripts/release.sh`. Older versions can also report `source`.

An `agent` field is a built-in agent preset's name; a preset the user made is sent as `Custom`.

**Anonymous level:**

| Event       | Source                | Payload                                          |
| ----------- | --------------------- | ------------------------------------------------ |
| `install`   | One-time install ping | The common fields.                               |
| `heartbeat` | Daily heartbeat       | Adds `agent`, `firstThisWeek`, `firstThisMonth`. |

### Active installs

The heartbeat goes out at most once per install per UTC day, so daily active installs are the day's `heartbeat` events. `firstThisWeek` and `firstThisMonth` say whether it is the install's first heartbeat in that ISO week (Monday start, UTC) or calendar month (`src/main/lib/active-periods.ts`), so weekly and monthly active installs are the period's heartbeats with that flag set. Counting needs no install ID; the date of the previous heartbeat stays on the device. Use heartbeat event counts for these totals.

**Usage level only (opt-in):**

| Event                                | Source                                   | Notes                                                                                                                                                                                                                                                                                                  |
| ------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `project_added` | Project added | `kind` (`git` or `folder`), `environment` (`local` or `ssh` for a host import), and `isGit` (boolean). |
| `onboarding_completed` | Setup marked complete after saving consent | `agent`, `sshConfigured` (whether a host is already saved), and `usageOptIn` (always true because opting out sends no event). |
| `ssh_host_added`                     | SSH host added                           | `source`: where adding started — `tips` (Tips menu, or Settings opened from it), `new_workspace` (New Workspace's environment menu, or Settings opened from it), `onboarding` (picked “A machine I can SSH into” in the setup wizard) or `settings` (anything else). Never the host's name or address. |
| `agent_selected`                     | Default agent chosen by the setup wizard | Carries the default agent's `agent` name: the first of the installed agents Komla found that was left ticked on the agent step, else the one picked on the agent picker, which only shows when none were found. A custom agent is sent as `Custom`. Fires once per wizard run.                         |
| `integration_milestone`              | First time an integration is exercised   | Fires once ever per `milestone`: `notification:<kind>:<source>` (first notification hook received per kind per agent) and `mcp:tool-used` (first MCP tool call). The `agent` is the notification's `source`, falling back to the active preset. Also carries `notificationKind` / `tool`.              |
| `usage_summary` / `usage_summary_v2` | Daily usage summary                      | Workspace/action/project counts plus a `utilityRequests` block — daily AI labeling utility counts by provider (`managed` / `custom`) plus `failuresByReason`.                                                                                                                                          |

The first two events use `POST /api/v1/telemetry/event` with the event name in `event` and the listed properties in `props`. They exclude repository names, paths, hostnames and user text. Actions before opt-in are never replayed.

## Crash Reports

Uncaught exceptions and unhandled rejections in the main process and renderers, React error-boundary errors, and renderer or child process crashes are sent as Sentry events by the Sentry SDK (`@sentry/electron`, bundled into the main process), to `POST /api/v1/sentry` on Komla's API worker, which forwards them to Komla's error inbox. The SDK sends nothing of its own: no traces, sessions, replays, minidumps, client reports or IP address, nothing kept on disk to send later, and an event that didn't come from `errorReportingService.report` is dropped.

Each event carries the error, its full stack, the release (`komla@<version>`), staging or production, the `type` and agent preset name (built-in, or `Custom`) as tags, an allowlist of context keys, the app's and OS's names and versions, and up to 50 breadcrumbs: the names of Electron app and window events, without page URLs. The error's message and stack, the breadcrumbs and the context are scrubbed of home paths, the host name, emails, URL credentials and common token formats (`scrubErrorText`), and paths inside the app become `app:///…`. Errors that are only logged are not reported.

## Privacy

- The app sends its version and runtime information in the user agent and the app locale in `Accept-Language` when available.
- The app sends a `distinctId` only after the user opts in to usage analytics.
- Email addresses are not included in analytics event properties.
- Keep the site's privacy policy (`privacy.html`) in sync when adding or changing app telemetry.

## Desktop releases and failed CI runs

1. Use Clanker Ops signed into Kobbe Labs on the release machine. The normal full production release uploads private source maps right after compilation. The maps omit source text and are excluded from the app. A frame such as `app:///out/main/app.js` matches `~/out/main/app.js`. Resuming without recompiling skips upload because another build may have replaced `out/`.
2. After the release push succeeds, check `clanker-ops releases -project komla` for service `komla-app`, environment `production`, version `komla@<version>` and the pushed commit. Reporting failures are warnings. Retry map uploads only from the exact original build with `clanker-ops sourcemaps upload "out/$bundle" -project komla -release "komla@$VERSION" -url "~/out/$bundle/"`. Set `bundle` to `main`, `preload` or `renderer`. Check the next consented report in `komla/app-errors` for the same version and original file and line. Staging uses `komla/staging`.
3. The `report` job in `.github/workflows/rerun-unassigned-jobs.yml` uses the existing GitHub Actions webhook (source 193) in the Kobbe Labs work channel `komla/ci`. It reads job results after CI completes, skips forks and allows three retries before reporting unassigned runners. If the repository secret is missing, use setup and repository secret access to transfer the URL without printing it.

   ```bash
   url=$(clanker-ops source url komla/ci "GitHub Actions") &&
     [ -n "$url" ] &&
     printf '%s' "$url" | gh secret set CLANKER_OPS_WEBHOOK --repo kobbe-dev/komla
   unset url
   ```

4. After the next failed test job on main or an internal pull request, check `clanker-ops requests komla/ci -since 1d` and the grouped message for that platform and run attempt. Removing the repository secret stops these notices. The separate `komla/github` feed remains unchanged.
