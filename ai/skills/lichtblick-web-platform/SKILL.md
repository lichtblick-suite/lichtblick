---
name: lichtblick-web-platform
description: "Use when changing the browser build or web bootstrap in the Lichtblick monorepo (web/, packages/suite-web/): webpack and dev-server config, COOP/COEP headers for SharedArrayBuffer, canRenderApp browser compatibility checks, WebRoot.tsx extension loaders and data source factories, LocalStorageAppConfiguration or vercel.json deployment. Covers webpackConfigs.ts, IdbExtensionLoader, RemoteExtensionLoader and browser vs desktop constraints."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Web platform

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The Lichtblick web application is the browser-based deployment built with webpack.

## Architecture

```text
web/webpack.config.ts (entry)
    │
    ▼
packages/suite-web/src/index.tsx (app bootstrap)
    │
    ├── Compatibility check (canRenderApp)
    ├── Font loading
    ├── i18n initialization
    │
    ▼
WebRoot.tsx
    │
    ├── LocalStorageAppConfiguration
    ├── Extension loaders (IdbExtensionLoader + RemoteExtensionLoader)
    ├── Data source factories (WebSocket, MCAP local, remote, etc.)
    └── SharedRoot (shared React tree)
```

## COOP/COEP headers

Required for `SharedArrayBuffer` (used by WASM decoders and Workers):

```typescript
// webpackConfigs.ts dev server headers
headers: {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
}
```

Without these headers:

- `SharedArrayBuffer` is unavailable
- WASM modules that use shared memory will fail
- OffscreenCanvas `transferControlToOffscreen()` may be restricted

## Browser compatibility

`canRenderApp()` checks:

- `BigInt64Array` / `BigUint64Array` support (needed for MCAP timestamps)
- Class static initialization blocks
- `OffscreenCanvas.transferControlToOffscreen()` support
- If any check fails → show incompatibility message

## Extension loaders (web)

```typescript
const defaultExtensionLoaders: IExtensionLoader[] = [
  new IdbExtensionLoader("org"),    // Org extensions cached in IndexedDB
  new IdbExtensionLoader("local"),  // User-local extensions in IndexedDB
];

// If workspace parameter present → add remote loader
if (workspace && APP_CONFIG.apiUrl) {
  defaultExtensionLoaders.push(new RemoteExtensionLoader("org", workspace));
}
```

Web uses IndexedDB (not filesystem) for both local and cached org extensions.

## Data source factories

Available in web mode:

- `FoxgloveWebSocketDataSourceFactory` — live WebSocket connections
- `McapLocalDataSourceFactory` — local file drag-and-drop
- `RemoteDataSourceFactory` — URL-based remote files
- `Ros1LocalBagDataSourceFactory` — ROS 1 bag files
- `Ros2LocalBagDataSourceFactory` — ROS 2 db3 files
- `RosbridgeDataSourceFactory` — rosbridge WebSocket
- `SampleNuscenesDataSourceFactory` — demo data
- `UlogLocalDataSourceFactory` — PX4 Ulog files

## Webpack configuration

Key webpack settings for the web build:

- HMR (Hot Module Replacement) in development
- Source maps for debugging
- Code splitting (dynamic imports create separate chunks)
- Worker bundling via `new URL("./worker", import.meta.url)` pattern
- WASM support for decompression libraries

## Browser constraints vs desktop

| Feature | Desktop | Web |
|---------|---------|-----|
| V8 heap limit | ~4GB (configurable) | ~4GB (browser-imposed) |
| File system | Direct access | File API (drag-drop, picker) |
| Extensions | Filesystem loader | IndexedDB only |
| Layouts | Filesystem + IDB | IndexedDB only |
| Native menus | Yes | No |
| Deep links | Custom protocol | URL parameters |
| Auto-update | electron-updater | Deploy new version |

## LocalStorageAppConfiguration

Web uses `localStorage` for app settings (color scheme, language, etc.):

```typescript
class LocalStorageAppConfiguration implements IAppConfiguration {
  get(key: AppSetting): string | undefined {
    return localStorage.getItem(key) ?? this.#defaults[key];
  }
  set(key: AppSetting, value: string): void {
    localStorage.setItem(key, value);
    this.#emitChange(key);
  }
}
```

This is a simplified sketch. The real class
(`packages/suite-web/src/services/LocalStorageAppConfiguration.ts`) prefixes keys with
`LOCAL_STORAGE_APP_CONFIGURATION`, stores values JSON-encoded, has an async `set()` and notifies the
listeners registered with `addChangeListener()`.

## Performance

1. **Bundle size**: tree-shaking via lodash-es, dynamic imports for heavy panels
2. **4GB V8 limit**: can't increase in browser — cache eviction must be strict
3. **WASM startup**: first MCAP open incurs ~100ms WASM initialization
4. **Service Worker**: not currently used — potential for offline caching
5. **CDN deployment**: static assets via Vercel (`vercel.json` config)

## Key files

| File | Role |
|------|------|
| `packages/suite-web/src/index.tsx` | Entry point, font loading, compatibility |
| `packages/suite-web/src/WebRoot.tsx` | Data sources, extension loaders, config |
| `packages/suite-web/src/webpackConfigs.ts` | Webpack config with COOP/COEP headers |
| `packages/suite-web/src/canRenderApp.ts` | Browser compatibility checks |
| `web/webpack.config.ts` | Top-level webpack entry |
| `vercel.json` | Vercel deployment config (static assets via CDN) |

## Related skills

- `lichtblick-web-workers` — Worker/Comlink patterns (SharedArrayBuffer, COOP/COEP context)
- `lichtblick-performance` — bundle or rendering performance optimization
- `lichtblick-electron-internals` — the desktop (Electron) build: filesystem loaders, native menus,
  deep links
- `lichtblick-extensions-internals` — `IExtensionLoader` contracts and the IndexedDB extension
  storage behind `IdbExtensionLoader`
