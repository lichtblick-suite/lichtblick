---
name: "extensions-internals"
description: "Lichtblick extension system internals: IExtensionLoader contract and loaders (IdbExtensionLoader browser, RemoteExtensionLoader server, DesktopExtensionLoader filesystem), local vs org namespaces and org cache, IndexedDB schema, .foxe format (dist/extension.js), activate(ctx) contributions (panels, message converters, topic aliases, camera models), ExtensionCatalog zustand store. Use when installing/loading/uninstalling extensions, debugging extension panels or converters, or editing packages/suite-base/src/services/extension/**, providers/ExtensionCatalogProvider/** or buildContributionPoints.ts."
---

# Extensions Internals Skill

## Architecture

```text
Extension sources
    ├── Filesystem (~/.lichtblick-suite/extensions) — desktop only
    ├── IndexedDB (namespaces "local" and "org")     — web & desktop
    └── Remote API (workspace server)                — web, when ?workspace= and APP_CONFIG.apiUrl
    │
    ▼
IExtensionLoader implementations
    ├── DesktopExtensionLoader  (namespace "local", type "filesystem")
    ├── IdbExtensionLoader      (namespace "local" | "org", type "browser")
    └── RemoteExtensionLoader   (namespace "org",  type "server")
    │
    ▼
ExtensionCatalogProvider (zustand store, mounted by App.tsx / StudioApp.tsx)
    ├── refreshAllExtensions / installExtensions / uninstallExtension
    └── buildContributionPoints() runs each extension's activate(ctx)
    │
    ▼
Contribution points → consumers
    ├── installedPanels               → PanelCatalogProvider
    ├── installedMessageConverters    → PanelExtensionAdapter
    ├── installedTopicAliasFunctions  → PlayerManager (TopicAliasingPlayer)
    ├── installedCameraModels         → ThreeDeeRender
    └── panelSettings                 → panel settings for converted schemas
```

Loader wiring per platform:

| Platform | Loaders (file) |
|----------|----------------|
| Web | `IdbExtensionLoader("org")`, `IdbExtensionLoader("local")`, `RemoteExtensionLoader("org", workspace)` if `?workspace=` and `APP_CONFIG.apiUrl` (`packages/suite-web/src/WebRoot.tsx`) |
| Desktop | `IdbExtensionLoader("org")`, `DesktopExtensionLoader` (`packages/suite-desktop/src/renderer/Root.tsx`) |

## Key Files

| File | Role |
|------|------|
| `packages/suite-base/src/services/extension/IExtensionLoader.ts` | Loader contract |
| `packages/suite-base/src/services/extension/IdbExtensionLoader.ts` | IndexedDB loader (`type = "browser"`) |
| `packages/suite-base/src/services/extension/IdbExtensionStorage.ts` | IndexedDB persistence |
| `packages/suite-base/src/services/extension/RemoteExtensionLoader.ts` | Server loader (`type = "server"`) |
| `packages/suite-base/src/services/extension/types.ts` | `ALLOWED_FILES` (files read from a `.foxe`) |
| `packages/suite-base/src/services/extension/utils/` | `decompressFile`, `extractFoxeFileContent`, `validatePackageInfo`, `parsePackageName`, `compareVersions` |
| `packages/suite-base/src/services/IExtensionStorage.ts` | `StoredExtension`, `IExtensionStorage` |
| `packages/suite-base/src/api/extensions/ExtensionsAPI.ts` | HTTP client used by `RemoteExtensionLoader` |
| `packages/suite-base/src/context/ExtensionCatalogContext.ts` | `ExtensionCatalog` store type, `ContributionPoints`, `useExtensionCatalog` |
| `packages/suite-base/src/providers/ExtensionCatalogProvider/ExtensionCatalogProvider.tsx` | Store implementation |
| `packages/suite-base/src/providers/ExtensionCatalogProvider/utils.ts` | `loadSingleExtension` (org cache), `removeExtensionData`, `serverLoaderFirst` |
| `packages/suite-base/src/providers/helpers/buildContributionPoints.ts` | Executes extension source, collects contributions |
| `packages/suite-base/src/hooks/useInstallingExtensionsState.tsx` | `.foxe` drag-and-drop/open install flow (defaults to `"local"`) |
| `packages/suite-base/src/components/ExtensionsSettings/` | Extensions settings UI |
| `packages/suite-desktop/src/renderer/services/DesktopExtensionLoader.ts` | Desktop loader over `desktopBridge` |
| `packages/suite-desktop/src/preload/ExtensionHandler.ts` | Desktop on-disk install/list/load/uninstall |

## IExtensionLoader Interface

Defined in `packages/suite-base/src/services/extension/IExtensionLoader.ts`:

```typescript
export type TypeExtensionLoader = "browser" | "server" | "filesystem";

export type LoadedExtension = {
  buffer?: Uint8Array;
  raw: string;
};

export type InstallExtensionProps = {
  foxeFileData: Uint8Array;
  file?: File;
  externalId?: string;
};

export interface IExtensionLoader {
  readonly namespace: Namespace;          // "local" | "org"
  readonly type: TypeExtensionLoader;     // "browser" | "server" | "filesystem"

  getExtension(id: string): Promise<ExtensionInfo | undefined>;
  getExtensions(): Promise<ExtensionInfo[]>;
  loadExtension(id: string): Promise<LoadedExtension>;
  installExtension(data: InstallExtensionProps): Promise<ExtensionInfo>;
  uninstallExtension(id: string): Promise<void>;
}
```

> ⚠️ `installExtension` takes an `InstallExtensionProps` object (with `foxeFileData`), **not** a
> URL string. The type union is `"browser" | "server" | "filesystem"` — there is no `"indexeddb"`
> or `"remote"` value.

Implementations:

| Class | File | namespace | type |
|-------|------|-----------|------|
| `IdbExtensionLoader` | `services/extension/IdbExtensionLoader.ts` | constructor arg | `"browser"` |
| `RemoteExtensionLoader` | `services/extension/RemoteExtensionLoader.ts` | constructor arg | `"server"` |
| `DesktopExtensionLoader` | `suite-desktop/src/renderer/services/DesktopExtensionLoader.ts` | `"local"` | `"filesystem"` |

All loaders implement this interface — the catalog provider doesn't know the backing store.

## IdbExtensionLoader + IdbExtensionStorage (IndexedDB)

`IdbExtensionLoader` delegates persistence to `IdbExtensionStorage`
(`packages/suite-base/src/services/extension/IdbExtensionStorage.ts`).

### Storage Schema
- Database name: `` `${KEY_WORKSPACE_PREFIX}lichtblick-extensions-${namespace}` `` (one DB per namespace)
- Database version: `1`
- Object store `metadata` — keyPath `"id"`, value `ExtensionInfo` (used by `list()`)
- Object store `extensions` — keyPath `"info.id"`, value `StoredExtension` `{ info, content, … }` (used by `get()`)
- `put`/`delete` write both stores in one `readwrite` transaction

### Install Flow (installExtension)
```
1. Receive InstallExtensionProps { foxeFileData, externalId? }
2. decompressFile() (JSZip) → extract package.json (required), README.md, CHANGELOG.md
3. validatePackageInfo(): requires `name`; publisher = package `publisher` ?? scope of `@scope/name`;
   name is lower-cased and unscoped
4. info.id = `${publisher stripped of [^A-Za-z0-9_\s]}.${name}`;
   qualifiedName = displayName || name; namespace = loader namespace; size; externalId
5. Persist { info, content: foxeFileData } to both stores
```

### Load Flow (loadExtension)
```
1. storage.get(id) → StoredExtension (throws "Extension not found" if missing)
2. decompressFile(content) → extractFoxeFileContent(ALLOWED_FILES.EXTENSION)  // "dist/extension.js"
3. Return LoadedExtension { raw }   (throws "Extension is corrupted" if the file is missing)
```

## Namespaces

`Namespace = "local" | "org"` (`packages/suite-base/src/types.ts`).

- `"local"`: user-installed. Web → `IdbExtensionLoader("local")`; desktop → `DesktopExtensionLoader`.
  `useInstallingExtensionsState` and the settings UI install into `"local"` by default.
- `"org"`: organization extensions served by `RemoteExtensionLoader` (workspace-scoped). The
  `IdbExtensionLoader("org")` instance is **only a cache** for the server loader
  (`orgCacheLoader` = the loader with `namespace "org"` and `type "browser"`).
- Each namespace gets its **own** IndexedDB database (suffix `-{namespace}`).
- The same extension id may be installed in both namespaces at once (`extensionUniqueKey` = `${id}-${namespace}`).

### Org cache (`loadSingleExtension` in `ExtensionCatalogProvider/utils.ts`)
For a `server` loader and an extension with `externalId`:
1. Look up the id in the org IDB cache; reuse it only if `compareVersions(cached, remote) === 0`
   **and** `externalId` matches.
2. Otherwise `loader.loadExtension(externalId)` and, if a `buffer` is returned, write it to the
   cache with `installExtension({ foxeFileData: buffer, externalId })` (failures only warn).

## DesktopExtensionLoader

`packages/suite-desktop/src/renderer/services/DesktopExtensionLoader.ts` — `namespace = "local"`,
`type = "filesystem"`. Calls `desktopBridge.getExtensions/loadExtension/installExtension/uninstallExtension`,
implemented in preload by `ExtensionsHandler` (`packages/suite-desktop/src/preload/ExtensionHandler.ts`):

- Install unzips the whole `.foxe` into `~/.lichtblick-suite/extensions/<id>-<version>/`
  (previous install of that dir is removed first); requires `name`, `version` and a publisher
- Id = `${publisher lower-cased with \W removed}.${unscoped name}` — this normalization differs from
  the IDB/server loaders (which keep case and don't lower-case the publisher), so ids can differ
  across loaders for the same package
- Load reads the file named by `package.json` `main` (not the hard-coded `dist/extension.js`)
- `qualifiedName` = `displayName` (backwards compatibility with existing layouts)

## RemoteExtensionLoader

`packages/suite-base/src/services/extension/RemoteExtensionLoader.ts` — `type = "server"` (the
remote/org loader). The `type` value is **`"server"`, not `"remote"`** — the only valid `type`
values are `"browser"`, `"server"`, and `"filesystem"`.

- Constructed with `(namespace, workspace)`; uses `ExtensionsAPI(workspace)`
  (`GET workspaces/<workspace>/extensions`, `GET/DELETE extensions/<id>`, `POST` create/update)
- `installExtension` **requires `file`** (throws otherwise); parses package.json like the IDB loader
- `loadExtension(externalId)` returns `{ buffer, raw }` — the buffer feeds the org IDB cache
- Uninstall is called with the extension's `externalId`

## .foxe Package Format (Detail)

### Structure
```
├── package.json         (required)
├── dist/
│   └── extension.js     (required — bundled extension entry, ALLOWED_FILES.EXTENSION)
├── README.md            (optional — shown in extension details)
└── CHANGELOG.md         (optional)
```

`.foxe` is a zip archive (read with JSZip). IDB and server loaders always read
`dist/extension.js`; the desktop loader reads `package.json` `main` — keep `main` pointing at
`dist/extension.js` so both paths work.

### package.json fields
```json
{
  "name": "@publisher/extension-name",
  "version": "1.2.3",
  "displayName": "Human Readable Name",
  "description": "What this extension does",
  "publisher": "publisher-name",
  "main": "./dist/extension.js"
}
```

Required: `name` and a publisher (explicit `publisher` or `@scope/`); desktop additionally requires
`version`. `displayName` becomes `qualifiedName`, which prefixes panel ids.

> The `package.json` carries metadata only. Contributions (panels, converters, aliases, camera
> models) are registered at runtime in `activate(ctx)` — see "Contribution Registration" below.

## Contribution Registration (Dynamic)

> ⚠️ Contributions are **not** declared statically in `package.json`. There is no
> `lichtblick.panels` / `messageConverters` contributions key. Instead the extension's bundled
> source is executed and registers contributions at runtime via the `activate(ctx)` callback.

`buildContributionPoints.ts`
(`packages/suite-base/src/providers/helpers/buildContributionPoints.ts`) executes the extension
source with `new Function("module", "require", source)`, then calls
`module.exports.activate(ctx)`. The `ExtensionContext` (`ctx`, type from `@lichtblick/suite`) exposes:

```typescript
interface ExtensionContext {
  mode: "production" | "test" | "development";
  registerPanel(registration: ExtensionPanelRegistration): void;     // id = `${qualifiedName}.${name}`
  registerMessageConverter<Src>(args: RegisterMessageConverterArgs<Src>): void;
  registerTopicAliases(aliasFunction: TopicAliasFunction): void;     // plural, not ...Function
  registerCameraModel(args: RegisterCameraModelArgs): void;          // { name, modelBuilder }
}
```

| Contribution | Stored as | Notes |
|--------------|-----------|-------|
| Panel | `panels[panelId] = { extensionId, extensionName, extensionNamespace, registration }` | Duplicate id inside one extension → warn and skip |
| Message converter | `InstalledMessageConverter` (+ `extensionId`, `extensionNamespace`) | `panelSettings` merged as `{ [panelSettingsKey]: { [fromSchemaName]: settings } }` |
| Topic aliases | `{ aliasFunction, extensionId }` | Applied by `TopicAliasingPlayer` |
| Camera model | `cameraModels.set(name, { extensionId, modelBuilder })` | Used by the 3D/Image panels |

`buildContributionPoints` returns `{ panels, messageConverters, topicAliasFunctions, panelSettings, cameraModels }`.
Errors thrown while evaluating/activating are caught and logged — the extension simply contributes nothing.

### Panel Registration

```typescript
// Inside extension's activate():
export function activate(context: ExtensionContext) {
  context.registerPanel({
    name: "MyPanel",
    initPanel: (panelAPI: PanelExtensionContext) => {
      panelAPI.onRender = (renderState, done) => {
        // Render panel content
        done();
      };
      panelAPI.subscribe([{ topic: "/my_topic" }]);
    },
  });
}
```

`PanelCatalogProvider` wraps each registered panel in a `PanelExtensionAdapter`
(type `${extensionName}.${registration.name}`, category `misc`). Panel API details:
[panel-extension-api](../panel-extension-api/SKILL.md).

## ExtensionCatalogProvider (Zustand Store)

### State Shape (`ExtensionCatalog` in `context/ExtensionCatalogContext.ts`)
```typescript
type ExtensionCatalog = Immutable<{
  downloadExtension: (url: string) => Promise<Uint8Array>;
  installExtensions: (namespace: Namespace, extensions: ExtensionData[]) => Promise<InstallExtensionsResult[]>;
  isExtensionInstalled: (extensionId: string) => boolean;
  markExtensionAsInstalled: (extensionId: string) => void;
  mergeState: (info: ExtensionInfo, contributionPoints: ContributionPoints) => void;
  refreshAllExtensions: () => Promise<void>;
  uninstallExtension: (namespace: Namespace, id: string) => Promise<void>;
  unMarkExtensionAsInstalled: (extensionId: string) => void;

  loadedExtensions: Set<string>;
  installedExtensions: undefined | ExtensionInfo[];
  installedPanels: undefined | Record<string, RegisteredPanel>;
  installedMessageConverters: undefined | InstalledMessageConverter[];
  installedTopicAliasFunctions: undefined | TopicAliasFunctions;
  installedCameraModels: CameraModelsMap;
  panelSettings: undefined | ExtensionSettings;
}>;
```

Read it with `useExtensionCatalog(selector)`.

### Refresh Flow (`refreshAllExtensions`, run once on provider mount)
```
loaders where namespace === "local" OR type === "server" (in parallel)
  → loader.getExtensions()
  → per extension (in parallel): loadSingleExtension() (org cache for server loaders)
  → buildContributionPoints(extension, raw)  → activate(ctx)
  → merge into one ContributionPoints (panels assign, settings deep-merge,
    camera models: first wins, duplicates warned and skipped)
  → set() installed* state in one update
```
Per-extension failures are logged and skipped.

### Install Flow (`installExtensions(namespace, data[])`)
1. Pick all loaders for the namespace (throws if none).
2. Per extension, run loaders sequentially with `server` loaders first, so the server's
   `externalId` is passed to the following (cache) loaders.
3. Each loader: `installExtension` → `loadExtension` → `buildContributionPoints`.
4. The first success calls `mergeState` + `markExtensionAsInstalled`; result includes per-loader `loaderResults`.

### Uninstall Flow (`uninstallExtension(namespace, id)`)
- Loader type: `"local"` → `"filesystem"` on desktop (`isDesktopApp()`), else `"browser"`; `"org"` → `"server"`.
- Server loaders are called with `extension.externalId`; loader errors only warn.
- `removeExtensionData` drops the entry; contributions are removed only if the id is not still
  installed in the other namespace.

## Extension Sandbox (Not a Security Boundary)

Extensions run via `new Function("module", "require", source)` in the main window realm:
- `require` only resolves `react` and `react-dom`
- Code still has the page's globals (it is **not** isolated); panels are expected to render into the
  element provided by `initPanel` through the `PanelExtensionContext` API
- Interaction with the app is limited to the `ExtensionContext` registrations above

## Conflict Behavior

- Panel ids are `${qualifiedName}.${panelName}`; in `PanelCatalogProvider.panelsByType`, extension
  panels are added after built-ins, so an identical type would shadow the built-in
- The same panel id from local and server loaders: refresh merges with `_.assign` across loaders
  running in parallel — there is **no** defined local-over-org priority
- Camera models with the same name: first registered wins; later ones are skipped with a warning

## Debugging Extensions

1. Check DevTools console for `Error loading extension …` / `Extension is corrupted: missing dist/extension.js`
2. Application → IndexedDB → `lichtblick-extensions-local` / `-org` shows stored metadata and content
3. Desktop: inspect `~/.lichtblick-suite/extensions/`
4. Common issues: entry not at `dist/extension.js` (web) or wrong `main` (desktop), missing
   publisher, `activate` not exported, extension stored only in the org IDB cache (never listed —
   `refreshAllExtensions` skips non-server `"org"` loaders)
