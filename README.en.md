<div align="center">

# Spherse

[中文](README.md)｜EN

**Craft a world entirely your own.**

Spherse is a local-first, programmable personal space: bring your files, multiple independent agents, automations, and interactive HTML interfaces together in one folder—running on the web or on your desktop, and shareable as a whole.

[![Try Web App](https://img.shields.io/badge/Try%20Web%20App-spherse.app-171717?style=flat)](https://spherse.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<img src="packages/landing/public/screenshots/screenshots-collage.png" alt="Spherse application screenshot" />

</div>

## What can you build?

Spherse is not a single-purpose chat wrapper. It gives your ideas a local runtime for data, agents, automations, and custom interfaces:

- **A living worldbuilding playground**: Organize story lore, character sheets, timelines, and factions as real files; have AI build an in-universe **campus forum** and assign an AI community moderator that posts on a daily schedule and organically develops character subplots.
- **Your own personal journal & life mini-apps**: Ask AI to generate cohesive mini-apps—todos, pet care trackers, reading/watch lists, daily journals—backed by persistent space data that your agents can actually read and respond to.
- **Proactive personal automations**: Connect schedules and custom events across agents—for example, pairing an MCP server with a cron trigger so a tailored morning tech briefing arrives in your space every day.
- **Portable, shareable Agent Spaces**: The reusable unit is not a snippet of prompt text—it is an entire Space folder bundling **data + agents + skills + triggers + themes + interactive UI**.

## Get started

### Option 1: Try the web edition (no install)

Open **[spherse.app](https://spherse.app)** directly to launch your first Space: the full runtime and your data stay in the browser, with space import/export and bring-your-own API key support.

### Option 2: Desktop app

For a full local execution environment, download the desktop app from the **[website](https://spherse.mengru.work/download)** or **[GitHub Releases](https://github.com/mengrru/Spherse/releases)**:

- **macOS:** Download the `.dmg` for your architecture and drag Spherse into Applications
- **Windows:** Download and run the `.exe` installer
- **Linux:** Download the `.AppImage` (mark it executable and run) or the `.deb` package

> [!NOTE]
> The macOS build is not yet signed with an Apple Developer certificate. If macOS reports that the app is damaged or cannot verify the developer, run:
>
> ```bash
> xattr -cr /Applications/Spherse.app
> ```

> [!NOTE]
> Ubuntu 23.10 and newer restrict unprivileged user namespaces by default. If the Linux build reports a SUID sandbox error on first launch, run the following command first and try again:
>
> ```bash
> sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
> ```

## Core capabilities

- **Multiple independent agents over one Space:** Share the same files while giving each agent its own system prompt, tool and file permissions, long-term memory, skills, MCP servers, and chat theme.
- **HTML + UI SDK interactive loop:** Host sandboxed HTML across the welcome page, side panel, floating panels, and inline chat cards; pages use the UI SDK to read/write space data and drive agents, closing the loop from agent output to interactive UI and back.
- **Event-driven automation:** Run agents proactively on Cron schedules or custom events emitted by users, pages, or other agents.
- **Portable Spaces:** Data, agents, skills, triggers, themes, and interactive pages travel together in one folder—ready to run and extend when shared.
- **Local-first with safety boundaries:** Files and session logs stay local, AI file access follows path policies, and sensitive actions require explicit approval by default.
- **Multi-surface access:** Open the web edition with zero install, use the desktop app for full local capabilities, and connect from mobile via the token-protected Web client.

## Local development

See [`AGENTS.md`](AGENTS.md) and [`docs/official/`](docs/official/) for repository layout, development commands, testing conventions, and architecture docs.

## Tech stack

Electron · React · TypeScript · Fastify · Cordis · Go · pi-agent-core · pi-ai · MCP · Zustand · TanStack Query · Tailwind CSS

## License

[MIT](LICENSE)
