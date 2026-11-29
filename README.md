<p align="center">
  <a href="https://komla.dev"><img src="docs/brand/komla-mark.svg" alt="Komla" width="72" /></a>
</p>

<h1 align="center">Komla</h1>

<p align="center">
  Run AI coding agents in parallel, each in its own git worktree, on your computer or over SSH.
</p>

<p align="center">
  <a href="https://komla.dev/download"><strong>Download</strong></a> ·
  <a href="https://komla.dev">Website</a> ·
  <a href="docs/FEATURES.md">Features</a> ·
  <a href="docs/CLI.md">Komla CLI</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/readme/hero.webp" alt="Komla with Claude Code and Codex working side by side in one workspace, and a sidebar of workspaces showing which agents are working, done or waiting for input" width="960" />
</p>

Komla is a free, open-source desktop app for macOS, Windows and Linux that runs agent CLIs side by side: Claude Code, Codex, OpenCode, Gemini CLI or anything else that runs in a terminal. No account needed.

## Features

- **Any agent CLI:** runs the agent's own CLI, so its models, flags and slash commands work. Presets for Claude Code, Codex, OpenCode, Gemini CLI, Cursor, Copilot, Amp, Goose and more.
- **A worktree per task:** agents never touch each other's changes.
- **Agent status:** each workspace shows whether its agent is working, done or waiting on you, and notifies you when it needs you.
- **Generated titles:** workspaces are named from their prompts, so the sidebar reads as a task list.
- **Komla CLI and MCP:** agents and scripts start other agents, steer them, open previews and tag workspaces. [CLI →](docs/CLI.md)
- **Plugins:** add status bar items, sidebar panels and hooks, built on the typed [Komla SDK](docs/CLI.md#sdk), or ask your agent to build one.
- **SSH hosts:** agents keep working on a remote host while your laptop sleeps, with port forwarding, GUI apps over VNC and local sync. [Remote workspaces →](https://komla.dev/remote-workspaces)
- **Review and git:** diffs, commit, rebase, push, pull requests with CI checks, history and blame.
- **Previews, automations and remote control:** a browser beside the agent, scheduled agent runs, and your phone over Tailscale (alpha).
- **And:** a file editor, voice dictation, a Command Center, Quick Commands, splits, multiple windows and themes.

See the [full feature list](docs/FEATURES.md), or compare with [Conductor](https://komla.dev/guides/conductor-vs-komla), [cmux](https://komla.dev/guides/cmux-vs-komla) and [the Codex app](https://komla.dev/guides/codex-app-vs-komla).

## Install

**[Download Komla](https://komla.dev/download)**, then add a git repo, describe a task and pick an agent. You need Git and an agent CLI.

| Platform | Builds | Notes |
| --- | --- | --- |
| macOS | Apple Silicon, Intel | Signed and notarized |
| Windows (beta) | x64, ARM64 | Zip with an installer inside |
| Linux (beta) | x64, ARM64 | AppImage; needs FUSE (`sudo apt install fuse libfuse2`) |

Komla updates itself (on Linux, when run as the AppImage).

## Build from source

Needs Node.js 22, npm 11 and native build tools: Xcode Command Line Tools on macOS; `build-essential`, Python, `libx11-dev` and `libxkbfile-dev` on Linux; Visual Studio Build Tools and Git Bash on Windows. Rust ([rustup](https://rustup.rs)) is optional and builds the `komla` CLI and SSH companion.

```bash
npm install
npm run dev
```

Dev data lives in `~/.komla-dev`. Source builds don't self-update, and their AI helpers need a custom endpoint (Settings → General → AI utilities). To package an installer, see [Manual Platform Builds](docs/RELEASING.md#manual-platform-builds).

## Privacy

Agents talk to their own APIs, as in any terminal. Komla itself sends:

- **Telemetry:** an anonymous install ping, a daily heartbeat (version, OS, agent) and crash reports, on by default. Usage analytics are opt-in. Change it in Settings → General → Privacy, or launch with `DO_NOT_TRACK=1` set. [Every event →](docs/ANALYTICS.md)
- **AI helpers:** workspace names (on by default) and commit messages (on click) go through OpenRouter to Google, OpenAI or Mistral, which don't train on them. Turn them off or use your own key.

## Contributing

Bug reports and pull requests are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) first. Questions go to [GitHub issues](https://github.com/komla-dev/komla/issues) or [komla.dev/contact](https://komla.dev/contact).

## License

[MIT](LICENSE), © 2026 Kobbe Labs AS. The license doesn't cover the Komla name or logo, so a distributed fork needs a new name. See [TRADEMARK.md](TRADEMARK.md).
