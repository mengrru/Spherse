<div align="center">

# Spherse

[中文](README.md)｜EN

**Build a world of your own, and let AI live inside it.**

Spherse is a local-first, programmable personal Agent Space: keep your data, multiple independent agents, automations, and interactive HTML mini-apps together in one space—running on the web or on your desktop, and shareable as a single folder.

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

Open **[spherse.app](https://spherse.app)** directly to launch your first Space:

- Runs the full local runtime inside a DedicatedWorker + OPFS, keeping your data on your device
- Includes a quick-start walkthrough, `.zip` space import/export, and optional free trial credits (or bring your own API key)

### Option 2: Desktop app (full local capabilities)

For direct access to local folders, `run_command` shell execution, local `stdio` MCP servers, and mobile QR-code remote access, download the desktop app from the **[website](https://spherse.mengru.work/download)** or **[GitHub Releases](https://github.com/mengrru/Spherse/releases)**:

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

### Multiple independent agents over one shared Space

Create specialized agents around the same space. They share space files while keeping independent configurations:

- System prompts and preloaded context
- Cross-session long-term memory (resident core memory + on-demand recall, inspectable and editable anytime)
- Fine-grained tool and file-access permissions
- Space-shared skills, agent-private skills, and built-in skills
- Independent MCP server connections (desktop)
- Multiple persistent sessions and per-agent chat themes

### HTML + UI SDK: from chat to interactive apps

Spherse hosts sandboxed HTML across four surfaces (welcome page, custom side panel, floating panels, and inline chat cards), exposing runtime capabilities via `window.spherse`:

- `data.get` / `data.set` / `data.mutate` / `data.query` for structured space JSON data
- Create sessions, send messages to a session, and emit custom trigger events
- Subscribe to `file:update`, `session:update`, `agent:update`, and `host:change` for live UI sync
- Open space files, launch floating frames, or open split-pane previews

This closes the loop:

> An agent creates or updates content → HTML renders your interface → you interact → the page calls an agent again

### Event-driven automation

Triggers let agents act without waiting for you to open a chat:

- Run on Cron schedules
- React to custom events emitted by users, HTML pages, or other agents
- Execute in a new or designated session with persisted run logs

### Web Edition, Desktop, and Mobile Access

- **Web Edition:** Zero-install local edition powered by DedicatedWorker + OPFS
- **Desktop:** Electron app (macOS / Windows / Linux) with full local filesystem, MCP, and external plugin support
- **Mobile Remote Access (PWA):** Connect from mobile devices to your desktop runtime via QR code and Cloudflare Tunnel or a custom domain

### Local-first and user-owned

- Space content is stored as plain files; agent configs use Markdown / YAML / JSON; sessions and memory use chunked JSONL
- AI file access is gated by canonical path resolution, category allowlists, and per-path write mutexes
- Sensitive actions (shell commands, creating/editing agents or triggers, untrusted MCP tools) require explicit user approval by default

## Local development

Requires Node.js 22.19+ (see `.nvmrc`).

```bash
git clone https://github.com/mengrru/Spherse.git
cd Spherse
npm install
npm run dev:desktop    # Start desktop app with upstream package watchers
# or
npm run dev:browser    # Start browser edition dev server
```

Common commands:

```bash
npm run build          # Build all packages in parallel via Turborepo
npm run verify         # Lint + dep/doc/hygiene checks + build + typecheck + tests + i18n check
npm run verify:e2e     # verify + Electron E2E
npm run verify:web-e2e # verify + Browser Playwright E2E
npm run dist           # Build desktop installer for the current platform
```

### Repository layout

The repository uses npm workspaces orchestrated by Turborepo, plus a standalone Go cloud service:

| Package / Service | Responsibility |
| --- | --- |
| `@spherse/storage` | Zero-dependency storage contract and drivers (`FsPort`, single-queue OPFS driver, `NodeFsPort`) |
| `@spherse/core` | Agent runtime core (Cordis 4.x fibers + events, JSONL session/memory stores, tools & capability plugins; browser-safe root) |
| `@spherse/contracts` | Cross-process wire schemas and parsers powered by TypeBox |
| `@spherse/rpc` | Browser-safe RPC runtime, two-level method-group base, bus channels, and `ChatSessionHub` |
| `@spherse/presets` | Built-in skills, templates, and quick-start presets |
| `@spherse/sdk` | Injected iframe UI SDK (`window.spherse`) and shared preview protocol logic |
| `@spherse/i18n` | Internationalization runtime and locale catalogs (`zh-CN` / `zh-TW` / `en`) |
| `@spherse/server` | Fastify API layer (`/ws/rpc` primary channel + preview/upload/download resources and auth) |
| `@spherse/app` | Shared React renderer and 5-dimensional Feature Gate across Desktop, Browser, and Web |
| `@spherse/desktop` | Electron desktop shell (main / preload / IPC / updater / tray) |
| `@spherse/browser` | Browser local edition shell (DedicatedWorker runtime + Web Locks + OPFS + isolated HTML sandbox) |
| `@spherse/web` | Mobile Web/PWA remote connection shell |
| `@spherse/landing` | Project landing page ([spherse.mengru.work](https://spherse.mengru.work)) |
| `services/cloud` | Standalone Go control plane & LLM proxy (Supabase Auth BFF, micro-credit ledger, streaming proxy) |

See [`docs/official/`](docs/official/) for architecture and data conventions, and [`AGENTS.md`](AGENTS.md) for development guidelines.

## Tech stack

Electron · React · TypeScript · Fastify · Cordis · Go · pi-agent-core · pi-ai · MCP · Zustand · TanStack Query · Tailwind CSS

## License

[MIT](LICENSE)
