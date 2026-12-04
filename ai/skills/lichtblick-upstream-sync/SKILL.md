---
name: lichtblick-upstream-sync
description: "Use when synchronizing a downstream Lichtblick fork with upstream changes (lichtblick-suite/lichtblick). Runs Specify → Plan → Tasks → Implement with an explicit sync strategy (merge, rebase or cherry-pick), risk matrix, rollback plan and a human checkpoint before applying changes."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick or a fork) with Node.js 24+ and Yarn 4 via Corepack; git."
disable-model-invocation: true
argument-hint: "[upstream base..target refs]"
---

# SDD upstream sync

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this workflow when synchronizing a downstream fork with upstream changes.

## Inputs

- Upstream base and target refs (tag/branch/commit) — the text given with the command; ask for them
  if they are missing
- Local target branch
- Optional scope constraints (paths/subsystems)

## Phase 1: Specify

1. Compute the upstream change set (for example `git log --oneline <base>..<target>` and
   `git diff --stat <base>..<target>`).
2. Summarize:
   - New features
   - Bug fixes
   - Breaking changes
   - Dependency updates
3. Identify local customizations likely to conflict.

## Phase 2: Plan

1. Choose sync strategy:
   - Merge
   - Rebase
   - Cherry-pick subset
2. Produce impact analysis:
   - API compatibility
   - Build/test impact
   - Extension/contribution-point impact
3. Define risk matrix and rollback plan.

Human checkpoint:
- Wait for approval of sync strategy before applying changes.

## Phase 3: Tasks

Create an ordered task list for:
1. Conflict resolution
2. Adaptation of local customizations
3. Test updates
4. Documentation updates

## Phase 4: Implement and verify

1. Execute approved sync strategy.
2. Resolve conflicts with explicit rationale; use the `lichtblick-router` skill to load the right
   domain skills for conflicting subsystems.
3. Run full validation suite (`yarn lint`, `yarn run tsc --noEmit`, `yarn test`).
4. Summarize accepted, adapted, and deferred upstream changes.

## Output format

- Sync scope summary
- Chosen strategy + rationale
- Risk and compatibility report
- Conflict resolution log
- Validation results
- Follow-up tasks
