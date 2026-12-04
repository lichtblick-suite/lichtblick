---
name: lichtblick-test-conventions
description: "Use when writing, fixing or reviewing any test in the Lichtblick monorepo: Jest unit tests (`*.test.ts`, `*.test.tsx`) or Playwright E2E specs in `e2e/tests/desktop` and `e2e/tests/web`. Shared base for both: Given-When-Then (GWT) section comments, core quality rules (one behavior per test, mock only external dependencies, builders and fixtures instead of inline data, no `any`), the read-first test-writing workflow, test naming, cleanup and error testing."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Test conventions

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Shared base for **all** Lichtblick tests: Jest unit tests and Playwright E2E tests (desktop and web).
Framework specifics live in `lichtblick-unit-testing` (Jest, mocking patterns, mock builders) and
`lichtblick-e2e-playwright-mcp` (Playwright fixtures, selectors, tagging, Playwright MCP).

## Given-When-Then (GWT)

Every test body **must** include GWT section comments.

### Block-comment style (Desktop / E2E)

```typescript
/**
 * GIVEN a .mcap file is loaded
 * WHEN play button is clicked
 * THEN playback time should advance
 */
test("should start playing when clicking on Play button", { tag: "@smoke" }, async ({ mainWindow }) => {
    // Given
    await loadFiles({ mainWindow, filenames: "example.mcap" });
    const button = mainWindow.getByTestId("play-button");

    // When
    await button.click();

    // Then
    await expect(button).toHaveAttribute("title", "Pause");
});
```

E2E tests also need a mandatory `@smoke` or `@regression` tag as the second argument of `test()`
(see `lichtblick-e2e-playwright-mcp`).

### Inline comment style (Unit tests)

```typescript
it("should return the layout when ID is valid", async () => {
    // Given
    const layout = LayoutBuilder.layout();
    // When
    const result = await service.findOne(layout.id);
    // Then
    expect(result).toEqual(layout);
});
```

Some unit tests annotate each section with its purpose:

```typescript
it("should emit state when playback reaches end", () => {
  // GIVEN - setup preconditions
  const player = createTestPlayer({ state: "playing" });
  const listener = jest.fn();
  player.on("state", listener);

  // WHEN - perform the action
  player.tick(Number.MAX_SAFE_INTEGER);

  // THEN - assert outcomes
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({
    playbackState: "idle",
  }));
});
```

`// Given` / `// When` / `// Then` is the most common form in existing unit tests. When the sibling
tests in the same directory use the `// GIVEN - ...` form, match them (quality rule 4).

## Core quality rules

1. **One logical assertion per test** — each test verifies ONE behavior; split complex scenarios into separate `test()` / `it()` blocks.
2. **Mock external dependencies, never business logic** — mock file I/O, IPC, HTTP clients; test the real code under test.
3. **Use existing builders and fixtures** — never create raw test data inline when a builder or fixture exists. Unit tests use mock builders (see `lichtblick-unit-testing`); E2E tests use fixtures and page objects (see `lichtblick-e2e-playwright-mcp`).
4. **Match sibling test structure exactly** — same import style, same fixture usage, same GWT comment format as existing tests in the same directory.
5. **Run tests after writing** — execute to verify they pass before presenting results.
6. **No `any`** — use proper TypeScript types in all test code.
7. **Always read before writing** — read the source file AND at least one existing sibling test file before generating new tests.

## Test-writing workflow

1. **Read the source file** — understand the component or feature under test.
2. **Read an existing sibling test** — match the exact import style, fixture setup, and GWT comment format.
3. **Identify available builders / fixtures** — check `testing/builders/` (unit), `e2e/fixtures/` (E2E), and `e2e/page-objects/` (E2E).
4. **Write tests** covering:
   - Happy path (valid input → expected outcome)
   - Edge cases (boundary values, empty state)
   - Error paths (invalid state → expected failure behavior)
5. **Run the tests** to confirm they pass.
6. **Report** which scenarios are covered and flag any missing edge cases.

## Test naming

### TypeScript (Unit tests — Jest)

- Describe blocks: the component/class/function name, then the method or behavior: `describe('ComponentName')` → `describe('methodOrBehavior')`
- Test titles: `it('should <expected outcome> when <condition>')`
- Be specific — test names should read as documentation.

### TypeScript (E2E tests — Playwright)

- Top-level `test()` with a descriptive title: `"should <expected outcome> when <condition>"`
- Use a block-comment JSDoc above the test for the full GWT scenario description

## Cleanup

### Jest (unit tests)

Clean up side effects (timers, subscriptions, DOM nodes) in `afterEach`:

```typescript
afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});
```

### Playwright (E2E)

- Each test gets an isolated app/page via fixtures — no manual cleanup needed between tests
- If a test opens a dialog or modifies shared state, restore it at the end of that test

## Error testing

### Jest

```typescript
await expect(service.create(dto)).rejects.toThrow(SomeException);
```

### Playwright

```typescript
await expect(page.getByRole("alert")).toBeVisible();
await expect(page.getByText("Error message")).toBeVisible();
```

## Related skills

- `lichtblick-unit-testing` — Jest specifics: mocking patterns (modules, workers, timers), mock builders (ADR-0002), unit test commands and reference tests.
- `lichtblick-e2e-playwright-mcp` — Playwright E2E specifics: Electron fixture, page objects, selector strategy, mandatory `@smoke` / `@regression` tags, Playwright MCP exploration of the web app.
- `lichtblick-conventions` — coding conventions and the MPL-2.0 SPDX license header required on new files.
