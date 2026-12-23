---
name: lb-bug-fix
description: "Structured bug-fix workflow (Reproduce -> Diagnose -> Plan -> Implement -> Verify) with a failing regression test before the fix. Use for bug reports and regressions."
argument-hint: "[issue number or URL]"
disable-model-invocation: true
---

Use this workflow for bug reports and regressions.

## Inputs

- Bug report (issue number/URL)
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
4. **Optional — parallel work:** If this fix runs alongside other independent SDD tasks, set it up in a dedicated git worktree first (see [`/lb-setup-worktree`](../lb-setup-worktree/SKILL.md)) and run the rest of this workflow inside that worktree. This keeps each task on its own branch and checkout.

## Phase 3: Diagnose

1. Identify likely root cause.
2. Confirm root cause with code evidence or instrumentation.
3. Identify related code paths and potential side effects.

## Phase 4: Plan

1. Propose the smallest safe fix.
2. Define regression tests:
   - Unit tests (load the `unit-testing` and `test-conventions` skills)
   - E2E tests via `@lb-e2e-test` when behavior is integration-level
3. Define validation commands.

Human checkpoint:
- Wait for approval of diagnosis and fix strategy before editing files.

## Phase 5: Implement and verify

1. **Write the regression test first** and run it: it must fail on the current code for the reason
   in the root-cause statement. If it passes, the diagnosis or the test is wrong; go back to
   Phase 3. If the bug can't be reproduced in a test (e.g. timing on real hardware), say so and
   record how you reproduced it instead.
2. Implement the fix.
3. Run the same test: it must now pass. Then run the related tests, `yarn run tsc --noEmit` and
   `yarn lint` for the touched files.
4. For visible or hot-path bugs, also run the `visual-verify` or `perf-verify` skill.
5. Report each command with its result.

## Output format

- Reproduction status
- Root cause statement
- Planned fix
- Test changes (with the failing-before / passing-after runs)
- Validation results
- Residual risks
