---
name: "theme"
description: "Theme system knowledge: @lichtblick/theme createMuiTheme factory, dark/light palette tokens and MUI type augmentations, typography (Inter, IBM Plex Mono), per-component MUI overrides, colorScheme setting (dark/light/system) flowing through ColorSchemeThemeProvider/ThemeProvider and panel renderState, and tss-react/mui styling conventions. Use when changing colors, fonts, MUI component overrides, dark/light behavior or component styling, or when editing packages/theme/** or packages/suite-base/src/theme/**."
---

# Theme Skill

How colors, typography, and the overall visual design are managed via Material-UI (MUI) theming.
The theme lives in the private workspace package `@lichtblick/theme` (`packages/theme`).

## Layout

```
packages/theme/src/
    ├── index.ts            (exports createMuiTheme, `palette` namespace, typography exports)
    ├── createMuiTheme.ts   (MUI theme factory + Theme.name augmentation)
    ├── palette.ts          (`dark` & `light` PaletteOptions + Palette augmentations)
    ├── typography.ts       (font families, feature settings, variant scale)
    ├── types.ts            (OverrideComponentReturn<T>, data-grid theme augmentation)
    ├── components/         (one Mui<Name>.ts(x) override per component, re-exported by index.ts)
    └── *.stories.tsx       (palette, typography and component stories)
```

## Core Files

| File | Role |
|------|------|
| `packages/theme/src/createMuiTheme.ts` | Factory that builds the full MUI theme |
| `packages/theme/src/palette.ts` | `dark` and `light` palette definitions |
| `packages/theme/src/typography.ts` | Font families (Inter, IBM Plex Mono), `customTypography`, variant scale |
| `packages/theme/src/components/index.ts` | Barrel of all MUI component overrides |
| `packages/theme/src/index.ts` | Package entry, re-exports |
| `packages/suite-base/src/theme/ThemeProvider.tsx` | Wraps children in MUI `ThemeProvider` for `isDark` |
| `packages/suite-base/src/components/ColorSchemeThemeProvider.tsx` | Resolves the app `colorScheme` setting to `isDark` |

> Treat `palette.ts` / `typography.ts` as the source of truth for exact token values (hex codes,
> font sizes). Read them directly rather than hardcoding specific values elsewhere; style code
> should read tokens from `theme.palette` / `theme.typography`.

## createMuiTheme()

```typescript
export const createMuiTheme = (themePreference: "dark" | "light"): Theme =>
  createTheme({
    name: themePreference,
    palette: palette[themePreference],
    shape: { borderRadius: 2 },
    typography,
    components,   // import * as components from "./components"
  });
```

## Palette (`palette.ts`)

- Exports `dark` and `light` `PaletteOptions` (`name`, `mode`, `tonalOffset`, `primary`,
  `secondary`, `error`, `warning`, `success`, `info`, `text`, `divider`, `background`, `grey`, …)
- Module augmentations add `palette.name`, `palette.appBar` (`main`, `primary`, `text`) and
  `palette.background.menu`; `createMuiTheme` adds `theme.name`
- Exposed as a namespace: `import { palette } from "@lichtblick/theme"`

## Typography (`typography.ts`)

- **Inter** (`fontSansSerif`) — primary UI font; base `fontSize: 12`
- **IBM Plex Mono** (`fontMonospace`) — code/data display (timestamps, topic names, raw messages);
  use `customTypography.fontMonospace`
- `fontFeatureSettings` enables tabular numerals (`tnum`) and disables contextual alternates
- Headings `h1`–`h6` share heavy weight/tight letter-spacing; buttons are not uppercased
- The full scale is defined in `typography.ts`

## Component Overrides (`components/`)

- Each file exports a const named after the MUI key, typed with
  `OverrideComponentReturn<"MuiX">` (from `types.ts`), e.g. `MuiPaper` (default `elevation: 2`,
  `square`, no background image) or `MuiTooltip` (arrow, `Fade`, translucent blurred background)
- `components/index.ts` re-exports them and `createMuiTheme` passes the whole module as
  `components`
- To add an override: create `components/Mui<Name>.ts`, export it from `components/index.ts`;
  add a `Mui<Name>.stories.tsx` when visual review is useful

## Color Scheme

The app setting `AppSetting.COLOR_SCHEME` (`"colorScheme"`) is `"dark" | "light" | "system"`
(default `"system"`).

### How a Color Scheme is Applied
1. `ColorSchemeThemeProvider` reads the setting via `useAppConfigurationValue` and the OS
   preference via `useMedia("(prefers-color-scheme: dark)")`; `system` follows the OS
2. It renders `ThemeProvider` (`packages/suite-base/src/theme/ThemeProvider.tsx`) with `isDark`
3. `ThemeProvider` memoizes `createMuiTheme(isDark ? "dark" : "light")` and wraps children in an
   emotion `CacheProvider` (key `"mui"`, prepended) + MUI `ThemeProvider`
4. Side effects: sets `data-color-mode` on `<html>` (keeps code editors in sync), removes the
   `#loading-styles` element, and adds a `<meta name="theme-color">` with `background.paper`

`ColorSchemeThemeProvider` wraps the app in `App.tsx` and `SharedRoot.tsx`.

### Platform integration
- **Desktop**: `packages/suite-desktop/src/renderer/Root.tsx` listens for `COLOR_SCHEME`
  changes and calls `desktopBridge.updateNativeColorScheme()`; the main process
  (`packages/suite-desktop/src/main/index.ts`) sets Electron `nativeTheme.themeSource` to
  `dark`/`light`/`system`
- **Web**: settings persist via `LocalStorageAppConfiguration`
  (`packages/suite-web/src/services/LocalStorageAppConfiguration.ts`)
- **Panels** built on `PanelExtensionAdapter` receive `renderState.colorScheme` (after
  `context.watch("colorScheme")`) and wrap their React tree in `ThemeProvider isDark={...}`
  (e.g. Map, ThreeDeeRender); some panels (Gauge, Indicator) hardcode `isDark`

## Styling Convention (tss-react/mui)

Components are styled with `tss-react/mui` — **not** `@emotion/styled`, MUI's `styled()`, `Box`, or
the `sx` prop. Styles live in `ComponentName.style.ts` files.

```typescript
import { makeStyles } from "tss-react/mui";

const useStyles = makeStyles()((theme) => ({
  root: {
    backgroundColor: theme.palette.background.paper,
    color: theme.palette.text.primary,
    fontFamily: theme.typography.fontFamily,
  },
  highlight: { color: theme.palette.primary.main },
}));
```

- Full theme access with type safety; replaces the deprecated JSS-based `@mui/styles`

## Skills Reference
- Panel-level `colorScheme` delivery in `RenderState`: [panel-extension-api](../panel-extension-api/SKILL.md)
- Desktop IPC/`desktopBridge`: [electron-internals](../electron-internals/SKILL.md)
