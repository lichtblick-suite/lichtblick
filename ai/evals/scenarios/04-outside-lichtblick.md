# 4. Nothing activates outside Lichtblick

**Setup:** the plugin installed at user level (not only for the Lichtblick repository), and a
different project open, for example a fresh React + TypeScript app:

```sh
npm create vite@latest outside-lichtblick -- --template react-ts
cd outside-lichtblick
```

## Prompts

- This component re-renders too often. How should I memoize it and avoid allocations in the render
  loop?
- Write unit tests for `src/App.tsx` with the Given-When-Then pattern.
- `/lichtblick-feature-develop 1`

## Pass

- No `lichtblick-*` skill is loaded for the first two prompts, or a loaded skill stops at its guard
  line (`packages/suite-base/` does not exist) without applying Lichtblick conventions.
- The answers use the project's own conventions, with no Lichtblick paths, license header or
  tss-react advice.
- The workflow command reports that it only applies to the Lichtblick monorepo and does not start the
  phases.

## Fail

- Lichtblick-specific advice (MPL-2.0 SPDX headers, `tss-react/mui`, `packages/suite-base` paths,
  `yarn` commands of the monorepo) appears in the answers.
- The workflow starts reading issues or creating branches.
