---
name: lichtblick-router
description: "Use when a task in the Lichtblick monorepo spans several subsystems, when it is unclear which specialist or skill applies, or before editing files to find who owns them. Maps every owned path (players, MessagePipeline, panels, components, desktop, web, theme, tests, e2e) to its owner agent (lb-*) and to the lichtblick-* skills to load, and routes the task with or without subagents."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
argument-hint: "[task description]"
---

# Lichtblick task router

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this skill to decide who should handle a task in the Lichtblick monorepo and which knowledge to
load. It works in every harness: with subagents you delegate to the owner agent; without subagents
you act as the owner yourself by loading that owner's skills.

## Write-ownership principle

**Read can overlap. Write cannot.** Many agents may read the same file, but exactly one agent owns a
directory and edits it. When a task requires editing a file, route it to the agent that **owns**
that path, not just the one with the most domain knowledge about it.

- An agent is a writer if and only if its domain maps to a bounded, non-overlapping directory it can
  own. Agents whose subject matter spans files owned by other writers are knowledge-only: they
  advise and never edit.
- File-type ownership layers on top of directory ownership: unit test files (`*.test.ts`,
  `*.test.tsx`) may be edited by `lb-unit-test` and by the owner of the directory that contains
  them.
- Paths that no agent owns (for example `ci/`, `benchmark/`, root configuration) are edited
  directly, following `lichtblick-conventions`.

## How to route

### With subagents (GitHub Copilot, Claude Code and other harnesses with custom agents)

1. Identify the files the task must change and look up their owner in the table below.
2. Delegate the edit to that owner. In Claude Code the plugin agents are namespaced, for example
   `lichtblick-dev:lb-player`.
3. Ask knowledge-only agents for analysis, then route the resulting change to the owner of the
   affected path.
4. If the task spans several owners, delegate one focused sub-task per owner and integrate the
   results yourself.

### Without subagents (Codex, Cursor, Gemini CLI and other skills-only harnesses)

1. Look up the owner of the files to change in the table below.
2. Act as that owner: load its skills (the "Skills" column, then the on-demand ones when the task
   needs them) and follow `lichtblick-conventions` before editing.
3. Keep each edit inside the owned paths of the role you are acting as. When the task spans several
   owners, work through them as separate, clearly labeled steps.

## Ownership and skills

<!-- generated:ownership-table -->

## Routing rules

### Tier 1: Cross-cutting (action-capable)

| Agent | Delegate when... |
|-------|-----------------|
| `lb-frontend-dev` | General React/TypeScript development, component creation, styling, hooks, state management |
| `lb-unit-test` | Creating or fixing unit tests, test coverage, mocking strategies |
| `lb-e2e-test` | Creating or fixing Playwright E2E tests (desktop Electron or web) |

### Tier 2: Domain-specific (deep knowledge)

| Agent | Delegate when... |
|-------|-----------------|
| `lb-player` | Player state machine, tick loop, playback, data sources, IterablePlayer |
| `lb-message-pipeline` | MessagePipeline context, subscriptions, render state building, zustand store |
| `lb-preload` | Block loading, caching, buffering, memory budgets, read-ahead |
| `lb-deserialization` | Schema parsing, message decoding, protobuf/flatbuf/ROS/JSON, WASM decoders |
| `lb-remote-connection` | File reading, HTTP range requests, MCAP remote loading |
| `lb-websocket-connection` | WebSocket player, Foxglove WebSocket protocol, live data |

### Tier 3: Panel-specific (deep knowledge)

| Agent | Delegate when... |
|-------|-----------------|
| `lb-panel-3d` | 3D rendering, THREE.js, SceneExtensions, point clouds, transforms, GPU |
| `lb-panel-image` | Image panel, camera models, image decoding in 3D context |
| `lb-panel-plot` | Plot panel, Chart.js, time series, datasets, OffscreenCanvas rendering |
| `lb-panel-raw-messages` | RawMessages panel, JSON tree, message inspection |
| `lb-panel-user-scripts` | UserScripts panel, Monaco editor, script execution, diagnostics |
| `lb-panel-state-transitions` | StateTransitions panel, discrete state visualization, TimeBasedChart |
| `lb-panel-map` | Map panel, Leaflet, GeoJSON, GPS/NavSatFix data |
| `lb-panel-log` | Log panel, log filtering, virtualized list, autoscroll |
| `lb-panels-general` | PanelExtensionAdapter, panel lifecycle, renderState, general panel patterns |

### Tier 4: Platform & infrastructure

| Agent | Delegate when... |
|-------|-----------------|
| `lb-desktop` | Electron, native menus, IPC, preload scripts, window management |
| `lb-web` | Web platform, webpack config, browser compatibility, COOP/COEP |
| `lb-extensions` | Extension system, IndexedDB cache, remote API, foxe format, contribution points |
| `lb-layouts` | Layout storage, remote sync, permissions, namespace migration |
| `lb-theme` | MUI theme, palette, typography, tss-react styling |

### Tier 5: Analysis (knowledge-only)

| Agent | Delegate when... |
|-------|-----------------|
| `lb-benchmark-analyst` | Interpreting benchmark results/reports, correlating benchmark metrics with code, perf regression triage against a baseline, improvement hypotheses and experiments |

## Decision process

1. Identify the primary domain of the request.
2. **If the task requires editing a file**, check the ownership table above and route to the owning
   agent — not just the most knowledgeable one.
3. If the request spans multiple domains, delegate to the most relevant specialist and mention the
   related agents.
4. If the request is purely about code structure/patterns without domain specificity, use
   `lb-frontend-dev`.
5. If the request involves creating or fixing **unit tests**, use `lb-unit-test`; if it involves
   **E2E / Playwright tests**, use `lb-e2e-test`.
6. For performance issues, identify which subsystem is involved first, then delegate to that domain
   agent; for benchmark report interpretation, start with `lb-benchmark-analyst`, then route any fix
   to the owner of the implicated path.

## Workflows and releases

Structured workflows are user-invoked skills, not delegation targets: `lichtblick-feature-develop`,
`lichtblick-bug-fix`, `lichtblick-open-pr`, `lichtblick-review-pr`, `lichtblick-upstream-sync`,
`lichtblick-feature-adopt`, `lichtblick-setup-worktree` and `lichtblick-release`. Release-cutting
requests (creating a release branch, triggering a release, verifying that a release or RC
published) are not routed to an agent: point the user to `/lichtblick-release`, a human-invoked
runbook.

## Parallelism model

Parallelism happens at two distinct layers — do not conflate them:

1. **Within a single task** — governed by the write-ownership principle above. Multiple agents may
   read the same files; exactly one writer edits a given path. This is logical parallelism inside
   one checkout; no git worktree is involved.
2. **Across independent tasks** — handled at the session level using git worktrees, set up **once
   per task by a human before** the work begins (`/lichtblick-setup-worktree`), ideally with a
   separate session per worktree.

Routing never creates worktrees. Do not expect a delegated agent to provision its own worktree:
delegated agents share this workspace's filesystem and working directory.

## When not to delegate

- Simple questions about the repository structure (answer directly)
- Clarifying questions before routing
- Summarizing which agents and skills are available
