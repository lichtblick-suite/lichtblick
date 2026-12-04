---
name: lichtblick-theme
description: "Use when changing colors, typography, MUI component overrides or the dark/light color scheme in the Lichtblick monorepo (`packages/theme`: `createMuiTheme`, `palette.ts`, `typography.ts`, `components/Mui*.ts`; `ThemeProvider`, `ColorSchemeThemeProvider`), or when styling components with tss-react/mui `makeStyles` and `ComponentName.style.ts` files. Covers palette tokens and custom keys, font constants, the `colorScheme` setting and the no-sx/no-styled convention."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Theme

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

How colors, typography, and the overall visual design are managed via Material-UI (MUI) theming
(`@mui/material` 7) in the private `@lichtblick/theme` package (`packages/theme`, entry
`"main": "./src/index"`).

## Architecture

```text
packages/theme/src/
    ├── index.ts            (package entry, re-exports)
    ├── createMuiTheme.ts   (MUI theme factory that builds the full theme)
    ├── palette.ts          (dark & light color definitions)
    ├── typography.ts       (font families Inter / IBM Plex Mono & scale)
    ├── types.ts            (OverrideComponentReturn helper type)
    └── components/         (MUI component overrides, re-exported by components/index.ts)
```

`index.ts` does `export * from "./createMuiTheme"`, `export * as palette from "./palette"` and
`export * from "./typography"`, so consumers import `createMuiTheme`, `palette`, `fontMonospace`,
`fontSansSerif` or `customTypography` from `@lichtblick/theme`.

> Treat `palette.ts` / `typography.ts` as the source of truth for exact token values (hex codes,
> font sizes). Read them directly rather than hardcoding specific values elsewhere.

## createMuiTheme()

```typescript
type ThemePreference = "dark" | "light";

export const createMuiTheme = (themePreference: ThemePreference): Theme =>
  createTheme({
    name: themePreference,               // Theme.name, added by module augmentation
    palette: palette[themePreference],   // palette.dark or palette.light
    shape: { borderRadius: 2 },
    typography,
    components,                          // MUI component overrides (buttons, inputs, etc.: MuiButton, MuiTextField, ...)
  });
```

The palettes are the named exports `dark` and `light` of `palette.ts` — there are no `darkPalette`
/ `lightPalette` symbols.

## Color scheme

Lichtblick has two palettes, **dark** and **light**. The user setting has a third value: the
AppConfiguration `colorScheme` setting (`AppSetting.COLOR_SCHEME`) is `"dark"`, `"light"` or
`"system"`, and defaults to `"system"` (follow the OS), not to dark.

### Palette structure

Each palette is a `PaletteOptions` object (`name`, `mode`, `primary`, `secondary`, `error`,
`warning`, `info`, `success`, `background`, `text`, …):

```typescript
// palette.ts (values omitted: read the file)
export const dark: PaletteOptions = {
  name: "dark",
  mode: "dark",
  tonalOffset: 0.15,                      // light: 0.22
  appBar: { main, primary, text },        // custom key
  primary, secondary, error, warning, success, info, // { main: ... }
  text: { primary, secondary },
  divider,
  background: { default, paper, menu },   // main background, card/surface background, custom `menu` key
  grey: { 50, 100, ..., 900, A100, A200, A400, A700 },
};
export const light: PaletteOptions = { name: "light", mode: "light", /* light counterparts */ };
```

The custom keys are declared with `declare module "@mui/material/styles"` augmentation:
`Palette.name`, `Palette.appBar` and `TypeBackground.menu` in `palette.ts`, `Theme.name` /
`ThemeOptions.name` in `createMuiTheme.ts`.

### How a color scheme is applied
1. User sets a preference (AppConfiguration `colorScheme` setting, e.g. in
   `packages/suite-base/src/components/AppSettingsDialog/settings.tsx`)
2. `ColorSchemeThemeProvider` (`packages/suite-base/src/components/ColorSchemeThemeProvider.tsx`)
   reads the preference from context with `useAppConfigurationValue(AppSetting.COLOR_SCHEME)` and
   resolves `"system"` with `useMedia("(prefers-color-scheme: dark)")`
3. `ThemeProvider` (`packages/suite-base/src/theme/ThemeProvider.tsx`, prop `isDark`) calls
   `createMuiTheme(colorScheme)` with the resolved `"dark"` or `"light"`
   (`createMuiTheme(isDark ? "dark" : "light")`, memoized)
4. MUI's `ThemeProvider` wraps the entire app with the resulting theme, inside an emotion
   `CacheProvider` (`createCache({ key: "mui", prepend: true })`)

`ThemeProvider` also sets `data-color-mode` on `document.documentElement` (keeps the code editor in
sync), removes the `#loading-styles` element, and adds a `theme-color` meta tag with
`palette.background.paper`.

## Typography

- **Inter** — primary UI font (variable weight): `fontSansSerif = "'Inter'"`
- **IBM Plex Mono** — code/data display (timestamps, topic names, raw messages):
  `fontMonospace = "'IBM Plex Mono'"`

```typescript
// typography.ts (abridged)
export const fontFeatureSettings = ["'tnum'", "'calt' 0"].join(","); // tabular numerals, no contextual alternates
export const customTypography = { fontSansSerif, fontMonospace, fontFeatureSettings };

export const typography: TypographyVariantsOptions = {
  fontFamily: fontSansSerif,
  fontSize: 12,
  body1: { fontFeatureSettings },
  body2: { fontFeatureSettings },
  button: { fontFeatureSettings, textTransform: "none", fontWeight: 700, letterSpacing: "-0.0125em" },
  h1: { ...headingFontStyles, fontSize: "2rem" }, // headings: fontWeight 800, h1 2rem … h6 1rem
  // overline, h2–h6, subtitle1/subtitle2 (fontWeight 500)
};
```

The scale (`h1`, `h2`, `body1`, `body2`, …) is defined in `typography.ts`. There is no
`fontFamilyMono` theme key: for monospace text import `fontMonospace` or
`customTypography.fontMonospace` from `@lichtblick/theme`.

## Styling convention (tss-react/mui)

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

### Why tss-react?
- Type-safe styles with full theme access
- Runs on emotion (`@emotion/react`), the same engine as MUI, so it is compatible with MUI's `sx`
  prop and `styled()` — Lichtblick code still must not use them
- Replaces deprecated `@mui/styles` (JSS-based)

It is runtime CSS-in-JS (no zero-runtime extraction step).

## Component overrides

MUI components are customized globally in `createMuiTheme` through the `components` option:

- One file per component in `packages/theme/src/components/` (`MuiButton.ts`, `MuiTextField.ts`,
  `MuiTooltip.ts`, …), each typed `OverrideComponentReturn<"MuiButton">` etc. from `types.ts`
  (`Components<Theme>[T]`; `types.ts` also loads the `@mui/lab` and `@mui/x-data-grid` theme
  augmentations)
- New overrides must be re-exported from `components/index.ts` to reach the theme
- Storybook stories (`*.stories.tsx`, `palette.stories.tsx`, `typography.stories.tsx`) sit next to
  the sources

Examples of what the overrides do:
- Buttons: `disableElevation: true`, no transition, adjusted `sizeSmall` / `sizeLarge` font sizes;
  the border radius comes from the theme-wide `shape.borderRadius: 2` and the font weight from
  `typography.button`
- Text fields: default `variant: "outlined"` and `color: "primary"` (no dark background variant)
- Tooltips: `arrow: true`, `Fade` transition, background `alpha(grey[700], 0.92)` with
  `backdropFilter: "blur(3px)"` for proper contrast
- Paper: `elevation: 2`, `square: true`, `backgroundImage: "none !important"` on elevated paper
  (no custom elevation shadows per color scheme)

## Integration points

- `AppConfigurationContext` provides the `colorScheme` preference
- Desktop: when the setting changes, `packages/suite-desktop/src/renderer/Root.tsx` calls
  `desktopBridge.updateNativeColorScheme()`; the main process sets Electron
  `nativeTheme.themeSource` to `"dark"`, `"light"` or `"system"` (OS-level dark mode is followed
  in the renderer through the `"system"` media query)
- Web: persists in `localStorage` (`LocalStorageAppConfiguration`, key prefix
  `studio.app-configuration.`)
- Panels receive `colorScheme` in their `RenderState`
- 3D panel: watches `colorScheme`, wraps its UI in `ThemeProvider`, and
  `Renderer.setColorScheme()` switches its own dark/light scene colors (backdrop, outlines, axes and
  labels)

## Key files
- `packages/theme/src/createMuiTheme.ts` — factory that builds the full MUI theme
- `packages/theme/src/palette.ts` — dark and light palette color definitions
- `packages/theme/src/typography.ts` — font families (Inter, IBM Plex Mono) and scale
- `packages/theme/src/index.ts` — package entry, re-exports
- `packages/theme/src/types.ts` — `OverrideComponentReturn`
- `packages/theme/src/components/` — one override per MUI component, `index.ts` re-exports them
- `packages/theme/package.json` — `@lichtblick/theme`, MUI dependency versions
- `packages/suite-base/src/theme/ThemeProvider.tsx` — applies the theme
- `packages/suite-base/src/components/ColorSchemeThemeProvider.tsx` — resolves the setting

## Common pitfalls

- Hardcoding hex codes or font sizes instead of using `theme.palette` / `theme.typography` (or the
  `@lichtblick/theme` font exports)
- Styling with `sx`, `styled()`, `Box` or `@emotion/styled` instead of `makeStyles` in a
  `ComponentName.style.ts` file
- Assuming dark is the default scheme: the setting defaults to `"system"`
- Adding a palette key without extending the `declare module "@mui/material/styles"` augmentation
  in `palette.ts`

## Related skills

- `lichtblick-panel-extension-api` — panel-level `colorScheme` delivery in `RenderState`
- `lichtblick-conventions` — component file layout and the styling rules
- `lichtblick-electron-internals` — `updateNativeColorScheme` and Electron `nativeTheme` on desktop
- `lichtblick-3d-rendering` — how the 3D renderer applies the color scheme to the scene
