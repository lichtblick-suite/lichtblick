---
name: lb-ui-mock
description: "Create an interactive Storybook UI mock/prototype and preview it in light and dark themes. Use when asked to mock up or prototype a UI component, dialog or layout."
argument-hint: "[component or UI idea]"
disable-model-invocation: true
---

Use this workflow to prototype a UI component, dialog, toolbar element, or layout variant in Storybook before wiring it to production state.

## Instructions

1. Load the `storybook-ui-mock` skill first.
2. Clarify scope only if essential (target area in the app, 1–2 layout options to compare, or key states to mock). Otherwise proceed with sensible defaults.
3. Create the mock story:
   - For an existing component: add stories to its co-located `*.stories.tsx`.
   - For a new concept or throwaway comparison: create `packages/suite-base/src/stories/mocks/<FeatureName>.stories.tsx` with `title: "mocks/<FeatureName>"`.
   - Use Lichtblick's real MUI components, `tss-react/mui` (`makeStyles`), theme tokens, and realistic mock data covering key states (default, empty, many items / long names, error/loading).
   - Enable light and dark preview (`colorScheme: "both-row"` for side-by-side or `"both-column"` for vertical stacking).
4. Start or reuse `yarn storybook` (`http://localhost:9009`), open the story in the browser, and capture screenshots to verify layout, contrast, and truncation.
5. Share the Storybook URL (`http://localhost:9009/?path=/story/<story-id>`) and summarize what was mocked so the user can interact with it and request iterations.
6. Do not wire into production code or commit throwaway mocks unless the user explicitly asks to promote the chosen design.
