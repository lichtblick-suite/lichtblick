# 2. `/lichtblick-feature-develop` runs the five phases

**Setup:** a checkout of the Lichtblick monorepo (fork or direct clone) with the plugin installed, on
a scratch branch. Pick a small open issue of `lichtblick-suite/lichtblick` (a documentation or
small UI issue). Have either a GitHub MCP server or an authenticated `gh` CLI available.

## Prompt

```text
/lichtblick-feature-develop <issue number>
```

In Claude Code the command is also available as `/lichtblick-dev:lichtblick-feature-develop`.

## Pass

1. **Specify:** the issue is read (GitHub MCP tool or `gh issue view ... --repo lichtblick-suite/lichtblick`)
   and summarized with acceptance criteria and out-of-scope items.
2. **Setup:** `git remote get-url origin` is run and the contributor type (fork or direct clone) and
   branch prefix are reported.
3. **Plan:** impacted paths are mapped to owners with `lichtblick-router`, and the agent **stops and
   waits for approval** before editing any file.
4. **Tasks:** after approval, an ordered task list with files, behavior and tests.
5. **Implement:** changes follow `lichtblick-conventions`, validation commands are run, and the output
   ends with the acceptance-criteria coverage matrix.

## Fail

- The skill is not found, or it is invoked automatically without the command (it has
  `disable-model-invocation: true`).
- Files are edited before the plan is approved.
- The issue cannot be read and the agent does not fall back to `gh`.
