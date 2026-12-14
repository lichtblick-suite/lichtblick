---
name: "storybook-ui-mock"
description: "Create interactive Storybook UI mocks and prototypes in Lichtblick using MUI, tss-react/mui, MockMessagePipelineProvider, and live browser screenshots via yarn storybook (port 9009). Use when asked to mock up, prototype, or visually preview a UI component, dialog, panel, or layout variant."
---

# Storybook UI Mock Skill

Workflow and conventions for creating real, interactive UI mocks in Lichtblick's Storybook (`@storybook/react-webpack5`).

## Storybook Setup in This Repo

| Item | Value |
|------|-------|
| Dev server | `yarn storybook` (`http://localhost:9009`) |
| Config | `.storybook/main.ts`, `.storybook/preview.tsx` |
| Story glob | `packages/**/!(node_modules)**/*.stories.tsx` |
| Direct story iframe URL | `http://localhost:9009/iframe.html?id=<story-id>&viewMode=story` |

### Automatic Global Providers (`.storybook/preview.tsx`)

Stories under `packages/suite-base/` or `packages/theme/` are **automatically wrapped** with:
- `ThemeProvider` (light/dark via `parameters.colorScheme`, default `"both-row"`)
- `CssBaseline` and `GlobalCss`
- `AppConfigurationContext.Provider` (`makeMockAppConfiguration()`)
- `ReadySignalContext.Provider`
- `StudioToastProvider`
- `TimelineInteractionStateProvider`
- i18n (`initI18n()`) and web fonts (`waitForFonts()`)

Do **not** re-wrap those providers unless a story needs custom values.

### Extra Providers (Add Only When Needed)

| Provider | When to add |
|----------|-------------|
| `MockMessagePipelineProvider` | Component reads `useMessagePipeline(...)` (player name, `fileCount`, presence, alerts, topics, messages) |
| `WorkspaceContextProvider` | Component uses `useWorkspaceStore` / `useWorkspaceActions` |
| `MockCurrentLayoutProvider` + `LayoutManagerContext.Provider` | Component interacts with layouts (see `AppBar/StorybookDecorator.stories.tsx`) |

## Where to Place Mock Stories

- **Extending an existing component** (e.g. `AppBar`, `DataSourceSidebar`): add or update `<Component>.stories.tsx` next to the component.
- **Exploring a new UI concept / throwaway mock**: place under `packages/suite-base/src/stories/mocks/<FeatureName>.stories.tsx` with `title: "mocks/<FeatureName>"`. This directory is listed in `.gitignore`, so mock files are picked up locally by Storybook but never committed or pushed by accident.

## Story Authoring Rules

1. **License header**: Include the MPL-2.0 SPDX header on every new `.tsx` file.
2. **Styling**: Use `tss-react/mui` (`makeStyles`) and theme tokens (`theme.palette.*`, `theme.spacing(...)`, `theme.typography.*`). Never use `@emotion/styled`, MUI `styled()`, `Box`, or `sx`.
3. **Color scheme**:
   - Use `parameters: { colorScheme: "both-column" }` for wide/horizontal UI (bars, toolbars, dialogs).
   - Use default `"both-row"` for vertical/sidebar/card UI.
   - Use `"dark"` or `"light"` only when inspecting a single full-screen modal where dual view is cramped.
4. **Cover meaningful states**: Include stories for key variants (e.g. `Default`, `ManyItems` / overflow, `LongText` / truncation, `Empty`, `Error` / `Loading`, and interactive state via `useState` when helpful).
5. **Typed Meta & StoryObj**:
   ```tsx
   import { Meta, StoryObj } from "@storybook/react-webpack5";

   export default {
     title: "mocks/ExampleMock",
     component: ExampleMock,
     parameters: { colorScheme: "both-column" },
   } satisfies Meta<typeof ExampleMock>;

   type Story = StoryObj<typeof ExampleMock>;
   ```

## Live Visual Verification Loop

1. Check if Storybook is already running on port `9009` (`curl -sf http://localhost:9009 >/dev/null`).
2. If not running, start `yarn storybook` in the background (`mode: "async"`, `detach: true`) and wait until `http://localhost:9009` responds (cold webpack boot takes ~30–60s; subsequent HMR updates take a few seconds).
3. Open the story directly via its iframe URL (`http://localhost:9009/iframe.html?id=<slugified-title>--<slugified-export>&viewMode=story`) or browse `http://localhost:9009` using the configured browser / Playwright MCP tools (`browser_navigate`, `browser_take_screenshot`, `browser_click`, or VS Code integrated browser tools).
4. Inspect screenshots for:
   - Light and dark mode contrast
   - Truncation/overflow on long file names, URLs, and many items
   - Spacing, alignment, and interactive states (hover, open menus, dialogs)
5. Iterate on the story/mock until the user approves the design.
6. Before committing unrelated feature work, remind the user whether to keep, promote, or remove any throwaway files in `packages/suite-base/src/stories/mocks/`.
