---
name: lichtblick-e2e-playwright-mcp
description: "Use when writing, fixing or reviewing Playwright E2E tests in the Lichtblick monorepo: Electron desktop specs in `e2e/tests/desktop`, web specs in `e2e/tests/web`, `e2e/fixtures` (Electron fixture with `mainWindow`, `loadFiles`) and `e2e/page-objects`. Covers desktop vs web workflows, mandatory `@smoke`/`@regression` tags, selector strategy (`data-testid`, menuitem roles, hover-to-reveal buttons), adding `data-testid` to source components, file naming, templates, commands and exploring the running web app with the Playwright MCP server."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# E2E testing with Playwright and Playwright MCP

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Playwright E2E tests for the Lichtblick desktop (Electron) and web apps live in `e2e/`. Selectors are
discovered by reading source code and existing test files; for web tests only, the running app can
also be explored through the Playwright MCP server configured in `.mcp.json` at the repo root.
Follow `lichtblick-test-conventions` for the GWT pattern and core quality rules.

## Test architecture

### Two platforms

| Platform | Runner | Base URL / Entry | Config |
| --- | --- | --- | --- |
| **Web** | Chromium | `http://localhost:8080` (via `yarn web:serve`) | `e2e/tests/web/playwright.config.ts` |
| **Desktop** | Electron | Custom `electronApp` fixture | `e2e/tests/desktop/playwright.config.ts` |

**Primary focus: desktop.** Default to desktop; write web tests only when the behavior is web-specific
(e.g., URL-based data loading, multi-tab `BroadcastChannel` sync, timestamp URL parameters).

## Before writing any test

1. **Ask the user to start the application** before proceeding. For web tests, confirm that `yarn web:serve` is running at `http://localhost:8080`. For desktop tests, confirm that the desktop build exists (`yarn desktop:build:dev`). Do not proceed until the user confirms the app is running.
2. Load the `lichtblick-test-conventions` skill (GWT pattern, core quality rules, test-writing workflow).
3. Read at least one **existing sibling spec file** in the same `e2e/tests/desktop/` subdirectory (or `e2e/tests/web/` for web tests) to match the exact style.

> **Critical rules:**
> - **Tagging (mandatory)**: every test carries `{ tag: "@smoke" }` or `{ tag: "@regression" }` as the second argument. **Never emit a test without a tag.** Criteria: see "Test tagging".
> - **Menu items**: ALWAYS use `getByRole("menuitem", { name: "..." })`, NEVER `getByTestId(...)` for menu items — even if `data-testid` exists on the `<MenuItem>` in source code. This is a codebase convention.
> - **Hidden action buttons**: some UI elements have `visibility: hidden` and only appear on hover (e.g., layout row action buttons). You MUST `hover()` the parent element before clicking. Read the source component's `.style.ts` file to check for CSS visibility rules (see "Hover-to-reveal elements").
> - **Desktop tests never use a browser or Playwright MCP** (see "Desktop tests").

## Workflow

### Web tests

1. Ensure `yarn web:serve` is running at `http://localhost:8080`.
2. If a Playwright MCP server is available (the monorepo's `.mcp.json` configures one named `playwright`), use it to explore the running web app; never for desktop tests:
   - Navigate to the target URL or state
   - Take accessibility snapshots to discover stable selectors
   - Interact with elements to verify behavior before coding
   - Use `--caps testing` assertions to verify visibility
3. Extract stable selectors from the snapshot: `data-testid`, role-based, or `aria-*` (prefer `data-testid` and role-based).
4. Write the test following the GWT pattern, using the verified selectors.
5. Run `yarn test:e2e:web:debug <filter>` to verify it passes.

### Desktop tests

> **DO NOT open a browser or use Playwright MCP tools for desktop tests.**
> MCP controls Chromium (web), not Electron. Desktop tests run headless
> (`headless: true` in `playwright.config.ts`) via a custom Electron fixture.
> Selectors may behave differently in Electron vs Chrome. Using MCP adds
> overhead and produces unreliable results for desktop tests.

1. **Discover selectors by reading code, not by browsing:**
   - Read existing desktop spec files in `e2e/tests/desktop/` to find proven selector patterns
   - Read Page Object Models in `e2e/page-objects/` for reusable methods
   - Read source components (e.g., `packages/suite-base/src/components/`) to find `data-testid` attributes, role-based elements, and CSS visibility rules
2. Check source components for existing `data-testid` attributes.
3. If no stable selector exists, add `data-testid` (and `aria-pressed` for toggles) to the source component (see "Source instrumentation").
4. Write the test following the GWT pattern.
5. Run `yarn test:e2e:desktop:debug <filter>` to verify.

## Playwright MCP server (web tests only)

The MCP server is configured in `.mcp.json` (repo root) as `playwright`, with `--isolated`,
`--browser chrome`, `--codegen typescript`, and `--caps testing`. Key limitations:

- MCP controls the **web** app (Chrome) — it **cannot drive the Electron desktop app**. The Chromium browser controlled by MCP is not equivalent to the Electron runtime used by desktop tests, so desktop selectors come from existing desktop test files, Page Object Models (`e2e/page-objects/`) and source components.
- MCP `browser_run_code` does not have access to Node.js globals (`process`, `require`) — use absolute paths or avoid file operations in code snippets
- Screenshots and snapshots are saved under `.playwright-mcp/` (gitignored)

## File naming and placement

```text
e2e/tests/desktop/<category>/<feature-name>.desktop.spec.ts
e2e/tests/web/<category>/<feature-name>.web.spec.ts
```

Filename pattern: `{feature-name}.{platform}.spec.ts` — e.g. `loop-playback.desktop.spec.ts`,
`sync-playback.web.spec.ts`.

Category directories:

```text
e2e/tests/
  desktop/
    open-files/
    sidebar/
    layout/
    extension/
    panel/
    player/
    settings/
    topics/
    variables/
    menu/
    remote-data/
  web/
    open-files/
```

Group new tests under the most relevant subdirectory. Create a new subdirectory if no existing one fits.

## Required file header

All spec files must include the MPL-2.0 SPDX header:

```typescript
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
```

## Test tagging

Every test **must** carry exactly one tag, `{ tag: "@smoke" }` or `{ tag: "@regression" }`, as the
second argument of `test()` (or of `test.describe()` to tag every test in a block). The tag controls
which CI pipeline executes it.

| Tag | CI trigger | Criteria |
|---|---|---|
| `@smoke` | Every PR push | Primary happy-path a user encounters immediately: opening files, basic player controls (play/pause), primary layout actions (create, open), and main menu navigation. Must be fast (<30 s). |
| `@regression` | Nightly (02:00 UTC) + push to `develop` / `main` | Edge cases, secondary interactions (e.g., keyboard shortcut variants, speed variants), extended scenarios (e.g., speed changes, timestamp switching, topic filtering), or slower workflows (e.g., extensions, remote data, WebSocket). |

### Syntax

```typescript
// Single test
test("should open a file", { tag: "@smoke" }, async ({ mainWindow }) => { ... });

// All tests in a describe block
test.describe("extension lifecycle", { tag: "@regression" }, () => { ... });
```

## Test structure templates

### Desktop

```typescript
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { changeToEpochFormat } from "../../../fixtures/change-to-epoch-format";
import { test, expect } from "../../../fixtures/electron";
import { loadFiles } from "../../../fixtures/load-files";

/**
 * GIVEN <precondition>
 * WHEN <action>
 * THEN <expected outcome>
 */
test("should <outcome> when <condition>", { tag: "@smoke" }, async ({ mainWindow }) => {
    // Given
    await loadFiles({ mainWindow, filenames: "example.mcap" });

    // When
    await mainWindow.getByTestId("some-button").click();

    // Then
    await expect(mainWindow.getByTestId("some-button")).toHaveAttribute("aria-pressed", "true");
});
```

### Web

```typescript
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { test, expect } from "@playwright/test";

/**
 * GIVEN <precondition>
 * WHEN <action>
 * THEN <expected outcome>
 */
test("should <outcome> when <condition>", { tag: "@smoke" }, async ({ page }) => {
    // Given
    await page.goto("http://localhost:8080");
    await page.getByTestId("DataSourceDialog").getByTestId("CloseIcon").click();

    // When
    await page.getByTestId("some-button").click();

    // Then
    await expect(page.getByTestId("some-button")).toHaveAttribute("aria-pressed", "true");
});
```

## Fixtures reference

Desktop specs import `test`/`expect` from `e2e/fixtures/electron.ts` (fixtures `mainWindow`, `electronApp`, `electronArgs`, `preInstalledExtensions`); web specs use `@playwright/test`.
Helper fixtures: `loadFiles`, `changeToEpochFormat`, `launchWebsocket`, `loadFromFilePicker`, `TEST_MCAP_URL`.
Imports, arguments and behavior: [references/fixtures.md](references/fixtures.md).

## Selector strategy

### Priority order

1. **`data-testid`** — most stable, preferred for interactive controls
   ```typescript
   mainWindow.getByTestId("play-button")
   mainWindow.getByTestId("loop-playback-button")
   mainWindow.getByTestId("DataSourceDialog")
   ```

2. **`getByRole`** — semantic and accessible, preferred for menus, dialogs, buttons
   ```typescript
   mainWindow.getByRole("menuitem", { name: "Save changes" })
   mainWindow.getByRole("button", { name: "Close" })
   mainWindow.getByRole("listitem").filter({ hasText: "Default" })
   ```

3. **`getByText` / `getByPlaceholder`** — for labels that are not interactive elements
   ```typescript
   mainWindow.getByText("User Scripts panel")
   mainWindow.getByPlaceholder("Search Extensions...")
   ```

4. **`locator()` with CSS** — last resort, only for elements without accessible roles or test IDs
   ```typescript
   mainWindow.locator('[data-puppeteer-file-upload]')
   mainWindow.locator('input[value="some-value"]')
   ```

### Menu item selectors (mandatory convention)

**ALWAYS** use `getByRole("menuitem", { name: "..." })` for menu items. **NEVER** use `getByTestId(...)` for menu items, even though `data-testid` attributes exist on `<MenuItem>` elements in the source code.

```typescript
// CORRECT — matches codebase convention
await page.getByRole("menuitem", { name: "Delete" }).click();
await page.getByRole("menuitem", { name: "Rename" }).click();
await page.getByRole("menuitem", { name: "Revert" }).click();

// WRONG — do NOT use even though data-testid="delete-layout" exists in source
await page.getByTestId("delete-layout").click();
```

### Toggle button state assertions

```typescript
await expect(button).toHaveAttribute("aria-pressed", "true")
```

### Avoid

- MUI class names (e.g., `.MuiButton-root`) — unstable across builds
- CSS selectors with internal component structure
- XPath selectors
- `nth(0)` without context — be specific about which element you mean

### Hover-to-reveal elements (CSS `visibility: hidden`)

Some interactive elements have `visibility: hidden` and only appear on hover. You **must** hover the parent element before clicking the hidden child, or Playwright will time out.

**How to detect:** Read the component's `.style.ts` file and look for `visibility: "hidden"` rules tied to `:hover` pseudo-selectors.

**Example — layout row action buttons** (`LayoutRow.style.ts`):

The `layout-actions` button is hidden when a layout has no unsaved changes:

```css
".MuiListItemSecondaryAction-root": {
  visibility: !hasModifications && !deletedOnServer && "hidden",
},
"&:hover .MuiListItemSecondaryAction-root": {
  visibility: "visible",
},
```

**Correct pattern — hover before clicking:**

```typescript
const layoutRow = page.getByRole("listitem").filter({ hasText: name });
await layoutRow.hover();
await layoutRow.getByTestId("layout-actions").click();
await page.getByRole("menuitem", { name: "Delete" }).click();
```

**Exception:** When a layout HAS unsaved changes, the icon is always visible (it becomes the `unsaved-changes-icon`). The `revertLayout()` POM method skips hover because it only applies to modified layouts.

**General rule:** Before clicking any element that might be hidden, check the component's style file for visibility rules. If the element is conditionally hidden, add a `hover()` call on its container.

## Page Object Models (POMs)

Reusable UI abstractions live in `e2e/page-objects/`. Import from the barrel file:

```typescript
import { DataSourceDialog, Sidebar, PlayerControls, LayoutManager, ExtensionManager, AppMenu, Panels } from "../../../page-objects";
```

### Available POMs

All POMs live in `e2e/page-objects/` and are re-exported from `e2e/page-objects/index.ts`. **Before writing a test, read the barrel file and then read the specific POM file(s) you plan to use** to discover available methods and their signatures.

| POM | Purpose |
|-----|---------|
| `DataSourceDialog` | Data source dialog interactions |
| `Sidebar` | Left/right sidebar tabs |
| `PlayerControls` | Playback controls |
| `LayoutManager` | Layout CRUD (create, rename, delete, import, revert) |
| `ExtensionManager` | Extension install/uninstall workflows |
| `AppMenu` | App menu navigation |
| `Panels` | Panel add/configure operations |

### When to use POMs vs direct selectors

- **Use POMs** for common, repeated interactions (dismissing dialogs, navigating sidebar, player controls)
- **Use direct selectors** for one-off, test-specific elements that don't appear across multiple tests

## Common patterns

Recipes for dismissing the startup dialog, opening sidebar tabs, loading a file and starting playback, opening files via CLI arguments, seeking via the slider, context menus,
hover-to-reveal layout actions (prefer the `LayoutManager` POM), confirmation dialogs, multi-tab `BroadcastChannel` tests (web only) and pre-installing extensions:
[references/common-patterns.md](references/common-patterns.md).

## Source instrumentation: adding `data-testid`

When a source component lacks a stable selector for an interactive element, you **must** add
`data-testid` (and `aria-pressed` for toggle buttons) directly to the source component. Keep changes
minimal — only add attributes needed for testability.

### Rules

- Add `data-testid` only when: no existing `data-testid`, `getByRole` is ambiguous, and MUI class names are the only alternative.
- Place the attribute on the outermost interactive element (the actual `<button>`, `<input>`, etc.).
- For toggle buttons, also add `aria-pressed={booleanState}` for state assertions.
- **Do not** add `data-testid` to wrapper `<div>` elements — target the element that receives focus/click.
- Use kebab-case naming: `data-testid="loop-playback-button"`, not `data-testid="LoopPlaybackButton"`.

### Example — IconButton with toggle state

```tsx
<HoverableIconButton
    data-testid="loop-playback-button"
    aria-pressed={repeat}
    onClick={toggleRepeat}
    // ... other props
/>
```

### Example — Regular Button with on/off state

```tsx
<Button
    data-testid="sync-toggle-button"
    aria-pressed={syncInstances}
    onClick={toggleSync}
>
    Sync
</Button>
```

## Running tests

```bash
# Desktop
yarn test:e2e:desktop                             # All desktop E2E tests
yarn test:e2e:desktop:debug <filename-fragment>   # Debug a single test by filename fragment
yarn test:e2e:desktop:ci                          # Headless CI mode

# Web
yarn test:e2e:web                                 # All web E2E tests
yarn test:e2e:web:debug <filename-fragment>       # Debug mode (headed), single test by filename fragment
yarn test:e2e:web:ci                              # CI mode
```

Always confirm that all tests pass in CI before pushing: run the CI scripts above
(`test:e2e:desktop:ci`, `test:e2e:web:ci`; there is no combined `test:e2e:ci` script).

## Related skills

- `lichtblick-test-conventions` — load first: GWT pattern, core quality rules, test-writing workflow, naming, cleanup and error testing.
- `lichtblick-unit-testing` — Jest unit tests and the mock builders (ADR-0002) shared by unit, integration and E2E tests.
- `lichtblick-conventions` — coding conventions and the license header when instrumenting source components.
- `lichtblick-electron-internals` — desktop (Electron) app internals behind `packages/suite-desktop`.
- `lichtblick-web-platform` — web app internals behind `packages/suite-web`.
