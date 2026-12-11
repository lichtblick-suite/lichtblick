---
name: lichtblick-feature-adopt
description: "Use when evaluating and adopting a specific upstream feature (PR, commits or tag from lichtblick-suite/lichtblick) into a downstream Lichtblick branch. Runs a structured compatibility and risk assessment, decides adopt as-is, adapt, defer or reject, and integrates after a human checkpoint."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick or a fork) with Node.js 24+ and Yarn 4 via Corepack; git, and the GitHub CLI (gh) when no GitHub MCP server is available."
disable-model-invocation: true
argument-hint: "[upstream PR, commits or tag]"
---

# SDD upstream feature adoption

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this workflow when adopting a specific upstream feature into a downstream branch.

## Inputs

- Upstream PR/commit(s)/tag introducing the feature — the text given with the command; ask for it
  if it is missing. Read a PR with the GitHub MCP tools if they are available; otherwise
  `gh pr view <n> --repo lichtblick-suite/lichtblick` and `gh pr diff <n> --repo lichtblick-suite/lichtblick`.
- Local branch target
- Optional adoption constraints

## Phase 1: Specify

1. Describe the upstream feature:
   - User value
   - Technical scope
   - Dependencies
2. Define desired local outcome and acceptance criteria.

## Phase 2: Plan

1. Evaluate compatibility:
   - Public/internal APIs
   - Existing local modifications
   - Performance and memory implications
2. Choose adoption approach:
   - Adopt as-is
   - Adopt with adaptation
   - Defer
   - Reject
3. Define implementation and validation plan.

Human checkpoint:
- Wait for approval on adoption decision and approach.

## Phase 3: Tasks

Create concrete tasks for:
1. Code integration
2. Local adaptations
3. Test updates
4. Documentation updates

## Phase 4: Implement and verify

1. Integrate feature changes.
2. Apply local adaptations with clear rationale, following `lichtblick-conventions` and the domain
   skills that `lichtblick-router` lists for the affected paths.
3. Verify acceptance criteria and regression safety.

## Output format

- Feature summary
- Compatibility analysis
- Adoption decision + rationale
- Task checklist
- Validation results
- Deferred items
