---
name: lichtblick-conventions
description: "Use when writing, editing or reviewing TypeScript/React code in the Lichtblick monorepo (packages/suite-base, desktop, web, packages/*). Covers the component folder structure, strict TypeScript rules (undefined over null, ReactNull, no getters/setters, `race` from @lichtblick/den/async), tss-react/mui styling instead of styled/sx/Box, i18n with useTranslation, the MPL-2.0 SPDX license header, branch naming and the yarn commands for lint, type-check and tests."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Lichtblick coding conventions

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

These rules apply to all TypeScript and TSX files in the monorepo. They are derived from
[CONTRIBUTING.md](https://github.com/lichtblick-suite/lichtblick/blob/develop/CONTRIBUTING.md)
(`CONTRIBUTING.md` at the repository root), which remains the complete reference.

## Tech stack

- **React 18** with functional components and hooks
- **TypeScript** strict mode — avoid `any` unless absolutely necessary
- **MUI (Material-UI)** for UI components
- **tss-react/mui** for styling
- **Zustand** for non-React state stores
- **lodash-es** for utilities (tree-shakeable)
- **react-i18next** for translations (`useTranslation` hook)
- **Yarn 4** via Corepack — never npm or pnpm

## Branch naming

Branch names must use a prefix that matches the target branch. This is enforced in CI by
[enforce-branch-naming.yml](https://github.com/lichtblick-suite/lichtblick/blob/develop/.github/workflows/enforce-branch-naming.yml)
(`.github/workflows/enforce-branch-naming.yml`):

| Target branch | Allowed source prefixes |
|---------------|-------------------------|
| `main` | `release/`, `hotfix/` |
| `develop` | `feature/`, `bugfix/`, `dependabot/`, `sync/` |

Use a short, descriptive, kebab-case name after the prefix (e.g. `feature/improve-ai-experience`).

## Component structure

Every React component follows this file organization:

| File | Purpose |
|------|---------|
| `index.tsx` | Entry point — manages exports only, no logic |
| `ComponentName.tsx` | Primary logic and rendering |
| `ComponentName.test.tsx` | Unit tests (Given-When-Then pattern) |
| `ComponentName.style.ts` | Styles using tss-react/mui |
| `types.ts` | Type definitions, interfaces, enums |
| `constants.ts` | Component-specific constants |
| `hooks/` | Custom hooks (e.g. `useComponentData.ts`) |
| `builders/` | Builder pattern classes for mock data and test props |
| `utils/` | Utility functions specific to this component |
| `shared/` | Shared logic reusable across sibling components |

## TypeScript

- **Strict mode** — avoid `any` types
- Prefer `undefined` over `null`; use the `ReactNull` alias where React APIs require `null`
- Do **not** use property getters or setters — use function syntax
- Unused variables must have a `_` prefix (e.g. `_unusedParam`)
- Use `race` from `@lichtblick/den/async` instead of `Promise.race` (V8 bug workaround)
- Use `useCallback` and `useMemo` for referential stability of props
- Prefer named exports; default exports only for lazy-loaded routes
- Use `React.JSX.Element` as the return type (not `JSX.Element` or `ReactElement`)
- Allowed console methods: `console.warn`, `console.error`, `console.debug`, `console.assert`
  (no `console.log`)

## Styling

- Use **tss-react/mui** (`makeStyles`) for all styles, in `ComponentName.style.ts`
- Do **not** use `@emotion/styled`, MUI's `styled()`, the `sx` prop, or the `Box` component for
  styling

```typescript
import { makeStyles } from "tss-react/mui";

const useStyles = makeStyles()((theme) => ({
  root: {
    display: "flex",
    gap: theme.spacing(1),
  },
}));
```

## Localization

- Use `useTranslation(namespace)` → `t("key")` for all user-facing strings
- Keys must be `camelCase`
- English translations are mandatory; other languages are optional
- Translation files: `packages/suite-base/src/i18n/{lang}/{namespace}.ts`

## Testing

- All tests follow the **Given-When-Then (GWT)** structure
- Use the **Builder pattern** for mock data (`builders/` directories)
- Tests are colocated with source files: `*.test.ts` / `*.test.tsx`
- Run tests with `yarn test`, `yarn test:watch` or `yarn test:coverage`

## License header

All new source files must start with:

```typescript
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
```

## Commands

- Lint: `yarn lint`
- Type check: `yarn run tsc --noEmit`
- Build packages: `yarn build:packages`
- Desktop dev: `yarn desktop:serve` + `yarn desktop:start`
- Web dev: `yarn web:serve`

## Performance awareness

The hot-path rules in the `lichtblick-performance` skill apply to all `.ts`/`.tsx` files. Key
points:

- No allocations in render loops
- Memoize expensive computations
- Offload heavy work (>16ms) to Workers
- Use structural sharing for state updates

## React guidance

Prefer deriving state and using simpler data flow before reaching for effects:

- [Escape Hatches](https://react.dev/learn/escape-hatches)
- [You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)

## Related skills

- `lichtblick-performance` — profiling, render optimization and hot-path coding rules
- `lichtblick-test-conventions` — GWT rules shared by unit and E2E tests
- `lichtblick-unit-testing` — writing or fixing unit tests and mock builders
- `lichtblick-theme` — palette, typography and theme tokens used in styles
- `lichtblick-router` — which agent or skill owns the files you are about to change
