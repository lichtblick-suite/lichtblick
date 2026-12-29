---
name: "unit-testing"
description: "Jest unit-testing knowledge for the Lichtblick monorepo: test setup and its failure traps (console.error/warn, sendNotification), commands, mocking patterns (modules, Comlink workers, timers), React/hook testing with @testing-library/react, and ADR-0002 mock builders (BasicBuilder, defaults, domain and component builders). Use when writing, fixing or reviewing unit tests, adding builders, or improving coverage, or when editing **/*.test.ts(x), packages/*/src/testing/** or packages/suite-base/src/test/**."
---

# Unit Testing Skill

Jest patterns, mocking and test-data builders for the Lichtblick monorepo. The shared GWT
structure, naming, quality rules and test-writing workflow live in
[test-conventions](../test-conventions/SKILL.md) — follow them; this skill does not repeat them.

## Framework & Setup

- **Jest** (root `jest.config.json` lists per-package projects: `packages/*/jest.config.json`,
  `benchmark/`, `ci/`, `desktop/`)
- **@testing-library/react** for components and hooks (`render`, `renderHook`, `act`)
- Tests are **colocated** with source: `ComponentName.test.tsx`, `utils.test.ts`
  (`suite-base` matches `src/**/*.test.ts(x)`)
- New test files need the MPL-2.0 license header — see
  [CONTRIBUTING.md › License Headers](../../../CONTRIBUTING.md#license-headers)

`packages/suite-base` test setup (`jest.config.json`):
- `setupFiles`: `src/test/setup.ts`, `jest-canvas-mock`, `fake-indexeddb/auto`
- `setupFilesAfterEnv`: `src/test/setupTestFramework.ts`; `restoreMocks: true`
- `moduleNameMapper` stubs `.svg`, `.css`, `.png/.md/.glb` and `react-monaco-editor`
- Globals: `ReactNull`, `LICHTBLICK_SUITE_VERSION`, …

### Setup traps (`src/test/setupTestFramework.ts`)
- **Any `console.error` or `console.warn` call fails the test.** If expected, assert on
  `(console.error as jest.Mock).mock.calls` and call `.mockClear()` before the test ends.
- **`sendNotification` calls fail the test** unless you call
  `sendNotification.expectCalledDuringTest()` at the end of the test.
- i18n is initialized once (`initI18n`) before all tests.

## Key Commands

- All tests: `yarn test`
- Specific file(s): `yarn test <path>` (or `yarn jest <path>`)
- Watch: `yarn test:watch` / `yarn jest --watch <path>`
- Coverage: `yarn test:coverage`
- Debug: `yarn test:debug`

## Mocking Patterns

### Module mocks
```typescript
jest.mock("@lichtblick/log", () => ({
  getLogger: () => ({ debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() }),
}));
```

### Worker mocks (Comlink)
```typescript
import { makeComlinkWorkerMock } from "@lichtblick/den/testing";

Object.defineProperty(global, "Worker", {
  writable: true,
  value: makeComlinkWorkerMock(() => new MyWorkerImpl()),
});
```
(see `packages/suite-base/src/panels/Plot/builders/CustomDatasetsBuilder.test.ts`)

### Timer mocks
```typescript
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });
```

### Private methods
`callPrivateMethod(instance, "methodName", ...args)` from `@lichtblick/test-builders` — prefer
testing through the public API.

## Test Quality Rules (in addition to test-conventions)

1. Tests must be deterministic — no reliance on wall-clock timing, network, or unseeded random
   values you then assert on
2. Test behavior and outputs, not implementation details
3. Clean up side effects (timers, subscriptions, DOM nodes) in `afterEach`
4. Prefer `toEqual` for value comparison, `toBe` for reference/primitive comparison
5. Use `it.each()` for parameterized edge cases

## Reference Tests

| Category | Example file | Why it's a good reference |
|----------|--------------|---------------------------|
| React component | `packages/suite-base/src/panels/Publish/index.test.tsx` | Builder pattern (`PublishBuilder`), `jest.mock` of modules, behavior-focused assertions |
| Custom hook | `packages/suite-base/src/PanelAPI/useMessageReducer.test.tsx` | `renderHook` + `act()`, provider wrappers, hook state transitions |
| Pure logic / utility | `packages/den/format/formatByteSize.test.ts` | `it.each()` parameterized cases, no React |

## Mock Builders (ADR-0002)

The project follows [ADR-0002: Reusable Mock Builders for Testing](https://github.com/lichtblick-suite/architectural-decision/blob/main/doc/adr/0002-mock-builders-for-testing.md) — a Builder pattern that centralizes test data creation across unit, integration, and E2E tests.
Never inline complex mock objects when a builder exists.

### Why Builders?

- **Reusability**: Same builders used in unit, integration, and E2E tests
- **Consistency**: All tests get valid, well-formed test data by default
- **Flexibility**: Override only the fields relevant to the test, rest auto-populated
- **Readability**: Tests focus on behavior, not data setup boilerplate

### Architecture

```
@lichtblick/test-builders          (external published npm dependency, not a workspace package)
├── BasicBuilder                    (primitives: string, number, boolean, date, lists, etc.)
├── defaults<T>(overrides, defaults) (merge partial overrides with defaults)
└── callPrivateMethod(...)          (invoke private methods in tests)

@lichtblick/suite-base/testing/builders/  (domain builders)
├── PlayerBuilder.ts                (PlayerState, ActiveData, Topic, TopicStats, blocks, ranges)
├── MessageEventBuilder.ts          (MessageEvent with topic + data)
├── RosTimeBuilder.ts               (Time { sec, nsec })
├── RosDatatypesBuilder.ts          (MessageDefinition, datatypes maps)
├── LayoutBuilder.ts                (Layout configs, global variables)
├── RenderStateBuilder.ts           (Panel renderState)
├── ExtensionBuilder.ts             (Extension metadata)
├── PlotBuilder.ts                  (Plot panel data)
├── DiagnosticsBuilder.ts           (DiagnosticStatusArray)
├── SettingsTreeNodeBuilder.ts      (Settings tree nodes)
├── InitializationSourceBuilder.ts  (Data source initialization)
└── ... (more domain-specific builders)

@lichtblick/den/testing             (makeComlinkWorkerMock; packages/den/testing/builders/)
```

### Usage Pattern

```typescript
import { BasicBuilder } from "@lichtblick/test-builders";
import PlayerBuilder from "@lichtblick/suite-base/testing/builders/PlayerBuilder";

// Create with all defaults — valid data without specifying anything
const topic = PlayerBuilder.topic();

// Override only what matters for this test
const customTopic = PlayerBuilder.topic({ name: "/camera/image" });

// Generate multiple instances
const topics = PlayerBuilder.topics(5);

// Compose builders for complex objects
const state = PlayerBuilder.playerState({
  activeData: PlayerBuilder.activeData({
    topics: [PlayerBuilder.topic({ name: "/lidar" })],
    currentTime: RosTimeBuilder.time({ sec: 100, nsec: 0 }),
  }),
});
```

### Creating a New Builder

Follow the existing pattern when adding builders for new domain types:

```typescript
import { BasicBuilder, defaults } from "@lichtblick/test-builders";

class MyEntityBuilder {
  // Static factory method with partial overrides
  public static myEntity(props: Partial<MyEntity> = {}): MyEntity {
    return defaults<MyEntity>(props, {
      id: BasicBuilder.string(),
      name: BasicBuilder.string(),
      count: BasicBuilder.number(),
      enabled: BasicBuilder.boolean(),
      createdAt: BasicBuilder.date(),
    });
  }

  // Plural helper for generating lists
  public static myEntities(count = 3): MyEntity[] {
    return BasicBuilder.multiple(MyEntityBuilder.myEntity, count);
  }
}

export default MyEntityBuilder;
```

### Key Principles

1. **Default values must produce valid objects** — a builder with no overrides should return a structurally correct instance
2. **Use `defaults<T>()` helper** — merges partial overrides with generated defaults
3. **Static methods only** — builders are stateless utility classes, no instances needed
4. **Compose builders** — entity builders call other builders for nested types (e.g., `PlayerBuilder` calls `RosTimeBuilder`)
5. **Place builders in correct scope**:
   - Shared primitives → `@lichtblick/test-builders` (`BasicBuilder`)
   - Domain entities → `@lichtblick/suite-base/testing/builders/`
   - Component-specific test data → colocated `builders/` directory within the component folder

### BasicBuilder API

The `BasicBuilder` class (from `@lichtblick/test-builders`) provides:

| Method | Returns |
|--------|---------|
| `BasicBuilder.string({ length?, charset?, capitalization? })` | Random string |
| `BasicBuilder.number({ min?, max? })` | Random number |
| `BasicBuilder.float(min?, max?)` / `bigInt(min?, max?)` | Random float / bigint |
| `BasicBuilder.boolean()` | Random boolean |
| `BasicBuilder.date()` / `datetime()` | Random `Date` / date-time string |
| `BasicBuilder.strings({ count?, ... })` | Array of strings |
| `BasicBuilder.numbers(count?)` | Array of numbers |
| `BasicBuilder.sample(input, count?)` | Random element(s) from an array or record |
| `BasicBuilder.multiple(factory, count?)` | Array of N items from a factory function |
| `BasicBuilder.stringMap({ count?, ... })` | `Map<string, string>` |
| `BasicBuilder.genericMap(valueFn, { count?, ... })` | `Map<string, T>` with generated keys |
| `BasicBuilder.genericDictionary(valueFn, { count?, ... })` | `Record<string, T>` with generated entries |

### Anti-patterns

- **Don't inline test data** when a builder exists — use `PlayerBuilder.topic()` instead of `{ name: "/foo", schemaName: "bar" }`
- **Don't copy-paste** builder data between tests — extract to a builder method
- **Don't assert on random builder values** — override the specific field you're testing, then assert on that known value
- **Don't use builders to test the builder output** — test actual behavior

## Skills Reference
- GWT structure, naming, quality rules, workflow: [test-conventions](../test-conventions/SKILL.md)
- Worker/Comlink patterns under test: [web-workers](../web-workers/SKILL.md)
