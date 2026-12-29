# AI Agent System

How Lichtblick configures AI coding agents (GitHub Copilot in VS Code, Copilot CLI and the cloud
agent; other tools that read `AGENTS.md` and Agent Skills work too).

## Design

- **One always-on file.** [`AGENTS.md`](../../AGENTS.md) holds commands, the subsystem → skill map,
  conventions and guardrails. [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md)
  only repeats the core rules for Copilot surfaces that read nothing else.
- **Knowledge in skills, loaded on demand.** Each skill's `description` says when to use it and which
  paths it covers, so the agent loads it only for matching tasks. This keeps the context small
  ([Anthropic, context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents);
  [Agent Skills spec](https://agentskills.io/specification)).
- **Few agents, defined by role.** A custom agent exists only when it needs different tools or a
  different output contract. Implementation uses the default agent with skills: one writer per
  task, parallel helpers only for read-only research
  ([Cognition, Don't Build Multi-Agents](https://cognition.com/blog/dont-build-multi-agents)).
- **Workflows as skills.** Former prompt files are skills with `disable-model-invocation: true`, run
  as slash commands. Prompt files only run in VS Code's Local harness, which is removed in February
  2027 ([VS Code docs](https://code.visualstudio.com/docs/agent-customization/prompt-files)).
- **Read-only is enforced, not requested.** Analysis agents carry an agent-scoped `preToolUse` hook
  that denies edits, GitHub write tools and non-allowlisted shell commands.

```
AGENTS.md                         # always-on guidance + subsystem → skill map
.github/
├── copilot-instructions.md       # short core rules for Copilot-only surfaces
├── instructions/                 # path-scoped rules (hot-path performance)
├── agents/                       # role agents (.agent.md)
├── skills/                       # knowledge skills and lb-* workflow skills (SKILL.md)
└── hooks/                        # agent-scoped hook scripts
.mcp.json                         # MCP servers
```

## Agents (3)

| Agent | Tools | Purpose |
| --- | --- | --- |
| `lb-reviewer` | read, search, read-only shell, `github/*` (read-only via hook) | Reviews PRs or branches; drafts findings with fixes and tests to add. Never edits or posts. |
| `lb-benchmark-analyst` | read, search, read-only shell (hook) | Interprets benchmark artifacts, correlates metrics with code, triages regressions. |
| `lb-e2e-test` | read, edit, search, execute, `playwright/*` | Writes and runs Playwright E2E tests for desktop and web. |

## Workflow Skills (9)

Invoked as slash commands (e.g. `/lb-bug-fix 123`); never loaded automatically.

| Skill | Purpose |
| --- | --- |
| `/lb-feature-develop` | Specify → Setup → Plan → Tasks → Implement from a GitHub issue |
| `/lb-bug-fix` | Reproduce → Diagnose → Plan → Implement → Verify |
| `/lb-review-pr` | Review on top of CodeRabbit, or implement CodeRabbit's AI-agent prompt |
| `/lb-open-pr` | PR title/body from the template with evidence; fork-aware |
| `/lb-release` | Cut and verify a release or RC |
| `/lb-upstream-sync` | Upstream sync with risk controls |
| `/lb-feature-adopt` | Adopt one upstream feature with a decision matrix |
| `/lb-setup-worktree` | Git worktree for parallel work |
| `/lb-ui-mock` | Storybook UI mock in light and dark themes |

## Knowledge Skills

Loaded automatically when a task matches. The path → skill map is in `AGENTS.md`.

| Area | Skills |
| --- | --- |
| Data layer | `player-internals`, `caching-internals`, `remote-caching`, `mcap-format`, `deserialization`, `websocket-connection` |
| Pipeline and panel framework | `message-pipeline`, `panel-extension-api`, `message-path` |
| Panels | `3d-rendering`, `panel-image`, `plot-internals`, `panel-raw-messages`, `panel-state-transitions`, `panel-log`, `panel-map`, `panel-user-scripts` |
| Platform | `electron-internals`, `web-platform`, `extensions-internals`, `layouts-internals`, `theme` |
| Cross-cutting | `runtime-invariants`, `performance`, `web-workers` |
| Testing | `unit-testing`, `test-conventions`, `e2e-playwright-mcp` |
| Verification | `perf-verify` (base vs head benchmark A/B), `visual-verify` (screenshots + assertions) |
| Benchmarks and release | `benchmark-analysis`, `release-process`, `storybook-ui-mock` |

## Instructions and Hooks

| File | Applies to | Purpose |
| --- | --- | --- |
| `.github/instructions/performance.instructions.md` | players, MessagePipeline, PanelExtensionAdapter, ThreeDeeRender, Plot, Image, StateTransitions, workers | Allocation, memoization, worker and memory rules for hot paths |
| `.github/hooks/read-only-guard.cjs` | `lb-reviewer`, `lb-benchmark-analyst` (agent-scoped `preToolUse`) | Denies edit and code-running tools, state-changing MCP tools and any shell command outside a read-only allowlist (quote-aware; no writes, redirects, substitutions or background jobs). Unknown payloads are denied. Built for the Copilot harness payload; the VS Code Local payload is handled but untested in a live session. Tests: `node --test .github/hooks/*.test.cjs` |

## MCP Servers

Configured in `.mcp.json` (repo root, read by VS Code, Claude Code, Cursor and others).

| Server | Purpose |
| --- | --- |
| `github` | Issues and PRs; authenticated through Copilot |
| `playwright` | Pinned `@playwright/mcp`; drives Chrome for web exploration (cannot automate Electron) |

## Adding or Changing

- **Knowledge**: add or extend a skill in `.github/skills/<name>/SKILL.md`. `name` must equal the
  directory name. The `description` must say what the skill covers, when to use it and which paths
  it covers. Add the paths to the subsystem map in `AGENTS.md`.
- **Workflow**: `.github/skills/lb-<name>/SKILL.md` with `argument-hint` and
  `disable-model-invocation: true`.
- **Agent**: only when a role needs different tools or a different output contract. Restrict
  `tools`; add the `read-only-guard` hook for analysis-only agents.
- **Keep skills true**: when you change code a skill describes, update the skill in the same PR.
- **Check**: `yarn lint:ai-docs` (`ci/lint-ai-docs.ts`) fails on missing paths, broken relative
  links, invalid skill/agent frontmatter, workflow skills without `disable-model-invocation`, and
  skills or agents missing from this catalog or unknown in the `AGENTS.md` subsystem map.

```markdown
---
name: my-skill
description: "What it covers. Use when <tasks>, or when editing <paths>."
---
```
