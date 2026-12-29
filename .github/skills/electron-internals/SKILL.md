---
name: "electron-internals"
description: "Lichtblick Electron desktop internals: main/preload/renderer split, contextBridge bridges (ctxbridge, desktopBridge, storageBridge, menuBridge), IPC channels, StudioWindow/BrowserWindow lifecycle, native menus, single-instance lock and lichtblick:// deep links, CSP, desktop extension/layout loading from ~/.lichtblick-suite, electron-builder packaging and auto-update. Use when adding IPC or bridge methods, changing window/menu behavior, debugging desktop-only bugs, or editing desktop/** or packages/suite-desktop/**."
---

# Electron Internals Skill

## Process Architecture

```text
Main Process (Node.js) — packages/suite-desktop/src/main/
    ├── App lifecycle (single-instance lock, deep links, open-file)
    ├── StudioWindow (BrowserWindow + per-window Menu)
    ├── ipcMain.handle(...) channels, CSP headers, package:// protocol
    └── StudioAppUpdater (electron-updater)
    │
    ▼ (IPC; exposed via contextBridge)
Preload Script — packages/suite-desktop/src/preload/
    ├── ctxbridge      (OsContext)
    ├── desktopBridge  (Desktop: window, deep links, extensions, layouts)
    ├── storageBridge  (Storage: LocalFileStorage)
    └── menuBridge     (NativeMenuBridge)
    │
    ▼
Renderer Process (React) — packages/suite-desktop/src/renderer/
    ├── Root.tsx → <App> from suite-base
    ├── DesktopExtensionLoader / DesktopLayoutLoader
    └── NativeAppMenu / NativeWindow / NativeStorageAppConfiguration
```

`desktop/main/index.ts`, `desktop/preload/index.ts`, `desktop/renderer/index.tsx` and
`desktop/quicklook/index.ts` are thin webpack entrypoints that call into `packages/suite-desktop/src/**`.

### Main Process
- Node.js environment with full OS access
- Manages BrowserWindow instances (`StudioWindow`)
- Handles app lifecycle (startup, quit, focus, `activate`, `window-all-closed`)
- Single-instance lock prevents multiple app copies (unless `--force-multiple-windows`)

### Preload Script
- Runs in renderer context BUT with Node.js access (`sandbox: false`)
- Bridge between main and renderer via `contextBridge.exposeInMainWorld()`
- Must be minimal — every import adds to startup time
- Also creates the hidden `#electron-open-file-input` element used to inject files to open, then
  calls `ipcRenderer.invoke("load-pending-files")`

### Renderer Process
- Standard web environment (Chromium)
- No direct Node.js access (`contextIsolation: true`, `nodeIntegration: false`)
- Communicates with main only via the exposed bridges

## Key Files

| File | Role |
|------|------|
| `packages/suite-desktop/src/main/index.ts` | App entry: single instance, deep links, `ipcMain` handlers, CSP, updater |
| `packages/suite-desktop/src/main/StudioWindow.ts` | BrowserWindow creation, native menu, window IPC messages |
| `packages/suite-desktop/src/main/createNewWindow.ts` | Extra window for `--force-multiple-windows` |
| `packages/suite-desktop/src/main/StudioAppUpdater.ts` | Auto-update via `electron-updater` |
| `packages/suite-desktop/src/main/rosPackageResources.ts` | `package://` and `x-foxglove-converted-tiff` protocol handlers |
| `packages/suite-desktop/src/main/parseCLIFlags.ts` | `--key=value` flags → `CLIFlags` |
| `packages/suite-desktop/src/preload/index.ts` | contextBridge API exposure |
| `packages/suite-desktop/src/preload/ExtensionHandler.ts` | `.foxe` install/list/load/uninstall on disk |
| `packages/suite-desktop/src/preload/LocalFileStorage.ts` | `storageBridge` backing store |
| `packages/suite-desktop/src/preload/layouts.ts` | `fetchLayouts()` reads `*.json` from a folder |
| `packages/suite-desktop/src/common/types.ts` | IPC types: `Desktop`, `Storage`, `NativeMenuBridge`, `ForwardedMenuEvent` |
| `packages/suite-desktop/src/renderer/Root.tsx` | Renderer entry with desktop-specific loaders |
| `packages/suite-desktop/src/renderer/services/DesktopExtensionLoader.ts` | `IExtensionLoader` over `desktopBridge` |
| `packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts` | `LayoutLoader` over `desktopBridge.fetchLayouts()` |
| `packages/suite-desktop/src/renderer/services/NativeStorageAppConfiguration.ts` | App settings persisted via `storageBridge` |

## contextBridge Pattern

The preload script (`packages/suite-desktop/src/preload/index.ts`) exposes **four** separate
bridges to the renderer — not a single `desktopBridge`:

```typescript
// packages/suite-desktop/src/preload/index.ts
contextBridge.exposeInMainWorld("ctxbridge", ctx);            // OS context (OsContext)
contextBridge.exposeInMainWorld("menuBridge", menuBridge);    // native menu event subscription
contextBridge.exposeInMainWorld("storageBridge", storageBridge); // local file storage CRUD
contextBridge.exposeInMainWorld("desktopBridge", desktopBridge); // desktop-specific operations
```

| Bridge | Type | Purpose |
|--------|------|---------|
| `ctxbridge` | `OsContext` (suite-base) | `platform`, `pid`, `getEnvVar`, `getHostname`, `getNetworkInterfaces`, `getAppVersion` |
| `menuBridge` | `NativeMenuBridge` | Subscribe to forwarded native menu events (`addIpcEventListener`) |
| `storageBridge` | `Storage` | Local file storage: `list`, `all`, `get`, `put`, `delete` (per datastore) |
| `desktopBridge` | `Desktop` | Desktop-specific operations (see below) |

### `Desktop` interface (`common/types.ts`)

| Group | Methods |
|-------|---------|
| Theme / i18n | `updateNativeColorScheme()`, `updateLanguage()` |
| Deep links | `getDeepLinks()`, `resetDeepLinks()` (sets a `fox.ignoreDeepLinks` cookie and reloads) |
| Extensions | `getExtensions()`, `loadExtension(id)`, `installExtension(foxeFileData)`, `uninstallExtension(id)` |
| Layouts | `fetchLayouts()` — reads `~/.lichtblick-suite/layouts/*.json` |
| Window | `addIpcEventListener(ForwardedWindowEvent)`, `isMaximized`, `minimizeWindow`, `maximizeWindow`, `unmaximizeWindow`, `closeWindow`, `reloadWindow`, `handleTitleBarDoubleClick`, `setRepresentedFilename` |
| CLI | `getCLIFlags()` |

`ipcMain.handle` channels in `main/index.ts`: `load-pending-files`, `setRepresentedFilename`,
`getUserDataPath`, `getHomePath`, `getCLIFlags`, `updateNativeColorScheme`, `updateLanguage`.
Window actions use `ipcRenderer.send(...)` and are handled in `StudioWindow` via
`webContents.on("ipc-message")` (`titleBarDoubleClicked`, `minimizeWindow`, `maximizeWindow`,
`unmaximizeWindow`, `closeWindow`, `reloadMainWindow`).

```typescript
// renderer — consuming a bridge (Root.tsx)
const desktopBridge = (global as unknown as { desktopBridge: Desktop }).desktopBridge;
const storageBridge = (global as unknown as { storageBridge?: Storage }).storageBridge;
await storageBridge.list("settings");
```

### Adding a new bridge method
1. Add the signature to the interface in `packages/suite-desktop/src/common/types.ts`
2. Implement it in `preload/index.ts` (call `ipcRenderer.invoke`/`send`)
3. Register the `ipcMain.handle` (or `ipc-message` case) in `main/index.ts` / `StudioWindow.ts`
4. Consume it in the renderer through the typed global

### Security Rules
- Never expose `ipcRenderer` directly
- Class instances do not survive the bridge — only plain functions/objects are exposed (prototypes are lost), which is why storage methods are `.bind()`-attached in preload
- Listener functions get wrapped by the bridge, so `.off(handler)` from the renderer cannot match — bridges return an `UnregisterFn` instead
- Each bridge method is a typed, scoped function
- No `eval()` in main/preload, no `remote` module usage
- CSP is set for every response in `main/index.ts` via `session.defaultSession.webRequest.onHeadersReceived` (skipped for `chrome-extension:`, `devtools:`, `data:`); `connect-src`/`img-src` include `package:` and `x-foxglove-converted-tiff:`
- New windows (`setWindowOpenHandler`) and cross-host navigations (`will-navigate`) are opened in the external browser

## BrowserWindow Management (StudioWindow)

`newStudioWindow()` in `StudioWindow.ts` builds the window; the `StudioWindow` class wraps it with
its own `Menu` and a static `fromWebContentsId()` lookup (used on `browser-window-focus` to swap
the application menu).

```typescript
const windowOptions: BrowserWindowConstructorOptions = {
  show: !process.env.CI,
  backgroundColor: getWindowBackgroundColor(), // from @lichtblick/theme palette
  titleBarStyle: "hidden",
  titleBarOverlay: getTitleBarOverlayOptions(),
  webPreferences: {
    contextIsolation: true,
    sandbox: false, // Allow preload script to access Node builtins
    preload: path.join(app.getAppPath(), "main", "preload.js"),
    nodeIntegration: false,
    additionalArguments: [/* --allowCrashReporting, --allowTelemetry, encoded deepLinks */],
    webSecurity: isProduction,
  },
};
```

### Window Lifecycle
1. `app.on("ready")` → `new StudioWindow([...deepLinks, ...openUrls])`
2. Preload runs → bridges exposed; deep links decoded from `additionalArguments`
3. `initialWindow.load()` → renderer loads → React app mounts
4. Window events (`enter-full-screen`, `leave-full-screen`, `maximize`, `unmaximize`) are forwarded with `webContents.send`
5. `window-all-closed` → quit (except macOS); `activate` re-creates a window on macOS

## Native Menu Integration

The main process builds the menu in `StudioWindow.ts` and forwards clicks with
`browserWindow.webContents.send(event)`; the renderer subscribes through `menuBridge`
(wrapped by `NativeAppMenu` → `NativeAppMenuContext`).

```typescript
// main (StudioWindow.ts)
{ label: t("appBar:openLocalFiles"), click: () => sendNativeAppMenuEvent("open-file", browserWindow) }

// renderer (NativeAppMenu.ts)
const unregister = menuBridge.addIpcEventListener("open-file", () => { /* show file picker */ });
```

`ForwardedMenuEvent`: `open`, `open-file`, `open-connection`, `open-demo`, `open-help-about`,
`open-help-docs`, `open-help-general`.

## File System Access

### Storage (`storageBridge`)
- `LocalFileStorage` stores datastores under the Electron `userData` path
  (`studio-datastores/`, see `common/storage.ts`)
- `NativeStorageAppConfiguration` persists app settings in the `settings` datastore
  (`settings.json`) — the desktop counterpart of web's `localStorage` configuration

### Layout Loading
- `desktopBridge.fetchLayouts()` reads every `*.json` file in `~/.lichtblick-suite/layouts`
  (`preload/layouts.ts`) and returns `{ from: fileName, layoutJson }`
- `DesktopLayoutLoader` (`namespace = "local"`) maps them to `LayoutInfo`; they are imported once
  via `loadDefaultLayouts` — see [layouts-internals](../layouts-internals/SKILL.md)

### Extension Loading
- `.foxe` files are unpacked into `~/.lichtblick-suite/extensions/<publisher>.<name>-<version>/`
  by `ExtensionsHandler` (preload)
- `DesktopExtensionLoader` (`namespace = "local"`, `type = "filesystem"`) talks to it through
  `desktopBridge`; `Root.tsx` also registers `IdbExtensionLoader("org")`
- See [extensions-internals](../extensions-internals/SKILL.md)

## Deep Links

```
lichtblick://open?url=https://example.com/recording.mcap
```

- **OS protocol registration** uses the legacy `foxglove` scheme:
  `app.setAsDefaultProtocolClient("foxglove")` (`packages/suite-desktop/src/main/index.ts`);
  the packaged app declares the `lichtblick` scheme in `packages/suite-desktop/src/electronBuilderConfig.js`
- **Handled deep-link URLs** use the `lichtblick://` scheme — the `open-url` handler and
  second-instance argv filter both match `arg.startsWith("lichtblick://")`
- Recognized links include `lichtblick://open?...` and `lichtblick://signin-complete` (focuses the app)
- Second-instance handler restores/focuses the existing window, re-emits `open-url` / `open-file`,
  or opens a blank window if no links/files were passed
- In the renderer, `Root.tsx` prefers the current `window.location` (if it has `ds` or `layoutId`
  params) over `desktopBridge.getDeepLinks()`

> ⚠️ The protocol-client registration argument (`"foxglove"`) differs from the URL scheme the app
> actually parses (`lichtblick://`). Do not assume they are the same string.

## Build & Packaging

- `desktop/electronBuilderConfig.js` → `makeElectronBuilderConfig()` in
  `packages/suite-desktop/src/electronBuilderConfig.js`
- `desktop/webpack.config.ts` with `packages/suite-desktop/src/webpack{Main,Preload,Renderer,Quicklook}Config.ts`
- Targets: Linux `deb` + `tar.gz`, Windows `nsis`, macOS `default` (universal; dmg background configured)
- Auto-update: `StudioAppUpdater` (`electron-updater`); disabled in development and for `-dev`/`-nightly` versions
- Dev workflow: `yarn desktop:serve` then `yarn desktop:start`; E2E: `yarn test:e2e:desktop`

## Desktop vs Web

| Feature | Desktop | Web (see [web-platform](../web-platform/SKILL.md)) |
|---------|---------|-----|
| App settings | `NativeStorageAppConfiguration` (`storageBridge`) | `LocalStorageAppConfiguration` |
| Local extensions | `DesktopExtensionLoader` (filesystem) | `IdbExtensionLoader("local")` |
| Default layouts | `DesktopLayoutLoader` (`~/.lichtblick-suite/layouts`) | none (`?layout=` param / injected default) |
| Extra data sources | `Ros1SocketDataSourceFactory`, `VelodyneDataSourceFactory` | — |
| Native menus / window controls | Yes | No |

## Performance Tips

1. **Preload weight**: Keep preload imports minimal — delays window show; defer heavy work (e.g. `ExtensionsHandler` is created lazily on first use)
2. **IPC serialization**: Large objects are serialized — prefer transferring file paths over file contents; batch related calls
3. **Window show**: The window is shown immediately (`show: !process.env.CI`) with a theme `backgroundColor` to avoid a white flash
4. **Background throttling**: Electron throttles background windows by default — respect this for power usage
5. **Window creation**: Only create windows when needed (second-instance / `activate` / new-window menu)
