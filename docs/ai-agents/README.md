# AI Agent System

This document describes the AI skills, agents and workflows that help contributors work in the
Lichtblick monorepo. They are packaged as the **`lichtblick-dev` agent plugin**, which works in
GitHub Copilot (VS Code, CLI and app), Claude Code, Codex, Cursor, Gemini CLI, OpenCode and other
harnesses that read [Agent Skills](https://agentskills.io).

## How it works

```text
ai/                          single source (edit here)
├── skills/                  39 Agent Skills: knowledge, workflows, router
└── agents/                  25 lb-* agents in a neutral format
        │
        │  yarn ai:build
        ▼
lichtblick-suite/lichtblick-agent-plugins    published at every stable release
.github/skills, agents, instructions         transition copies for Copilot in this repository
```

- **Skills** hold all the knowledge. Knowledge skills are loaded by the model when a task touches
  their area; workflow skills are commands you run, such as `/lichtblick-feature-develop 1234`.
  Every skill starts with a guard so it only applies inside this monorepo.
- **Agents** (`lb-*`) are thin: a persona, the paths the agent owns (writes) and the skills it
  loads. They exist for harnesses with custom agents (GitHub Copilot and Claude Code).
- **`lichtblick-router`** maps every owned path to its agent and to the skills to load, so routing
  also works in harnesses without subagents: the model loads the owner's skills itself.
- **`lichtblick-docs` MCP server** (`@lichtblick/docs-mcp`, bundled in the plugin) searches the
  Lichtblick documentation and the `@lichtblick/suite` extension API.

Maintainers: see [ai/README.md](../../ai/README.md) for the source format, the generator, the CI
validation and the release flow.

## Installing

Install the plugin from the `lichtblick-suite/lichtblick-agent-plugins` marketplace (plugin
`lichtblick-dev@lichtblick`):

| Harness | Install |
|---------|---------|
| Claude Code | `/plugin marketplace add lichtblick-suite/lichtblick-agent-plugins`, then `/plugin install lichtblick-dev@lichtblick` |
| GitHub Copilot CLI | `copilot plugin marketplace add lichtblick-suite/lichtblick-agent-plugins`, then `copilot plugin install lichtblick-dev@lichtblick` |
| VS Code | Add `lichtblick-suite/lichtblick-agent-plugins` to `chat.plugins.marketplaces` and install `lichtblick-dev`, or use the deep link in the distribution README |
| Codex | `codex plugin marketplace add lichtblick-suite/lichtblick-agent-plugins` |
| Cursor, Gemini CLI, OpenCode and others | `npx skills add lichtblick-suite/lichtblick-agent-plugins`, plus the `lichtblick-docs` MCP server |

While the transition copies exist, GitHub Copilot also loads the skills and agents from
`.github/skills` and `.github/agents` without installing anything.

## Workflows (SDD)

| Command | Purpose |
|---------|---------|
| `/lichtblick-feature-develop <issue>` | Specify → Setup → Plan → Tasks → Implement for a feature, with a human checkpoint before editing |
| `/lichtblick-bug-fix <issue>` | Specify → Setup → Diagnose → Plan → Implement and verify for a bug or regression |
| `/lichtblick-open-pr [issue]` | Fork-aware pull request with the PR template, validation evidence and risk notes |
| `/lichtblick-review-pr <pr> [review\|implement]` | Review that builds on CodeRabbit, then implementation of CodeRabbit's AI-agent prompt |
| `/lichtblick-upstream-sync <refs>` | Upstream sync with strategy, risk matrix and rollback plan |
| `/lichtblick-feature-adopt <pr/commits>` | Adopt one upstream feature after a compatibility assessment |
| `/lichtblick-setup-worktree` | Git worktree for parallel tasks or PR reviews |
| `/lichtblick-release <type>` | Release runbook (major/minor/hotfix/RC) and post-release verification |

These replace the former `.github/prompts/lb-*.prompt.md` files (`/lb-feature-develop` is now
`/lichtblick-feature-develop`, and so on). GitHub access is written as actions: the workflows use a
GitHub MCP server when one is available and otherwise the `gh` CLI.

## Agents (25)

Writers own (edit) a bounded set of paths; knowledge-only agents advise and never edit. The full
ownership table is generated into the `lichtblick-router` skill.

| Agent | Role | Area |
|-------|------|------|
| `lb-orchestrator` | router | Picks the owner of the files to change and delegates |
| `lb-frontend-dev` | writer | React/TypeScript components, hooks, context, util |
| `lb-unit-test` | writer | Jest unit tests and mock builders |
| `lb-e2e-test` | writer | Playwright E2E tests (desktop and web) |
| `lb-player` | writer | IterablePlayer, data sources, UserScriptPlayer |
| `lb-websocket-connection` | writer | FoxgloveWebSocketPlayer and the Foxglove WebSocket protocol |
| `lb-message-pipeline` | writer | MessagePipeline store, subscriptions, render state |
| `lb-panels-general` | writer | PanelExtensionAdapter and the panel framework |
| `lb-panel-3d` | writer | 3D panel (ThreeDeeRender) |
| `lb-panel-image` | writer | Image panel (ImageMode) |
| `lb-panel-plot` | writer | Plot panel |
| `lb-panel-raw-messages` | writer | RawMessages panels |
| `lb-panel-state-transitions` | writer | StateTransitions panel |
| `lb-panel-map` | writer | Map panel |
| `lb-panel-log` | writer | Log panel |
| `lb-panel-user-scripts` | writer | User Scripts panel |
| `lb-desktop` | writer | Electron desktop app |
| `lb-web` | writer | Web build and bootstrap |
| `lb-extensions` | writer | Extension loading and catalog |
| `lb-layouts` | writer | Layout storage, sync and CurrentLayoutProvider |
| `lb-theme` | writer | MUI theme |
| `lb-preload` | knowledge | Preloading, caching and read-ahead |
| `lb-deserialization` | knowledge | Schema parsing and message decoding |
| `lb-remote-connection` | knowledge | Remote files, HTTP range requests, multi-file playback |
| `lb-benchmark-analyst` | knowledge | Benchmark reports and regression triage |

In GitHub Copilot invoke them as `@lb-player`; in Claude Code they are namespaced as
`lichtblick-dev:lb-player`.

## Skills (39)

| Area | Skills |
|------|--------|
| Routing and conventions | `lichtblick-router`, `lichtblick-conventions`, `lichtblick-performance` |
| Data path | `lichtblick-player-internals`, `lichtblick-caching-internals`, `lichtblick-remote-caching`, `lichtblick-websocket-connection`, `lichtblick-deserialization`, `lichtblick-mcap-format`, `lichtblick-message-pipeline`, `lichtblick-message-path`, `lichtblick-web-workers` |
| Panels | `lichtblick-panel-extension-api`, `lichtblick-3d-rendering`, `lichtblick-panel-image`, `lichtblick-plot-internals`, `lichtblick-panel-raw-messages`, `lichtblick-panel-state-transitions`, `lichtblick-panel-map`, `lichtblick-panel-log`, `lichtblick-panel-user-scripts` |
| Platform | `lichtblick-electron-internals`, `lichtblick-web-platform`, `lichtblick-extensions-internals`, `lichtblick-layouts-internals`, `lichtblick-theme` |
| Testing | `lichtblick-test-conventions`, `lichtblick-unit-testing`, `lichtblick-e2e-playwright-mcp` |
| Analysis and releases | `lichtblick-benchmark-analysis`, `lichtblick-release-process` |
| Workflows | `lichtblick-feature-develop`, `lichtblick-bug-fix`, `lichtblick-open-pr`, `lichtblick-review-pr`, `lichtblick-upstream-sync`, `lichtblick-feature-adopt`, `lichtblick-setup-worktree`, `lichtblick-release` |

The coding rules that Copilot applies automatically to `*.ts`/`*.tsx` files
(`.github/instructions/`) are generated from `lichtblick-conventions` and the "Coding rules" of
`lichtblick-performance`.

## MCP servers

| Server | Where | Purpose |
|--------|-------|---------|
| `lichtblick-docs` | bundled in the plugin (`@lichtblick/docs-mcp`, pinned) | Lichtblick documentation and `@lichtblick/suite` API (`docs_search`, `docs_fetch`, `extension_api_get`) |
| `playwright` | `.mcp.json` at the repository root | Drives Chrome to explore the running web app for E2E tests (web only, never Electron) |
| `github` | `.mcp.json` at the repository root (Copilot) | Issues and pull requests; the workflows fall back to the `gh` CLI when it is not available |

## Adding agents or skills

Edit the sources in `ai/` and run `yarn ai:build`; never edit `.github/skills`, `.github/agents`
or `.github/instructions` directly. The format, the lint rules and the release flow are described
in [ai/README.md](../../ai/README.md).
