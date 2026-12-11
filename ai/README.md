# AI agent plugin sources

This folder is the single source of the Lichtblick AI knowledge: the skills and agents that help
contributors work in this monorepo. `yarn ai:build` turns it into the `lichtblick-dev` plugin, which
is published to
[lichtblick-suite/lichtblick-agent-plugins](https://github.com/lichtblick-suite/lichtblick-agent-plugins)
and installs in GitHub Copilot (VS Code, CLI, app), Claude Code, Codex, Cursor, Gemini CLI, OpenCode
and other harnesses that read [Agent Skills](https://agentskills.io).

Skills describe the code, so change them in the same pull request as the code they describe.

## Layout

```text
ai/
├── skills/<name>/SKILL.md     Agent Skills: knowledge, workflows and the router (source of truth)
├── skills/<name>/references/  optional detail loaded on demand
├── agents/<name>.md           agent definitions in a neutral format
├── config.ts                  plugin metadata, MCP servers, tool mappings, transition instructions
├── build.ts                   generator and lint (yarn ai:build / yarn ai:check)
├── lib/                       frontmatter parser, lint rules, renderers
├── templates/README.md        README of the distribution repository
├── schemas/                   Agent Plugins 1.0.0 JSON Schemas used by CI
├── scripts/validate_dist.py   skills-ref and schema validation used by CI
└── evals/                     acceptance scenarios repeated for each release
```

## Commands

| Command | What it does |
|---------|--------------|
| `yarn ai:build` | Lints the sources, rewrites the transition copies in `.github/` and writes the distribution to `ai/dist/lichtblick-agent-plugins` |
| `yarn ai:check` | Lints the sources, fails if the `.github/` copies are out of date, and writes the distribution for validation |
| `yarn ai:build --out <dir> --version <x.y.z>` | Writes the distribution elsewhere, with an explicit version (default: root `package.json`) |
| `yarn ai:build --dist-only --force --out <clone>` | Used by the publish job: regenerates a clone of the distribution repository |

After editing anything under `ai/`, run `yarn ai:build` and commit the regenerated `.github/` files.

## Generated outputs

### Distribution repository (Phase 2 of the packaging plan)

```text
lichtblick-agent-plugins/
├── README.md, LICENSE
├── .claude-plugin/marketplace.json     Claude Code (VS Code also reads it)
├── .github/plugin/marketplace.json     GitHub Copilot CLI
├── .agents/plugins/marketplace.json    Codex
└── plugins/lichtblick-dev/
    ├── plugin.json                     Agent Plugins 1.0 manifest
    ├── mcp.json                        portable MCP configuration (lichtblick-docs, pinned)
    ├── .claude-plugin/plugin.json      Claude Code manifest (lists the Claude agents)
    ├── .mcp.json                       MCP configuration in the Claude Code format
    ├── skills/                         every skill, with metadata.version = plugin version
    ├── com.github.copilot/agents/      lb-*.agent.md for GitHub Copilot
    └── claude/agents/                  lb-*.md subagents for Claude Code
```

The plugin version follows the Lichtblick version. The `Publish agent plugins` job of
`.github/workflows/post-release.yml` regenerates the repository at every stable release, commits
it and tags it `v<version>`. It needs a token with `contents: write` on the distribution repository
in the `AGENT_PLUGINS_TOKEN` secret (it falls back to `LICHTBLICK_GITHUB_TOKEN`).

### Transition copies in this repository

So that Copilot users of this repository keep working while the plugin is adopted, the generator
also writes:

- `.github/skills/` — every skill (no version stamp), with a "generated" notice;
- `.github/agents/` — the agents in the Copilot format;
- `.github/instructions/` — the always-applied rules, extracted from `lichtblick-conventions` and
  the "Coding rules" section of `lichtblick-performance` (see `TRANSITION_INSTRUCTIONS` in
  `config.ts`).

These folders are fully owned by the generator: do not edit them, and expect `yarn ai:check` to
fail on manual changes or extra files. The former prompt files became workflow skills, so
`/lb-feature-develop` is now `/lichtblick-feature-develop`, and so on. Once the plugin is stable,
delete the three folders, the transition code in `build.ts` and `TRANSITION_INSTRUCTIONS`.

While both exist, a skill in `.github/skills` and the plugin skill with the same name have identical
content; Copilot CLI lists them once, as project skills, so the in-repository copy wins.

## Skills

Every skill is a folder `ai/skills/<name>/` with a `SKILL.md` that follows the
[Agent Skills specification](https://agentskills.io/specification):

```markdown
---
name: lichtblick-<topic>
description: "Use when <tasks> in the Lichtblick monorepo (<paths>). Covers <topics>."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# <Title>

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

...

## Related skills

- `lichtblick-<other>` — when to load it
```

| Kind | Frontmatter | Invocation |
|------|-------------|------------|
| Knowledge | `user-invocable: false` | Loaded by the model when relevant; hidden from the `/` menu |
| Workflow (former prompt files) | `disable-model-invocation: true` and `argument-hint` | Only by the user, e.g. `/lichtblick-bug-fix 1234` |
| Router (`lichtblick-router`) | neither | Both |

Rules enforced by `yarn ai:check`:

- `name` equals the folder name, is kebab-case, starts with `lichtblick-`.
- `description` starts with "Use when", mentions Lichtblick, has no `<`/`>`, at most 1024
  characters; `license` is `MPL-2.0`; `compatibility` is set (at most 500 characters).
- The line under the H1 is the guard line above, byte for byte, so nothing activates in other
  repositories.
- No `read_file(...)`, no references to `.github/skills|agents|prompts|instructions` or to
  `*.agent.md`/`*.prompt.md`/`*.instructions.md`, no `@lb-*` mentions, and no relative links that
  leave the skill folder: link repository files with absolute GitHub URLs, or name the path in
  backticks. Links to `references/` inside the skill are fine.
- Every `lichtblick-*` skill and `lb-*` agent mentioned must exist.
- SKILL.md bodies over 500 lines are reported; move detail to `references/`.

The frontmatter is read by a strict parser (no YAML dependency): use one line per key, plain values
only for simple identifiers, double quotes for text, block lists (`- item`) or flow lists
(`[a, b]`), and one level of nested `key: value` for `metadata`. The parser and the vendored
`skills-ref` check run in CI keep the generated files valid for every harness. Besides the six
fields of the Agent Skills spec, only the harness fields `user-invocable`,
`disable-model-invocation` and `argument-hint` are allowed.

## Agents

Agents are thin: a persona, the paths they own and the skills they use. All domain knowledge lives
in skills, so harnesses without custom agents get the same knowledge through `lichtblick-router`.

```markdown
---
name: lb-player
description: "Player subsystem writer ... in the Lichtblick monorepo."
role: writer                       # writer | knowledge | router
tools: [read, edit, search, execute]
owns:                              # writers only; "!" excludes
  - "packages/suite-base/src/players/**"
  - "!packages/suite-base/src/players/FoxgloveWebSocketPlayer/**"
skills:                            # preloaded core knowledge
  - lichtblick-player-internals
  - lichtblick-conventions
related-skills:                    # loaded on demand: skill -> when
  lichtblick-mcap-format: "MCAP format, chunk structure, or indexed reading"
---

You are an expert on the Lichtblick Player layer, ...
```

The generator adds the Ownership, Skills and Documentation sections and renders two dialects:

| Abstract tool | GitHub Copilot (`tools`) | Claude Code |
|---------------|--------------------------|-------------|
| `read` | `read` | `Read` |
| `search` | `search` | `Grep`, `Glob` |
| `edit` | `edit` | `Edit`, `Write`, `NotebookEdit` |
| `execute` | `execute` | `Bash`, `PowerShell` |
| `agent` | `agent` | `Agent` |
| `web` | `web` | `WebFetch`, `WebSearch` |
| `todo`, `browser` | `todo`, `browser` | no restriction |

Copilot agents get an allow-list (`tools`, plus `lichtblick-docs/*` for the documentation MCP
server) and `skills`. Claude Code subagents inherit every tool, including MCP tools and `Skill`, so
the generator denies the Claude tools of each capability the agent lacks (`disallowedTools`) and
preloads the skills with their plugin-qualified names (`lichtblick-dev:<skill>`).

Rules enforced by `yarn ai:check`: names start with `lb-`; writers own at least one path, have
`edit` and load `lichtblick-conventions`; knowledge and router agents own nothing and cannot edit;
skills exist and user-invoked workflows are never preloaded; every ownership pattern matches a
tracked file; no tracked file is owned by two writers (file-type patterns such as
`**/*.test.ts` layer on top of directory ownership); and every agent appears in the routing rules
of `lichtblick-router`. The router's ownership table is generated from the agents at the
`<!-- generated:ownership-table -->` marker.

## Adding or changing content

- **New skill:** create `ai/skills/lichtblick-<topic>/SKILL.md` as above, reference it from the
  agents (`skills` or `related-skills`) or from related skills, then run `yarn ai:build`.
- **New agent:** create `ai/agents/lb-<name>.md`, add it to a tier of the routing rules in
  `ai/skills/lichtblick-router/SKILL.md`, then run `yarn ai:build`.
- **MCP servers:** edit `MCP_SERVERS` in `config.ts` and pin the version.
- **Before a release:** run the scenarios in [evals/](evals/README.md).

## Validation in CI

`.github/workflows/ai-plugins.yml` runs on every pull request:

1. `yarn ai:check` (lint, ownership against the file tree, drift of the `.github/` copies);
2. `ai/scripts/validate_dist.py` with the Agent Skills reference validator (`skills-ref`) and the
   Agent Plugins 1.0.0 schemas for `plugin.json` and `mcp.json`;
3. `claude plugin validate` on the marketplace and on the plugin.

To run steps 2 and 3 locally (needs [uv](https://docs.astral.sh/uv/)):

```sh
yarn ai:build
uv run --no-project \
  --with "skills-ref @ git+https://github.com/agentskills/agentskills@83021e2be457a9b6679148719c1f6074f0ad975e#subdirectory=skills-ref" \
  --with jsonschema==4.26.0 \
  python ai/scripts/validate_dist.py ai/dist/lichtblick-agent-plugins
npx @anthropic-ai/claude-code plugin validate ai/dist/lichtblick-agent-plugins
npx @anthropic-ai/claude-code plugin validate ai/dist/lichtblick-agent-plugins/plugins/lichtblick-dev
```
