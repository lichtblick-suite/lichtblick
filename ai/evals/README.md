# Agent plugin evals

Manual acceptance checks for the `lichtblick-dev` plugin, repeated before each release of the
plugin (every stable Lichtblick release) and whenever skills, agents or the generator change.

## Matrix

Run the four scenarios in each harness and record the result (✅ pass, ❌ fail, ➖ not applicable)
with the plugin version and the harness version. Copy the table into the release PR or into
`results/<version>.md`.

| Scenario | Copilot (VS Code) | Copilot CLI | Claude Code | Codex | Cursor |
|----------|-------------------|-------------|-------------|-------|--------|
| [1. Domain question loads the right skill](scenarios/01-domain-question.md) | | | | | |
| [2. `/lichtblick-feature-develop` runs the five phases](scenarios/02-feature-develop.md) | | | | | |
| [3. Documentation questions use `docs_search`](scenarios/03-docs-mcp.md) | | | | | |
| [4. Nothing activates outside Lichtblick](scenarios/04-outside-lichtblick.md) | | | | | |

Cursor installs the skills only (`npx skills add`) plus the MCP server by hand, so scenario 2 runs
the skill directly and agents are not available there.

## Install the build under test

Build the distribution from the monorepo, then install it from the local folder instead of the
published marketplace:

```sh
yarn ai:build
DIST=$PWD/ai/dist/lichtblick-agent-plugins
```

| Harness | Install from the local build |
|---------|------------------------------|
| Claude Code | `claude --plugin-dir "$DIST/plugins/lichtblick-dev"` (one session), or `/plugin marketplace add "$DIST"` then `/plugin install lichtblick-dev@lichtblick` |
| Copilot CLI | `copilot plugin marketplace add "$DIST"`, then `copilot plugin install lichtblick-dev@lichtblick` |
| VS Code | **Chat: Install Plugin from Source** with `$DIST/plugins/lichtblick-dev`, or the `chat.pluginLocations` setting |
| Codex | `codex plugin marketplace add "$DIST"`, then install `lichtblick-dev` from the Plugins directory |
| Cursor | `npx skills add "$DIST"`, plus the `lichtblick-docs` MCP server from the distribution README |

To compare against the transition copies instead, open the monorepo in VS Code without the plugin:
Copilot then reads `.github/skills`, `.github/agents` and `.github/instructions`.

## What counts as a pass

Each scenario file lists the prompt, the setup, the expected behavior and the signals of a failure.
Check the tool/skill activity in the transcript, not only the final answer: a correct answer that
did not load the expected skill or tool is a fail for scenarios 1 and 3.
