---
name: "web-platform"
description: "Lichtblick web (browser) build: web/ entrypoint → suite-web main() bootstrap, canRenderApp compatibility check, WebRoot (LocalStorageAppConfiguration, IdbExtensionLoader org/local, RemoteExtensionLoader via ?workspace=, web data sources), webpack dev-server/prod config, COOP/COEP cross-origin isolation headers (dev server, vercel.json, Cloudflare _headers), Docker default-layout injection. Use when changing web startup, headers, deployment, URL params or browser support, or editing web/** or packages/suite-web/**."
---

# Web Platform Skill

## Architecture

```text
web/webpack.config.ts            → [devServerConfig(params), mainConfig(params)]
    │                               (from packages/suite-web/src/webpackConfigs.ts)
    ▼
web/src/entrypoint.tsx           → main(async () => ({ extraProviders: [<AnalyticsProvider/>] }))
    │
    ▼
packages/suite-web/src/index.tsx  main()
    ├── canRenderApp() → if false: render only <CompatibilityBanner> and stop
    ├── dynamic import("@lichtblick/suite-base")   (keeps the banner path light)
    ├── installDevtoolsFormatters(), overwriteFetch(), waitForFonts(), initI18n()
    └── dynamic import("./WebRoot") → <WebRoot><StudioApp/></WebRoot>
            │
            ▼
WebRoot.tsx
    ├── LocalStorageAppConfiguration (SHOW_DEBUG_PANELS defaults to dev mode)
    ├── Extension loaders: IdbExtensionLoader("org"), IdbExtensionLoader("local"),
    │                      + RemoteExtensionLoader("org", workspace) if ?workspace= && APP_CONFIG.apiUrl
    ├── appParameters: ?layout=<name> → defaultLayout
    ├── Data source factories
    └── <SharedRoot enableLaunchPreferenceScreen deepLinks={[location.href]} …>
```

`main()` logs `console.debug("App rendered")` after first render (`LogAfterRender`); the web
integration test (`web/integration-test/startup.test.ts`) waits for that message — keep it.

## Key Files

| File | Role |
|------|------|
| `web/webpack.config.ts` | Top-level webpack config (output `web/.webpack`, entry `web/src/entrypoint.tsx`) |
| `web/src/entrypoint.tsx` | Calls `main()` with extra providers |
| `packages/suite-web/src/index.tsx` | Bootstrap: compatibility, fonts, i18n, root render |
| `packages/suite-web/src/WebRoot.tsx` | Data sources, extension loaders, app configuration, URL params |
| `packages/suite-web/src/canRenderApp.ts` | Browser compatibility checks |
| `packages/suite-web/src/CompatibilityBanner.tsx` | Unsupported/old-Chrome banner |
| `packages/suite-web/src/services/LocalStorageAppConfiguration.ts` | `IAppConfiguration` over `localStorage` |
| `packages/suite-web/src/webpackConfigs.ts` | `devServerConfig` (headers, HMR) and `mainConfig` (HTML template, hashing) |
| `packages/suite-base/webpack.ts` | Shared `makeConfig()` (ts-loader, `.wasm` as `asset/resource`, aliases) |
| `vercel.json`, `web/.cloudflare/_headers` | Production response headers |
| `Dockerfile` | Production image (Caddy file server) |

## Browser Compatibility

`canRenderApp()` returns true only if all are supported:
- `BigInt64Array` / `BigUint64Array`
- Class static initialization blocks (`class X { static { } }`, missing in Safari < 16.4)
- `HTMLCanvasElement.prototype.transferControlToOffscreen`

If any check fails, only the `CompatibilityBanner` renders (non-dismissable). Otherwise the banner
is still mounted (dismissable) and receives the detected Chrome version.

## COOP/COEP (Cross-Origin Isolation)

The same pair of headers is set in every serving path:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

| Where | File |
|-------|------|
| Dev server (`yarn web:serve`) | `devServer.headers` in `packages/suite-web/src/webpackConfigs.ts` |
| Vercel | `vercel.json` (plus `X-Frame-Options: DENY`, `Content-Security-Policy: base-uri 'self'`, …) |
| Cloudflare Pages | `web/.cloudflare/_headers` |

These make the page `crossOriginIsolated`, which browsers require for `SharedArrayBuffer` and
`performance.measureUserAgentSpecificMemory()` (the web benchmark records `crossOriginIsolated`
in its report). `credentialless` lets cross-origin resources (e.g. remote files, map tiles) load
without CORP headers.

> ⚠️ The `Dockerfile` serves the build with `caddy file-server` and does **not** add these headers.
> Configure them in front of the container if cross-origin isolation is needed.

## Extension Loaders (Web)

```typescript
const defaultExtensionLoaders: IExtensionLoader[] = [
  new IdbExtensionLoader("org"),    // org cache in IndexedDB
  new IdbExtensionLoader("local"),  // user-installed extensions in IndexedDB
];
if (workspace && APP_CONFIG.apiUrl) {
  defaultExtensionLoaders.push(new RemoteExtensionLoader("org", workspace));
}
```

Web has no filesystem loader — local extensions live in IndexedDB. Details in
[extensions-internals](../extensions-internals/SKILL.md).

## Data Source Factories (Web)

`WebRoot` registers (unless `props.dataSources` overrides): `Ros1LocalBagDataSourceFactory`,
`Ros2LocalBagDataSourceFactory`, `FoxgloveWebSocketDataSourceFactory`,
`RosbridgeDataSourceFactory`, `UlogLocalDataSourceFactory`, `SampleNuscenesDataSourceFactory`,
`McapLocalDataSourceFactory`, `RemoteDataSourceFactory`.

Desktop additionally has `Ros1SocketDataSourceFactory` and `VelodyneDataSourceFactory` — their
players (`Ros1Player`, `VelodynePlayer`) use TCP/UDP sockets that only exist via the Electron preload.

## URL Parameters & Default Layout

- `?workspace=<id>` — enables `RemoteExtensionLoader` (requires `APP_CONFIG.apiUrl`)
- `?layout=<name>` — sets `appParameters.defaultLayout`; selected for the session by
  `CurrentLayoutProvider` (see [layouts-internals](../layouts-internals/SKILL.md))
- `deepLinks={[globalThis.location.href]}` — the full URL is the deep link (`ds`, `layoutId`, … are
  parsed in suite-base)
- The HTML template defines `globalThis.LICHTBLICK_SUITE_DEFAULT_LAYOUT` from a
  `/*LICHTBLICK_SUITE_DEFAULT_LAYOUT_PLACEHOLDER*/` comment; the `Dockerfile` entrypoint replaces it
  with `/lichtblick/default-layout.json` (bind mount), and
  `providers/CurrentLayoutProvider/defaultLayout.ts` reads it

## Webpack Configuration

- `devServerConfig`: empty entry, `hot: true`, `allowedHosts: "all"`, COOP/COEP headers, error
  overlay that ignores cancelled worker `importScripts` errors (`DISABLE_OVERLAY=true` disables it)
- `mainConfig`: `target: "web"`, `ReactRefreshPlugin` only when serving,
  `devtool` = `eval-cheap-module-source-map` in dev / `prodSourceMap` (`"source-map"`) in prod,
  `[name].[contenthash].js` filenames in prod, `CopyPlugin` for `packages/suite-web/public`,
  `HtmlWebpackPlugin` inline template (theme-colored loading background)
- Shared rules from `packages/suite-base/webpack.ts` (`makeConfig`): `.wasm` emitted as
  `asset/resource`, `ts-loader` with `transpileOnly`
- Workers are bundled with the `new URL("./worker", import.meta.url)` pattern — see
  [web-workers](../web-workers/SKILL.md)

## LocalStorageAppConfiguration

`IAppConfiguration` backed by `localStorage`; keys are prefixed with
`LOCAL_STORAGE_APP_CONFIGURATION` and values are JSON-encoded:

```typescript
get(key) → JSON.parse(localStorage.getItem(PREFIX + key)) ?? defaults[key]
async set(key, value) → setItem/removeItem, then notify listeners for that key
addChangeListener(key, cb) / removeChangeListener(key, cb)
```

## Browser Constraints vs Desktop

| Feature | Desktop (see [electron-internals](../electron-internals/SKILL.md)) | Web |
|---------|---------|-----|
| File system | Direct access via preload | File API (drag-drop, picker) |
| App settings | `NativeStorageAppConfiguration` | `LocalStorageAppConfiguration` |
| Local extensions | Filesystem (`~/.lichtblick-suite/extensions`) | IndexedDB |
| Default layouts | `DesktopLayoutLoader` (`~/.lichtblick-suite/layouts`) | `?layout=` / injected `LICHTBLICK_SUITE_DEFAULT_LAYOUT` |
| Native menus | Yes | No |
| Deep links | `lichtblick://` protocol | Page URL |
| Auto-update | `electron-updater` | Deploy new build |

## Commands

```sh
yarn web:serve        # dev server on http://localhost:8080
yarn web:build:dev    # development bundle → web/.webpack
yarn web:build:prod   # production bundle → web/.webpack
yarn test:e2e:web     # Playwright web E2E
```

## Performance Considerations

1. **Bundle size**: `suite-base` and `WebRoot` are dynamically imported after `canRenderApp()`; keep heavy code behind dynamic imports
2. **Memory**: The browser imposes the JS heap limit (no flag to raise it) — cache eviction must be strict; see [performance](../performance/SKILL.md)
3. **Caching**: Content-hashed filenames allow long-lived caching of static assets
4. **Service Worker**: Not used
