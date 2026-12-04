---
name: lichtblick-electron-internals
description: "Use when building or debugging the Electron desktop app in the Lichtblick monorepo (desktop/, packages/suite-desktop/): main/preload/renderer processes, IPC bridges exposed with contextBridge, StudioWindow, native menus, the single-instance lock, lichtblick:// deep links or electron-builder packaging. Covers ctxbridge, desktopBridge, storageBridge and menuBridge, BrowserWindow webPreferences, CSP, DesktopExtensionLoader and DesktopLayoutLoader."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Electron internals

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The Lichtblick desktop application is built with Electron.

## Process architecture

```text
Main Process (Node.js)
    │
    ├── App lifecycle (single instance, deep links)
    ├── StudioWindow (BrowserWindow management)
    └── Native menus (File, Edit, View, Help)
    │
    ▼ (IPC via contextBridge)
Preload Script
    │
    ├── desktopBridge (app operations)
    ├── storageBridge (key-value storage)
    ├── menuBridge (menu events)
    ├── ctxbridge (OS context)
    └── File system access (layouts, extensions, storage)
    │
    ▼
Renderer Process (React app)
    │
    ├── DesktopExtensionLoader (filesystem)
    ├── DesktopLayoutLoader (filesystem)
    └── NativeAppMenu / NativeWindow
```

### Main process

- Node.js environment with full OS access
- Manages BrowserWindow instances
- Handles app lifecycle (startup, quit, focus)
- Single-instance lock prevents multiple app copies

### Preload script

- Runs in renderer context BUT with Node.js access
- Bridge between main and renderer via `contextBridge.exposeInMainWorld()`
- Must be minimal — every import adds to startup time
- Performs the file system access for layouts, extensions and storage with Node `fs`
  (`preload/layouts.ts`, `preload/ExtensionHandler.ts`, `preload/LocalFileStorage.ts`); the main
  process only supplies paths over IPC (`getHomePath`, `getUserDataPath`)

### Renderer process

- Standard web environment (Chromium)
- No direct Node.js access (security)
- Communicates with main via exposed bridges

## IPC bridges (contextBridge pattern)

The preload script (`packages/suite-desktop/src/preload/index.ts`) exposes **four** separate
bridges to the renderer — not a single `desktopBridge`:

```typescript
// packages/suite-desktop/src/preload/index.ts
contextBridge.exposeInMainWorld("ctxbridge", ctx);               // OS context (OsContext)
contextBridge.exposeInMainWorld("menuBridge", menuBridge);       // native menu event subscription
contextBridge.exposeInMainWorld("storageBridge", storageBridge); // local file storage CRUD
contextBridge.exposeInMainWorld("desktopBridge", desktopBridge); // desktop-specific operations
```

| Bridge | Type | Purpose |
|--------|------|---------|
| `ctxbridge` | `OsContext` | OS context (platform, pid, env vars, hostname, network interfaces, app version) consumed by the renderer app shell |
| `menuBridge` | `NativeMenuBridge` | Subscribe to forwarded native menu events (`addIpcEventListener`) |
| `storageBridge` | `Storage` | Local file storage: `list`, `all`, `get`, `put`, `delete` |
| `desktopBridge` | `Desktop` | Desktop-specific operations (deep links, color scheme, etc.) |

The bridge types (`Desktop`, `Storage`, `NativeMenuBridge`, `ForwardedMenuEvent`) are defined in
`packages/suite-desktop/src/common/types.ts`; `OsContext` is defined in
`packages/suite-base/src/OsContext.ts`.

```typescript
// renderer — consuming a bridge
const desktopBridge = (global as { desktopBridge: Desktop }).desktopBridge;
const storageBridge = (global as { storageBridge: Storage }).storageBridge;
await storageBridge.get("settings", "settings.json", { encoding: "utf8" });
```

### desktopBridge (`Desktop` interface)

- `updateNativeColorScheme()` — sync theme with OS
- `updateLanguage()` — update app language
- `getDeepLinks()` — retrieve pending deep link URLs
- `fetchLayouts()` — load layout files from disk

### storageBridge (`Storage` interface)

- Key-value storage backed by files on disk (`preload/LocalFileStorage.ts`)
- Used for app configuration persistence: `NativeStorageAppConfiguration` reads and writes the
  `settings` datastore through it
- Alternative to localStorage (works across windows)

### menuBridge (`NativeMenuBridge`)

- Forwards native menu events to the renderer
- `ForwardedMenuEvent`: `open`, `open-file`, `open-connection`, `open-demo`, `open-help-about`,
  `open-help-docs`, `open-help-general`

### Security rules

- All IPC must go through contextBridge — never expose `ipcRenderer` directly
- No `eval()`, no `remote` module usage
- Renderer cannot directly access Node.js APIs
- Type-safe bridges are defined in `common/types.ts`; each bridge method is a typed, scoped function
- Class instances do not survive the bridge — only plain functions/objects are exposed (prototypes
  are lost), which is why storage methods are `.bind()`-attached in preload
- CSP headers are enforced by the main process, not through BrowserWindow `webPreferences`:
  `packages/suite-desktop/src/main/index.ts` adds a `Content-Security-Policy` response header in
  `session.defaultSession.webRequest.onHeadersReceived`. Its `script-src` currently allows
  `'unsafe-inline'` and `'unsafe-eval'`, so the CSP does not block inline scripts.

## BrowserWindow management (StudioWindow)

```typescript
class StudioWindow {
  #window: BrowserWindow;

  constructor() {
    this.#window = new BrowserWindow({
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,  // needed for preload Node access
      },
    });
  }
}
```

### Window lifecycle

1. App starts → `StudioWindow` created
2. Preload runs → bridges exposed
3. Renderer loads → React app mounts
4. Deep links → forwarded to renderer via bridge
5. Close → cleanup, save state, quit

## Single-instance enforcement

```typescript
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit(); // Another instance already running
}
app.on("second-instance", (_, argv) => {
  // Forward deep links to existing window
});
```

## Native menu integration

```typescript
// Main process (StudioWindow.ts) builds the menu template
const template: MenuItemConstructorOptions[] = [
  { label: "File", submenu: [
    { label: "Open File...", click: () => sendNativeAppMenuEvent("open-file", browserWindow) },
  ]},
];
// sendNativeAppMenuEvent() calls browserWindow.webContents.send(event)

// Renderer receives via menuBridge (wrapped by NativeAppMenu.on() in renderer/services/NativeAppMenu.ts)
const unregister = menuBridge.addIpcEventListener("open-file", () => {
  // show file picker
});
```

`addIpcEventListener` returns an unregister function instead of supporting `.off(event, handler)`:
the bridge wraps the handler, so the renderer's function reference would not match.

## File system access

Both desktop loaders call into the preload bridge (`desktopBridge`), which reads the disk directly
with Node `fs`; storage entries go through `storageBridge` (see above).

### Layout loading

- `DesktopLayoutLoader` (`packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts`)
  wraps `desktopBridge.fetchLayouts()` — it does not use `storageBridge`
- Reads `.json` layout files from the configured directory (`~/.lichtblick-suite/layouts`, read by
  `preload/layouts.ts`)

### Extension loading

- Installing a `.foxe` file unpacks the archive into a per-extension folder in the extension
  directory (`~/.lichtblick-suite/extensions`, handled by `preload/ExtensionHandler.ts`)
- `DesktopExtensionLoader` (type: `"filesystem"`) reads directly via the bridge
- Supports install/uninstall by unpacking/deleting files

## Deep links

```text
lichtblick://open?url=https://example.com/recording.mcap
```

- **Runtime OS protocol registration** uses the legacy `foxglove` scheme:
  `app.setAsDefaultProtocolClient("foxglove")` (`packages/suite-desktop/src/main/index.ts`);
  packaged builds also declare the `lichtblick` scheme in the electron-builder `protocols` config
- **Handled deep-link URLs** use the `lichtblick://` scheme — the `open-url` handler and
  second-instance argv filter both match `arg.startsWith("lichtblick://")`
- Recognized links include `lichtblick://open?...` and `lichtblick://signin-complete`
- Second-instance handler re-emits `open-url` and forwards to the existing window
- Parsed in renderer to open the appropriate data source

> ⚠️ The protocol-client registration argument (`"foxglove"`) differs from the URL scheme the app
> actually parses (`lichtblick://`). Do not assume they are the same string.

## Build & packaging

- `desktop/electronBuilderConfig.js` — electron-builder configuration (calls
  `makeElectronBuilderConfig` from `packages/suite-desktop/src/electronBuilderConfig.js`, where the
  targets are defined)
- `desktop/webpack.config.ts` — webpack for main/preload/renderer
- Output: `.dmg` (macOS), `.exe` NSIS installer (Windows), `.deb` and `.tar.gz` (Linux)
- Auto-update via electron-updater (if configured)

## Performance

1. **Startup time / preload weight**: keep the preload script and its imports minimal — defer heavy
   imports; every import delays window show
2. **IPC overhead**: batch related IPC calls where possible
3. **IPC serialization**: large objects are serialized — prefer transferring file paths over file
   contents
4. **Window creation**: lazy — don't create windows until needed
5. **Window show**: use `show: false` + `ready-to-show` event for smooth startup
6. **File watching**: use efficient OS-level watchers (not polling)
7. **Background throttling**: Electron throttles background tabs by default — respect this for
   power usage

## Key files

| File | Role |
|------|------|
| `packages/suite-desktop/src/main/index.ts` | App entry, single instance, lifecycle |
| `packages/suite-desktop/src/main/StudioWindow.ts` | BrowserWindow creation, preload config |
| `packages/suite-desktop/src/preload/index.ts` | contextBridge API exposure |
| `packages/suite-desktop/src/common/types.ts` | IPC type definitions (Desktop, Storage, etc.) |
| `packages/suite-desktop/src/renderer/Root.tsx` | Renderer entry with desktop-specific loaders |
| `packages/suite-desktop/src/renderer/services/DesktopExtensionLoader.ts` | Filesystem extension loader |
| `packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts` | Filesystem layout loader |

## Related skills

- `lichtblick-web-platform` — the browser build of the same app (webpack, COOP/COEP, IndexedDB-only
  extension and layout storage)
- `lichtblick-extensions-internals` — `IExtensionLoader` contracts and the `.foxe` packaging format
  used by `DesktopExtensionLoader`
- `lichtblick-layouts-internals` — layout storage and `LayoutManager` beyond the desktop layout
  loader
