---
name: lichtblick-extensions-internals
description: "Use when changing how the Lichtblick app installs, caches, loads or registers extensions in the Lichtblick monorepo: `IExtensionLoader`, `IdbExtensionLoader`/`IdbExtensionStorage`, `RemoteExtensionLoader`, `DesktopExtensionLoader`, `ExtensionCatalogProvider`, `buildContributionPoints` (`packages/suite-base/src/services/extension/`, `providers/ExtensionCatalogProvider/`). Covers the IndexedDB cache, remote workspace API, .foxe format, contribution points and the extension sandbox. Not for writing a third-party extension."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Extensions internals

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

How the Lichtblick app loads, registers and runs extensions: loader implementations, the extension
catalog store, contribution points, the sandbox and the `.foxe` package format.

## Architecture

```text
Extension Sources
    │
    ├── Filesystem (unpacked .foxe files) — Desktop only
    ├── IndexedDB (cached org/local) — org cache on Web & Desktop, local on Web
    └── Remote API (workspace server) — When configured (Web only)
    │
    ▼
IExtensionLoader implementations
    │
    ├── DesktopExtensionLoader (type: "filesystem", namespace: "local")
    ├── IdbExtensionLoader (type: "browser", namespace: "org"|"local")
    └── RemoteExtensionLoader (type: "server", namespace: "org", workspace-aware)
    │
    ▼
ExtensionCatalogProvider (zustand store of type ExtensionCatalog)
    │
    ├── Installed extensions state
    ├── Contribution point registration
    └── Loaded extension IDs (loadedExtensions) — there is no enable/disable state
    │
    ▼
ContributionPoints (registered capabilities)
    │
    ├── panels (custom panel types)
    ├── messageConverters (transform topics)
    ├── topicAliasFunctions (create virtual topics)
    ├── cameraModels (camera calibration)
    └── panelSettings (per-panel topic settings from message converters, not default panel configs)
```

### Loader setup per app

| App | File | Loaders |
|-----|------|---------|
| Web | `packages/suite-web/src/WebRoot.tsx` | `IdbExtensionLoader("org")`, `IdbExtensionLoader("local")`, plus `RemoteExtensionLoader("org", workspace)` when the URL has a `workspace` search param and `APP_CONFIG.apiUrl` is set |
| Desktop | `packages/suite-desktop/src/renderer/Root.tsx` | `IdbExtensionLoader("org")`, `DesktopExtensionLoader(desktopBridge)` |

The `org` IndexedDB loader is only a cache for the `org` server loader (see "Version-compare cache
strategy" below).

## Extension lifecycle

1. **Discovery**: each loader lists its source (`getExtensions()` on filesystem / IndexedDB / API)
2. **Installation**: `.foxe` stored in the loader's backing store (IndexedDB keeps the archive,
   desktop unpacks it into a directory, the server receives an upload)
3. **Loading**: the bundled entry (`dist/extension.js`; desktop: the `main` file) is executed in the
   sandbox
4. **Registration**: the extension's `activate(ctx)` calls `registerPanel()`,
   `registerMessageConverter()`, etc.
5. **Activation**: contributions become available to panels and the pipeline
6. **Update**: org extensions are re-downloaded when the cached version or `externalId` differs
   from the server's, then contributions are rebuilt
7. **Uninstall**: remove from the backing store → unregister contributions

## IExtensionLoader interface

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
  readonly namespace: Namespace;          // "org" | "local"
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

All loaders implement this interface — the catalog provider never touches a backing store directly
and only tells loaders apart by `namespace` and `type`.

`ExtensionInfo` (`packages/suite-base/src/types/Extensions.ts`) holds the `package.json` metadata
plus `id` (`<publisher>.<name>`), `namespace`, `qualifiedName`, `readme`, `changelog`, `size` and
`externalId` (server-side ID of an org extension).

## IdbExtensionLoader + IdbExtensionStorage (IndexedDB)

`IdbExtensionLoader` (`type = "browser"`) delegates persistence to `IdbExtensionStorage`
(`packages/suite-base/src/services/extension/IdbExtensionStorage.ts`), an implementation of
`IExtensionStorage` (`packages/suite-base/src/services/IExtensionStorage.ts`).

### Storage schema
- Database name: `` `${KEY_WORKSPACE_PREFIX}lichtblick-extensions-${namespace}` `` (one DB per namespace)
- Database version: `1`
- Object store `metadata` — keyPath `"id"`, value `ExtensionInfo`
- Object store `extensions` — keyPath `"info.id"`, value `StoredExtension`
  (`{ info, content, workspace?, fileId?, externalId? }`, where `content` is the `.foxe` archive)
- `put()` and `delete()` write both stores in one `readwrite` transaction

### Install flow (installExtension)
```text
1. Receive InstallExtensionProps { foxeFileData, file?, externalId? }
2. Decompress (decompressFile(), JSZip) + extractFoxeFileContent() for package.json, README.md, CHANGELOG.md
3. validatePackageInfo() builds ExtensionInfo
   (id = normalizedPublisher + "." + name, qualifiedName = displayName || name)
4. Persist ExtensionInfo to `metadata` + StoredExtension to `extensions`
```

### Load flow (loadExtension)
```text
1. storage.get(id) → StoredExtension (throws "Extension not found" if missing)
2. decompressFile(content) → extractFoxeFileContent(ALLOWED_FILES.EXTENSION)
   (throws "Extension is corrupted: missing dist/extension.js" if absent)
3. Return LoadedExtension { raw } — this loader never sets `buffer`
```

### Namespace isolation
- `"org"` extensions: managed by organization, auto-synced (the `org` database caches what the
  `org` server loader serves)
- `"local"` extensions: user-installed, never auto-removed
- Each namespace gets its **own** IndexedDB database (suffix `-{namespace}`); there is no composite
  `[namespace, extensionId]` key

### Version-compare cache strategy (loadSingleExtension)

`loadSingleExtension()` lives in `packages/suite-base/src/providers/ExtensionCatalogProvider/utils.ts`,
not in the loader. For an extension of the `org` + `"server"` loader that has an `externalId`:

1. Look it up in the `org` + `"browser"` loader (`orgCacheLoader`) with `getExtension(id)`
2. If `compareVersions(cached.version, remote.version) === 0` **and** the cached `externalId`
   equals the remote one → return the cached source (`orgCacheLoader.loadExtension(id)`)
3. Otherwise download with `loader.loadExtension(externalId)` and store the returned `buffer` via
   `orgCacheLoader.installExtension({ foxeFileData: buffer, externalId })`; cache lookup or
   write failures only log a warning

Every other loader is read directly with `loader.loadExtension(extension.id)`.

## RemoteExtensionLoader

`packages/suite-base/src/services/extension/RemoteExtensionLoader.ts` — `type = "server"` (the
remote/org loader). The `type` value is **`"server"`, not `"remote"`** — the only valid `type`
values are `"browser"`, `"server"`, and `"filesystem"`.

- Fetches the extension catalog from the server API through `ExtensionsAPI`
  (`packages/suite-base/src/api/extensions/ExtensionsAPI.ts`)
- Workspace-scoped: `new RemoteExtensionLoader(namespace, workspace)`; each workspace has its own
  catalog
- Downloads `.foxe` packages on demand: `loadExtension(externalId)` returns `{ buffer, raw }` so
  the caller can cache the archive
- `installExtension()` requires `file` ("File is required to install extension in server.");
  `uninstallExtension()` is called with the `externalId`

| `ExtensionsAPI` method | Request |
|------------------------|---------|
| `list()` | `GET workspaces/{workspace}/extensions` |
| `get(id)` | `GET extensions/{id}` |
| `loadContent(id)` | `GET extensions/{id}/download` (array buffer, `undefined` on 404) |
| `createOrUpdate(extension, file)` | `POST workspaces/{workspace}/extension` (`FormData` with the file and metadata) |
| `remove(id)` | `DELETE workspaces/{workspace}/extension/{id}` (`false` on 404) |

## DesktopExtensionLoader

`packages/suite-desktop/src/renderer/services/DesktopExtensionLoader.ts` — `namespace = "local"`,
`type = "filesystem"`. Desktop-only — not available in web mode. Reads installed extensions from
the desktop file system via the preload bridge (`desktopBridge.getExtensions()`, `loadExtension()`,
`installExtension()`, `uninstallExtension()`) rather than IndexedDB. Same `IExtensionLoader`
contract.

The bridge is backed by `ExtensionsHandler` (`packages/suite-desktop/src/preload/ExtensionHandler.ts`):

- Install unpacks the whole `.foxe` into the directory `<publisher>.<name>-<version>` under the
  user extensions directory (replacing a previous install in that directory)
- Uninstall deletes that directory
- Load reads the file named by the `package.json` `main` field
- `qualifiedName` is the `displayName` (kept for backwards compatibility with existing layouts)

## .foxe package format

A `.foxe` file is a zip archive:

```text
├── package.json         (required — metadata only, no contribution declarations)
├── dist/
│   └── extension.js     (required — bundled extension code, single file)
├── README.md            (optional)
└── CHANGELOG.md         (optional)
```

The names are fixed in `ALLOWED_FILES` (`packages/suite-base/src/services/extension/types.ts`):
`EXTENSION = "dist/extension.js"`, `PACKAGE = "package.json"`, `README = "README.md"`,
`CHANGELOG = "CHANGELOG.md"`.

> ⚠️ The browser and server loaders always read `dist/extension.js`; the desktop loader reads the
> file named by `main`. A package loads everywhere only when `main` points to `dist/extension.js`
> (older notes that say `dist/index.js` are wrong).

### package.json fields
```json
{
  "name": "@publisher/extension-name",
  "version": "1.2.3",
  "displayName": "Human Readable Name",
  "description": "What this extension does",
  "publisher": "publisher-name",
  "main": "dist/extension.js"
}
```

- `validatePackageInfo()` requires `name` and a publisher (`publisher`, or the `@scope` of `name`
  via `parsePackageName()`) and lowercases `name`; the desktop `ExtensionsHandler` also requires
  `version`
- The extension `id` is `<publisher>.<name>`; `qualifiedName` is `displayName || name` (desktop:
  `displayName`)
- The `package.json` carries metadata only. Contributions (panels, converters, aliases, camera
  models) are registered at runtime in `activate(ctx)` — see the next section.

## Extension sandbox and contribution registration

> ⚠️ Contributions are **not** declared statically in `package.json`. There is no
> `lichtblick.panels` / `messageConverters` contributions key. Instead the extension's bundled
> source is executed and registers contributions at runtime via the `activate(ctx)` callback.

`buildContributionPoints(extension, source)`
(`packages/suite-base/src/providers/helpers/buildContributionPoints.ts`) runs the extension in a
restricted context:

- Source executed via `new Function("module", "require", source)` — `require` only resolves
  `react` and `react-dom`
- Then `module.exports.activate(ctx)` is called; a throw is logged and the extension keeps
  whatever it registered before the error
- No direct DOM access (panels render via a React component)
- Limited to the `ExtensionContext` API surface (declared in `packages/suite/src/index.ts`):

```typescript
interface ExtensionContext {
  mode: "production" | "test" | "development";
  registerPanel(registration: ExtensionPanelRegistration): void;
  registerMessageConverter<Src>(args: RegisterMessageConverterArgs<Src>): void;
  registerTopicAliases(aliasFunction: TopicAliasFunction): void;
  registerCameraModel(args: RegisterCameraModelArgs): void;
}
```

The `ctx` built by `buildContributionPoints`:

```typescript
const ctx: ExtensionContext = {
  mode,                          // "production" | "test" | "development" (from process.env.NODE_ENV)
  registerPanel(registration),   // panelId = `${qualifiedName}.${registration.name}`
  registerMessageConverter(args), // collects InstalledMessageConverter + panelSettings
  registerTopicAliases(aliasFn),  // note: registerTopicAliases (plural), not ...Function
  registerCameraModel({ name, modelBuilder }),
};
```

`buildContributionPoints` returns the accumulated
`{ panels, messageConverters, topicAliasFunctions, panelSettings, cameraModels }`
(`ContributionPoints`, defined in `packages/suite-base/src/context/ExtensionCatalogContext.ts`).

## Contribution points

### Panels
- Extension provides a React component for a panel type (`registerPanel({ name, initPanel })`)
- Registered under the unique ID `${qualifiedName}.${registration.name}` (not
  `publisher.extensionName.panelName`); a duplicate name within one extension is ignored with a
  warning
- `PanelCatalogProvider` (`packages/suite-base/src/providers/PanelCatalogProvider.tsx`) wraps each
  one in `PanelExtensionAdapter` as panel type `${extensionName}.${registration.name}` and lists it
  after the built-in panels, so it appears in the panel list for users to add to a layout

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

### Message converters
- Transform messages from one schema to another (`fromSchemaName` → `toSchemaName`)
- Enables panels to render custom message types
- Registered with source/destination schema pairs and stored as `InstalledMessageConverter` (with
  `extensionId` and `extensionNamespace`)
- A converter's `panelSettings` are merged into the catalog's `panelSettings` as
  `{ [panelType]: { [fromSchemaName]: settings } }`

### Topic alias functions
- Create virtual topics from existing topics (`registerTopicAliases(aliasFunction)`)
- Aliases appear in the topic selector like real topics
- Applied in the pipeline by `TopicAliasingPlayer`: the functions are re-evaluated
  (`StateProcessorFactory.buildStateProcessor()`) when player topics or global variables change,
  and the resulting alias map is applied to every emitted player state

### Camera models
- Custom camera projection/unprojection implementations
  (`registerCameraModel({ name, modelBuilder })`)
- Used by Image panel and 3D panel for camera rendering
- Stored in a `CameraModelsMap` keyed by `name`; during a refresh the first registration of a
  name wins (later ones log "already registered, skipping")

## ExtensionCatalogProvider (Zustand store)

`packages/suite-base/src/providers/ExtensionCatalogProvider/ExtensionCatalogProvider.tsx` creates
the store with `createExtensionRegistryStore(loaders, mockMessageConverters)` and calls
`refreshAllExtensions()` on first mount. Components read it with `useExtensionCatalog(selector)`.

### State shape

`ExtensionCatalog` in `packages/suite-base/src/context/ExtensionCatalogContext.ts`:

```typescript
export type ExtensionCatalog = Immutable<{
  // Actions
  downloadExtension: (url: string) => Promise<Uint8Array>;
  installExtensions: (
    namespace: Namespace,
    extensions: ExtensionData[], // { buffer: Uint8Array; file?: File; namespace?: Namespace }
  ) => Promise<InstallExtensionsResult[]>;
  isExtensionInstalled: (extensionId: string) => boolean;
  markExtensionAsInstalled: (extensionId: string) => void;
  mergeState: (info: ExtensionInfo, contributionPoints: ContributionPoints) => void;
  refreshAllExtensions: () => Promise<void>;
  uninstallExtension: (namespace: Namespace, id: string) => Promise<void>;
  unMarkExtensionAsInstalled: (extensionId: string) => void;

  // State
  loadedExtensions: Set<string>;
  installedExtensions: undefined | ExtensionInfo[];
  installedPanels: undefined | Record<string, RegisteredPanel>;
  installedMessageConverters: undefined | InstalledMessageConverter[];
  installedTopicAliasFunctions: undefined | TopicAliasFunctions;
  installedCameraModels: CameraModelsMap;
  panelSettings: undefined | ExtensionSettings;
}>;
```

> ⚠️ There is no `ExtensionCatalogState`, `refreshExtensions()` or
> `installExtension(loader, url)` action: refresh with `refreshAllExtensions()`, fetch a URL with
> `downloadExtension(url)` and pass the bytes to `installExtensions(namespace, extensions)`.
> `installedPanels` is a `Record`, not a `Map`.

### Registration flow (refreshAllExtensions)
```text
refreshAllExtensions() called
  → Only loaders with namespace "local" or type "server" (the org IndexedDB loader is a cache)
  → For each loader (in parallel): getExtensions()
  → For each extension (in parallel): loadSingleExtension() → source string
  → Execute extension code in sandbox (buildContributionPoints())
  → Extension calls activate(context)
  → context.registerPanel() / context.registerMessageConverter() / ...
  → Contributions accumulated + markExtensionAsInstalled(id)
  → One set() replaces installedExtensions / installedPanels / ... (Zustand state updated)
```

An error while loading one extension is logged; that extension stays in `installedExtensions` but
contributes nothing and is not marked as loaded.

### Install flow (installExtensions)
- Throws `No extension loader found for namespace ...` when no loader has that namespace
- Each extension goes through every loader of the namespace, server loaders first
  (`serverLoaderFirst`) so the server-assigned `externalId` can be handed to the IndexedDB cache
- Per loader, `tryInstallSingleLoader()` runs `installExtension()` → `loadExtension()` (by
  `externalId` for the org server loader) → `buildContributionPoints()`
- The first successful loader triggers `mergeState()` + `markExtensionAsInstalled()`; the result
  lists per-loader `loaderResults` and succeeds if any loader succeeded (error
  "Some loaders failed" when partial, "All loaders failed" otherwise)

### Uninstall flow (uninstallExtension)
- Picks one loader: `local` → `"filesystem"` on desktop (`isDesktopApp()`) or `"browser"` on web;
  `org` → `"server"`, called with the `externalId`
- A loader error is only logged; `removeExtensionData()` then removes the extension from
  `installedExtensions` and — unless the same `id` is still installed in the other namespace — its
  panels, message converters, topic alias functions and camera models; finally
  `unMarkExtensionAsInstalled(id)`

## Conflict resolution

Priority order when same contribution exists in multiple sources:
1. Local namespace (user-installed) — highest priority
2. Org namespace (organization-managed)
3. Built-in panels (always lowest priority)

Where the code applies it:
- Message converters: `_.minBy(converters, (conv) => conv.extensionNamespace ?? "unknown")` in
  `packages/suite-base/src/components/PanelExtensionAdapter/messageProcessing.ts` prefers `local`
  over `org`
- Panels: `PanelCatalogProvider` adds extension panels after the built-ins, so an extension panel
  type overrides a built-in one; the same panel key from both namespaces is merged with `_.assign`
  in load order (no namespace check)

## Key files
- `packages/suite-base/src/services/extension/IExtensionLoader.ts`
- `packages/suite-base/src/services/extension/IdbExtensionLoader.ts`
- `packages/suite-base/src/services/extension/IdbExtensionStorage.ts`
- `packages/suite-base/src/services/extension/RemoteExtensionLoader.ts`
- `packages/suite-base/src/services/extension/types.ts` (`ALLOWED_FILES`)
- `packages/suite-base/src/services/extension/utils/` (`decompressFile`, `extractFoxeFileContent`,
  `validatePackageInfo`, `parsePackageName`, `compareVersions`)
- `packages/suite-base/src/services/IExtensionStorage.ts`
- `packages/suite-base/src/api/extensions/ExtensionsAPI.ts`
- `packages/suite-base/src/providers/ExtensionCatalogProvider/ExtensionCatalogProvider.tsx`
  (helpers in `utils.ts`, types in `types.ts`)
- `packages/suite-base/src/context/ExtensionCatalogContext.ts`
- `packages/suite-base/src/providers/helpers/buildContributionPoints.ts`
- `packages/suite-base/src/providers/PanelCatalogProvider.tsx`
- `packages/suite-desktop/src/renderer/services/DesktopExtensionLoader.ts`
- `packages/suite-desktop/src/preload/ExtensionHandler.ts`
- `packages/suite-web/src/WebRoot.tsx` (extension loader setup, web)
- `packages/suite-desktop/src/renderer/Root.tsx` (extension loader setup, desktop)

`packages/suite-base/src/services/IExtensionLoader.ts` and
`packages/suite-base/src/services/IdbExtensionLoader.ts` do not exist: both files live in
`services/extension/`.

## Debugging and common issues

1. Check browser DevTools console for extension load errors
2. IndexedDB inspector shows cached extension data (databases `lichtblick-extensions-org` and
   `lichtblick-extensions-local`; `KEY_WORKSPACE_PREFIX` is empty unless `APP_CONFIG.devWorkspace`
   is set)
3. Extension catalog zustand devtools shows registration state
4. Common issues:
   - missing `main` field (the desktop loader cannot find the entry)
   - entry not at `dist/extension.js` (browser/server loaders throw
     "Extension is corrupted: missing dist/extension.js")
   - incorrect contribution format (contributions declared in `package.json` instead of
     registered in `activate(ctx)`)
   - version string format: `compareVersions()` returns `NaN` when a part is not purely numeric
     (for example `1.0.0-beta`), so the org cache never matches and the extension is downloaded on
     every load

## Related skills

- `lichtblick-panel-extension-api` — the `PanelExtensionContext` API (`initPanel`, `onRender`,
  `subscribe`) that extension panels use, and `PanelExtensionAdapter`
- `lichtblick-player-internals` — `TopicAliasingPlayer`, which applies registered topic alias
  functions
- `lichtblick-electron-internals` — desktop preload bridge and `ExtensionsHandler` behind
  `DesktopExtensionLoader`
- `lichtblick-web-platform` — web bootstrap (`WebRoot.tsx`) that creates the web extension loaders
- `lichtblick-panel-image` and `lichtblick-3d-rendering` — consumers of registered camera models
- `lichtblick-unit-testing` — Jest conventions for testing loaders and the catalog store
