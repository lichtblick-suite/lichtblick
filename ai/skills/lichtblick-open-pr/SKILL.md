---
name: lichtblick-open-pr
description: "Use when changes in the Lichtblick monorepo are ready for review and a pull request must be opened. Detects fork vs core-team clone, fills .github/pull_request_template.md with scope, validation evidence, acceptance-criteria coverage and risk notes, and opens the PR (draft if criteria are unverified)."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack; git, and the GitHub CLI (gh) when no GitHub MCP server is available."
disable-model-invocation: true
argument-hint: "[related issue number]"
---

# Open a pull request

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Use this workflow when changes are ready for review.

## Inputs

- Source branch
- Target branch (default: `develop`; release and hotfix branches target `main`)
- Related issue number(s) — the text given with the command, if any

## Detect contributor type

Before creating the PR, determine whether the contributor is working from a **fork** or a **direct
branch**:

1. Run `git remote get-url origin` to obtain the push URL.
2. If the URL contains `lichtblick-suite/lichtblick` → **direct branch** (core team).
3. Otherwise → **fork** (community contributor).

This distinction controls the `head` value of the pull request:

| Contributor type | `head` value | Example |
|------------------|--------------|---------|
| Core team | `<branch>` | `feature/my-feature` |
| Community (fork) | `<fork-owner>:<branch>` | `octocat:feature/my-feature` |

To resolve the fork owner, parse the `origin` remote URL (e.g., `github.com/<owner>/lichtblick`).

## GitHub access

- **Read the linked issue** to verify acceptance criteria coverage: GitHub MCP tools if available
  (for example `issue_read` or `get_issue`); otherwise
  `gh issue view <number> --repo lichtblick-suite/lichtblick --json title,body,comments`.
- **Create the PR** with the generated title, body and the `head` value from the detection step:
  GitHub MCP tools if available (for example `create_pull_request`); otherwise
  `gh pr create --repo lichtblick-suite/lichtblick --base <target> --head <head> --title "<title>" --body-file <file>`
  (add `--draft` when needed).
- **Confirm** the PR URL and link it back in the issue comments (MCP tools, or
  `gh issue comment <number> --repo lichtblick-suite/lichtblick --body "<text>"`).

## Workflow

1. Summarize implemented scope and non-goals.
2. Generate the PR title and description using `.github/pull_request_template.md` (repository
   root) as the PR body structure.
3. Fill each template section:
   - **User-Facing Changes**: Describe changes visible to end users (used as changelog entry).
   - **Description**: Link relevant GitHub issues (`Closes #<number>`). Add context about the
     implementation approach.
   - **Checklist**: Mark completed items; leave unchecked items with a note if not applicable.
4. Append the following after the template sections:
   - Acceptance criteria coverage (cross-check against linked issue)
   - Risk and rollback notes
5. Confirm pre-submit checks are green (lint, type-check, tests).
6. Open as **draft** if any acceptance criterion is still unverified.

## CodeRabbit

Once the PR is opened as non-draft targeting `develop` or `main`, CodeRabbit will auto-review it.

- Do not request human review before CodeRabbit has posted its summary.
- Address CodeRabbit's Critical and High findings before requesting human review
  (`/lichtblick-review-pr` covers both the review and implementing CodeRabbit's suggestions).

## Output format

- Proposed PR title
- PR description body
- Validation checklist
- Reviewer focus areas
