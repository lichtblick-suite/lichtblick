---
name: lichtblick-feature-develop
description: "Use when implementing a feature for the Lichtblick monorepo from a GitHub issue. Runs the SDD workflow Specify → Setup → Plan → Tasks → Implement with a human checkpoint before any file is edited, using the issue as the source of truth."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack; git, and the GitHub CLI (gh) when no GitHub MCP server is available."
disable-model-invocation: true
argument-hint: "[issue number or URL]"
---

# SDD feature development

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this workflow when implementing a feature from a GitHub issue.

## Inputs

- GitHub issue number or URL — the text given with the command; ask for it if it is missing
- Optional constraints (target files, non-goals, timeline)

## Tools

| Need | How |
|------|-----|
| Read the issue | Use the GitHub MCP tools if they are available (for example `issue_read` or `get_issue`); otherwise run `gh issue view <number> --repo lichtblick-suite/lichtblick --json number,title,body,labels,comments` (or `gh issue view <url>`). |
| Explore the running web app | Optional: a Playwright MCP server (the monorepo's `.mcp.json` configures one named `playwright`), Chrome only, for web E2E discovery. |
| Lichtblick documentation and extension API | The `lichtblick-docs` MCP tools (`docs_search`, `docs_fetch`, `extension_api_get`) before any web search. |

## Phase 1: Specify

1. Read the GitHub issue and extract:
   - Problem statement
   - Acceptance criteria
   - Definition of done
   - Explicit out-of-scope items
2. If criteria are ambiguous, ask clarifying questions before coding.
3. Produce a concise specification summary.

## Phase 2: Setup

Determine the contributor's git context to ensure correct branching and PR mechanics:

1. Run `git remote get-url origin` to detect whether the workspace is a **fork** or **direct clone**.
   - URL contains `lichtblick-suite/lichtblick` → **direct clone** (core team).
   - Otherwise → **fork** (community contributor).
2. Ensure the working branch follows the
   [branching strategy](https://github.com/lichtblick-suite/lichtblick/blob/develop/CONTRIBUTING.md)
   (`CONTRIBUTING.md` at the repository root):
   - Features/bugfixes: `feature/` or `bugfix/` prefix, targeting `develop`.
   - Releases/hotfixes (core team only): `release/major/`, `release/minor/`, or `hotfix/` prefix,
     targeting `main`.
3. For fork contributors, ensure the branch is rebased on upstream `develop`:
   ```sh
   git fetch upstream && git rebase upstream/develop
   ```
4. **Optional — parallel work:** If this task runs alongside other independent SDD tasks, set it up
   in a dedicated git worktree first (run `/lichtblick-setup-worktree`) and run the rest of this
   workflow inside that worktree. This keeps each task on its own branch and checkout.

This context is carried forward to Phase 5 (PR creation with `/lichtblick-open-pr`).

## Phase 3: Plan

1. Analyze impacted areas in the codebase.
2. Propose implementation steps and testing strategy.
3. Identify risks and rollback strategy.
4. Use the `lichtblick-router` skill to find the owner of each impacted path: delegate to the owning
   `lb-*` agent when subagents are available, otherwise load the skills listed for that owner.

Human checkpoint:
- Wait for approval of the plan before editing files.

## Phase 4: Tasks

1. Convert the plan into ordered, verifiable tasks.
2. For each task, include:
   - Files to modify
   - Expected behavior change
   - Required tests

## Phase 5: Implement

1. Execute tasks in order with minimal, focused changes, following `lichtblick-conventions`.
2. Run targeted tests first, then broader validation (`yarn lint`, `yarn run tsc --noEmit`,
   `yarn test`).
3. Confirm each acceptance criterion is satisfied.

## Output format

- Specification summary
- Implementation plan
- Task checklist
- Change summary
- Validation results (tests/lint/type-check)
- Acceptance criteria coverage matrix
