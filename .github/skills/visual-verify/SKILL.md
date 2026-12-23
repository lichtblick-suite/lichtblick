---
name: visual-verify
description: "Check that a Lichtblick UI or rendering change actually looks and behaves right, instead of assuming it does: capture deterministic screenshots of benchmark scenarios (Plot, 3D) on base and head, explore the running web app with Playwright MCP (accessibility snapshot + screenshot), and back every visual check with an executable assertion. Use after changing panels, rendering, layouts, themes, dialogs or other visible UI, or when asked to show that a UI change works."
---

# Visual Verify

A screenshot that looks right is not proof that the feature works, and a passing test is not proof
that it looks right. Use both: a visual check for appearance and an executable assertion for
behavior. Electron and web differ; verify the platform the change targets.

## Pick the method

| Change | Method |
| --- | --- |
| Rendering of Plot or 3D (data-driven output) | **A. Scenario screenshots** (deterministic data and layout) |
| Interactive UI in the web app (menus, dialogs, panels settings, layouts) | **B. Playwright MCP exploration** |
| A component in isolation, light and dark themes | `/lb-ui-mock` (Storybook) |
| Desktop-only behavior (menus, IPC, file dialogs, windows) | **C. Desktop E2E spec** via `@lb-e2e-test` |

## A. Scenario screenshots (base vs head)

The benchmark scenarios load a fixed layout and data (`?scenario=<id>`; `sinewave` → Plot,
`pointcloud` / `transform` → 3D). `BENCHMARK_SCREENSHOTS=all` captures `loaded`, `mid` and `end`
viewport PNGs into `benchmark/.artifacts/screenshots/`. This mode distorts metrics, so never mix
these runs with [perf-verify](../perf-verify/SKILL.md) runs.

```sh
yarn benchmark:build:prod
BENCHMARK_SCREENSHOTS=all yarn test:e2e:benchmark:web scenarios -g "<scenarioId>"
ls benchmark/.artifacts/screenshots/ | grep "<scenarioId>"
```

Repeat in a base worktree (see `perf-verify` step 2) and open the matching PNGs from both trees
with the image viewer tool. Describe concrete differences (missing series, wrong colors, axes,
empty panels, error overlays). Web 3D uses SwiftShader, so expect correct but slow frames.

## B. Playwright MCP exploration (web)

1. Ask the user to run `yarn web:serve` (http://localhost:8080) and confirm it is up.
2. Navigate with the `playwright` MCP tools. Use the **accessibility snapshot** to find and drive
   elements (roles, names, `data-testid`) and a **screenshot** only to judge appearance.
3. Exercise the changed flow, including one edge case (empty data, long names, narrow panel).
4. Turn what you verified into a durable check: a unit test for the component logic, or a web E2E
   spec when the behavior is web-specific (desktop first otherwise, via `@lb-e2e-test`).

## C. Desktop (Electron)

Playwright MCP cannot drive Electron. Write or extend a desktop spec under `e2e/tests/desktop/`
with `@lb-e2e-test` and run it with `yarn test:e2e:desktop <file-fragment>`. Assert state through
roles, `data-testid` and `aria-*` attributes.

## Report

- What you looked at (scenario/flow, platform, base vs head), the screenshot paths, and what you
  saw.
- Which assertions now cover the behavior, and the command plus result that ran them.
- What you could not verify (for example Electron-only behavior without a desktop build).
