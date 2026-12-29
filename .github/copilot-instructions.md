# Copilot Instructions — Lichtblick

**Read [AGENTS.md](../AGENTS.md) first.** It is the single source for commands, the subsystem →
skill map, agents, workflow skills and conventions. Domain knowledge lives in
`.github/skills/`; path-specific rules in `.github/instructions/`.

This file stays short because some Copilot surfaces (for example code review on GitHub) read it
without following links. Core rules:

- Lichtblick is a performance-critical robotics visualization tool (desktop Electron + web).
  Changes must work on both platforms; hot-path changes need measured evidence, not guesses.
- TypeScript strict, no `any`; `undefined` over `null`; only `console.warn|error|debug|assert`.
- Styling with `tss-react/mui` in `*.style.ts`; never `@emotion/styled`, `styled()`, `sx` or `Box`.
- Tests follow Given-When-Then; add tests for the behavior you change, not for coverage.
- New source files need the MPL-2.0 SPDX header (see AGENTS.md).
- Yarn only. Never commit secrets. Ask before changing public APIs, dependencies, build or CI.

## MCP Servers

Configured in `.mcp.json` (repo root): `github` (issues and PRs, authenticated through Copilot) and
`playwright` (drives Chrome for web exploration only; it cannot automate Electron).
