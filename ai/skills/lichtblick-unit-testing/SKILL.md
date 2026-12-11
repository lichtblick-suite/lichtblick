---
name: lichtblick-unit-testing
description: "Use when writing, fixing or reviewing Jest unit tests (`*.test.ts`, `*.test.tsx`) in the Lichtblick monorepo, or building test data with mock builders (ADR-0002): `BasicBuilder` and `defaults` from `@lichtblick/test-builders`, `PlayerBuilder`, `MessageEventBuilder`, `RosTimeBuilder` and the other builders in `packages/suite-base/src/testing/builders/`. Covers Jest and @testing-library/react setup, module, worker (`makeComlinkWorkerMock`) and timer mocks, creating new builders, unit test commands and reference tests."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Unit testing

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

Jest unit tests, mocking patterns and mock builders for the Lichtblick monorepo. The shared rules —
Given-When-Then (GWT) comments, core quality rules, test-writing workflow, naming, cleanup and error
testing — live in `lichtblick-test-conventions`; load it before writing or fixing a unit test.

## Testing framework

- **Jest** as test runner
- **@testing-library/react** for React component tests
- **jest.mock()** for module mocking
- Tests are **colocated** with source files: `ComponentName.test.tsx` or `utils.test.ts`
- License header requirements for new files: see `lichtblick-conventions`.

## Unit test quality rules

In addition to the core quality rules of `lichtblick-test-conventions`:

1. Tests must be deterministic — no reliance on timing, network, or random values
2. Avoid testing implementation details — test behavior and outputs
3. Prefer `toEqual` for value comparison, `toBe` for reference/primitive comparison

## Mocking patterns

### Module mocks

```typescript
jest.mock("@lichtblick/log", () => ({
  getLogger: () => ({ debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() }),
}));
```

### Worker mocks (using project utility)

```typescript
import { makeComlinkWorkerMock } from "@lichtblick/den/testing";

Object.defineProperty(global, "Worker", {
  writable: true,
  value: makeComlinkWorkerMock(() => new MyWorkerImpl()),
});
```

### Timer mocks

```typescript
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });
```

## Mock builders (ADR-0002)

The project follows [ADR-0002: Reusable Mock Builders for Testing](https://github.com/lichtblick-suite/architectural-decision/blob/main/doc/adr/0002-mock-builders-for-testing.md) — a Builder pattern that centralizes test data creation across unit, integration, and E2E tests. Use builders for test data — never inline complex mock objects manually.

### Why builders?

- **Reusability**: Same builders used in unit, integration, and E2E tests
- **Consistency**: All tests get valid, well-formed test data by default
- **Flexibility**: Override only the fields relevant to the test, rest auto-populated
- **Readability**: Tests focus on behavior, not data setup boilerplate

### Architecture

```text
@lichtblick/test-builders          (external published npm dependency, not a workspace package)
├── BasicBuilder                    (primitives: string, number, boolean, date, lists, etc.)
└── defaults<T>(overrides, defaults) (utility to merge partial overrides with defaults)

@lichtblick/suite-base/testing/builders/  (domain builders)
├── PlayerBuilder.ts                (PlayerState, Topic, TopicStats, ActiveData)
├── MessageEventBuilder.ts          (MessageEvent with topic + data)
├── RosTimeBuilder.ts               (Time { sec, nsec })
├── RosDatatypesBuilder.ts          (MessageDefinition, datatypes maps)
├── LayoutBuilder.ts                (Layout configs, global variables)
├── RenderStateBuilder.ts           (Panel renderState)
├── ExtensionBuilder.ts             (Extension metadata)
├── PlotBuilder.ts                  (Plot panel data)
├── DiagnosticsBuilder.ts           (DiagnosticStatusArray)
├── SettingsTreeNodeBuilder.ts      (Settings tree nodes)
├── InitializationSourceBuilder.ts   (Data source initialization)
└── ... (more domain-specific builders)
```

The `@lichtblick/suite-base/testing/builders/` import path maps to `packages/suite-base/src/testing/builders/`.

### Usage pattern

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

### Creating a new builder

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

### Key principles

1. **Default values must produce valid objects** — a builder with no overrides should return a structurally correct instance
2. **Use `defaults<T>()` helper** — merges partial overrides with generated defaults
3. **Static methods only** — builders are stateless utility classes, no instances needed
4. **Compose builders** — entity builders call other builders for nested types (e.g., `PlayerBuilder` calls `RosTimeBuilder`)
5. **Place builders in correct scope**:
   - Shared primitives → `@lichtblick/test-builders` (`BasicBuilder`)
   - Domain entities (shared builders such as PlayerBuilder, MessageEventBuilder, RosTimeBuilder) → `@lichtblick/suite-base/testing/builders/`
   - Component-specific test data → colocated `builders/` directory within the component folder

### BasicBuilder API

The `BasicBuilder` class (from `@lichtblick/test-builders`) provides:

| Method | Returns |
|--------|---------|
| `BasicBuilder.string()` | Random string |
| `BasicBuilder.number()` | Random number |
| `BasicBuilder.boolean()` | Random boolean |
| `BasicBuilder.date()` | Random Date |
| `BasicBuilder.strings(count?)` | Array of strings |
| `BasicBuilder.sample(array, count?)` | Random sample from array |
| `BasicBuilder.multiple(factory, count?)` | Array of N items from factory function |
| `BasicBuilder.genericMap(valueFn)` | Map with generated keys/values |
| `BasicBuilder.genericDictionary(valueFn)` | Record<string, T> with generated entries |

### Anti-patterns

- **Don't inline test data** when a builder exists — use `PlayerBuilder.topic()` instead of `{ name: "/foo", schemaName: "bar" }`
- **Don't copy-paste** builder data between tests — extract to a builder method
- **Don't assert on random builder values** — override the specific field you're testing, then assert on that known value
- **Don't use builders to test the builder output** — test actual behavior

```typescript
// Good: builder with only test-relevant overrides
const topic = PlayerBuilder.topic({ name: "/camera/image" });

// Bad: manually constructing the full object
const topic = { name: "/camera/image", schemaName: "sensor_msgs/Image", aliasedFromName: "foo" };
```

## Key commands

- Run all tests: `yarn test`
- Run specific file: `yarn jest <path>`
- Run with coverage: `yarn test:coverage`
- Watch mode: `yarn jest --watch <path>`

## Test examples

Refer to these files for good practices by test category — they demonstrate GWT structure, builder usage, and correct assertion style.

| Category | Example file | Why it's a good reference |
|----------|-------------|---------------------------|
| React component | `packages/suite-base/src/panels/Publish/index.test.tsx` | Builder pattern (`PublishBuilder`), jest module mocking, behavior-focused assertions |
| Custom hook | `packages/suite-base/src/PanelAPI/useMessageReducer.test.tsx` | `renderHook` + `act()`, provider wrappers, hook state transition testing |
| Pure logic / utility | `packages/den/format/formatByteSize.test.ts` | `it.each()` for parameterized edge cases, pure function testing without React |

## Related skills

- `lichtblick-test-conventions` — load first: GWT comments, core quality rules, test-writing workflow, naming, cleanup and error testing shared by all tests.
- `lichtblick-web-workers` — Comlink worker internals behind `makeComlinkWorkerMock`.
- `lichtblick-e2e-playwright-mcp` — Playwright E2E tests (desktop Electron and web).
- `lichtblick-conventions` — coding conventions and license header requirements.
