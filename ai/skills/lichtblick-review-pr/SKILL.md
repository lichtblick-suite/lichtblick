---
name: lichtblick-review-pr
description: "Use when reviewing a pull request of the Lichtblick monorepo before merge, or when implementing CodeRabbit's suggestions on it. Phase 1 is a structured review that builds on CodeRabbit's findings (correctness, compatibility, performance, security, tests, acceptance criteria); phase 2 extracts CodeRabbit's 'Prompt for AI Agents' and implements it after confirmation."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack; git, and the GitHub CLI (gh) when no GitHub MCP server is available."
disable-model-invocation: true
argument-hint: "[PR number or URL] [review|implement]"
---

# Review a pull request

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this workflow to review a pull request before merge. It has two independent phases — run them
separately or together depending on what you need.

## GitHub access

Use the GitHub MCP tools when they are available; otherwise use the GitHub CLI against
`lichtblick-suite/lichtblick`:

| Need | GitHub CLI fallback |
|------|---------------------|
| PR metadata and description | `gh pr view <n> --repo lichtblick-suite/lichtblick` |
| Diff | `gh pr diff <n> --repo lichtblick-suite/lichtblick` |
| Inline review comments | `gh api repos/lichtblick-suite/lichtblick/pulls/<n>/comments --paginate` |
| Top-level comments (review summaries) | `gh api repos/lichtblick-suite/lichtblick/issues/<n>/comments --paginate` |
| Linked issue | `gh issue view <number> --repo lichtblick-suite/lichtblick --json title,body` |

---

## Phase 1 — Review

### Inputs

- PR number or URL — the text given with the command; ask for it if it is missing
- Optional focus areas

### CodeRabbit integration

CodeRabbit runs automatically on every non-draft PR targeting `develop` or `main`.

Before starting a manual review:
1. Check whether CodeRabbit has already posted its review.
2. If not yet posted (PR just opened), wait or trigger manually with `@coderabbitai review`.
3. Use CodeRabbit's findings as the baseline — do not duplicate what it already flagged.
4. Focus manual review on areas CodeRabbit cannot reason about: domain correctness, architecture
   decisions, and acceptance-criteria coverage.

To request a fresh CodeRabbit pass on an existing PR, comment:
```sh
@coderabbitai review
```

### Review dimensions

1. Correctness and regressions
2. API and behavior compatibility
3. Performance risks — pay special attention here. Check hot paths against the coding rules of the
   `lichtblick-performance` skill, and use the rest of that skill for deep analysis. Focus on:
   - Allocations inside render loops, `requestAnimationFrame`, or player `tick()` paths
   - Lost reference stability or missing memoization causing avoidable re-renders
   - Main-thread work >16ms that should move to a Web Worker
   - Large buffers copied instead of zero-copy `Comlink.transfer`
   - Cache/memory budgets exceeded (player message cache, block caps)

   CodeRabbit applies per-path performance checks (see `.coderabbit.yaml` at the repository root);
   use its findings as the baseline and focus manual review on non-obvious regressions. Apply
   "measure before you optimize" — raise concerns only with concrete impact.
4. Security risks
5. Test coverage gaps
6. Acceptance criteria coverage (cross-check against linked GitHub issue)
7. Documentation and migration notes

### Workflow

1. Fetch the PR diff (GitHub MCP tools or `gh pr diff`), or read it from context.
2. Read CodeRabbit's posted review (if available) and note already-covered findings.
3. Classify additional findings by severity:
   - Critical
   - High
   - Medium
   - Low
4. For each finding, provide:
   - File/location
   - Problem
   - Suggested fix
5. If no findings beyond CodeRabbit's, state residual risks and testing gaps.

### Output format

- CodeRabbit summary (link/status)
- Additional findings ordered by severity
- Open questions/assumptions
- Merge readiness recommendation

---

## Phase 2 — Implement CodeRabbit suggestions

Use this phase when CodeRabbit has posted a review and you want to implement its corrections.

### How CodeRabbit exposes its suggestions

After posting a review, CodeRabbit includes a collapsible section in its PR comment:

> **Prompt for AI Agents** (also labelled "Prompt for all review comments with AI agents")

This section contains a self-contained prompt listing every finding with file locations, problems,
and suggested fixes — ready to be given directly to a coding agent.

### Workflow

1. Fetch the PR review comments: inline review comments and top-level issue comments (the latter
   hold the review summaries) — see "GitHub access" above.
2. Find the comment authored by `coderabbitai[bot]`.
3. Locate the section starting with the heading **"Prompt for AI Agents"** or
   **"Prompt for all review comments with AI agents"** inside that comment.
4. Extract the full prompt text from that section (everything until the next top-level heading
   or end of comment).
5. Present the extracted prompt to the user for confirmation before proceeding.

Human checkpoint:
- Show the extracted CodeRabbit prompt and ask the user to confirm before implementing.

6. Once confirmed, route each finding to the owner of the affected files with the
   `lichtblick-router` skill (delegate to the `lb-*` agent when subagents are available, otherwise
   load that owner's skills yourself). Typical owners:

   | Finding type / affected path | Owner |
   |------------------------------|-------|
   | `packages/**/*.tsx`, `packages/**/*.ts` (React/UI) | `lb-frontend-dev` |
   | `**/*.test.ts`, `**/*.test.tsx` | `lb-unit-test` |
   | `e2e/**` | `lb-e2e-test` |
   | `packages/suite-base/src/players/**` | `lb-player` |
   | `packages/suite-base/src/panels/**` | the relevant `lb-panel-*` agent or `lb-panels-general` |
   | Cross-cutting or unclear | `lb-orchestrator` |

7. After each fix is applied, verify:
   - `yarn lint` passes on affected files
   - Related tests still pass: `yarn test --testPathPattern=<affected file>`
8. Do not implement findings marked as **nitpick** or **informational** unless the user
   explicitly requests it.

### Output format

- Extracted CodeRabbit AI agent prompt (verbatim, for confirmation)
- List of findings to be implemented (filtered: exclude nitpicks unless requested)
- Delegation plan (which owner handles which finding)
- Implementation results per finding
- Validation summary (lint + tests)
