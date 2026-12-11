---
name: lichtblick-bug-fix
description: "Use when fixing a bug or regression in the Lichtblick monorepo from a bug report or GitHub issue. Runs the SDD workflow Specify → Setup → Diagnose → Plan → Implement and verify, with a human checkpoint on the diagnosis and fix strategy before editing."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack; git, and the GitHub CLI (gh) when no GitHub MCP server is available."
disable-model-invocation: true
argument-hint: "[issue number or URL]"
---

# SDD bug fix

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this workflow for bug reports and regressions.

## Inputs

- Bug report (issue number/URL) — the text given with the command; ask for it if it is missing.
  Read the issue with the GitHub MCP tools if they are available (for example `issue_read` or
  `get_issue`); otherwise run
  `gh issue view <number> --repo lichtblick-suite/lichtblick --json number,title,body,labels,comments`.
- Environment details (platform, data source, version)
- Reproduction steps

## Phase 1: Specify the bug

1. Define current behavior and expected behavior.
2. Reproduce the issue with minimal steps.
3. Document scope:
   - Affected components
   - User impact
   - Severity

## Phase 2: Setup

Determine the contributor's git context:

1. Run `git remote get-url origin` to detect **fork** vs. **direct clone**.
   - URL contains `lichtblick-suite/lichtblick` → direct clone (core team).
   - Otherwise → fork (community contributor).
2. Ensure the working branch uses the `bugfix/` prefix and targets `develop`.
3. For fork contributors, rebase on upstream `develop`:
   ```sh
   git fetch upstream && git rebase upstream/develop
   ```
4. **Optional — parallel work:** If this fix runs alongside other independent SDD tasks, set it up
   in a dedicated git worktree first (run `/lichtblick-setup-worktree`) and run the rest of this
   workflow inside that worktree. This keeps each task on its own branch and checkout.

## Phase 3: Diagnose

1. Identify likely root cause. Use the `lichtblick-router` skill to find the subsystem and load its
   skills.
2. Confirm root cause with code evidence or instrumentation.
3. Identify related code paths and potential side effects.

## Phase 4: Plan

1. Propose the smallest safe fix.
2. Define regression tests:
   - Unit tests (`lb-unit-test` agent when subagents are available, otherwise the
     `lichtblick-unit-testing` skill)
   - E2E tests when behavior is integration-level (`lb-e2e-test` agent, otherwise the
     `lichtblick-e2e-playwright-mcp` skill)
3. Define validation commands.

Human checkpoint:
- Wait for approval of diagnosis and fix strategy before editing files.

## Phase 5: Implement and verify

1. Implement the fix, following `lichtblick-conventions`.
2. Add or update regression tests.
3. Run validation and report outcomes.

## Output format

- Reproduction status
- Root cause statement
- Planned fix
- Test changes
- Validation results
- Residual risks
