---
name: "layouts-internals"
description: "Lichtblick layout system internals: Layout model (baseline/working/syncInfo, permissions), ILayoutStorage + IdbLayoutStorage schema, local vs remote-<workspace> namespaces, NamespacedLayoutStorage, WriteThroughLayoutCache, mutex-locked LayoutManager, remote sync loop with backoff and computeLayoutSyncOperations, CurrentLayoutProvider selection and panel reducers, default layout loaders. Use when changing layout save/sync/share/favorite behavior or panel-tree actions, or editing packages/suite-base/src/services/LayoutManager/**, providers/CurrentLayoutProvider/** or IdbLayoutStorage.ts."
---

# Layouts Internals Skill

## Architecture

```text
App.tsx            → new IdbLayoutStorage() → LayoutStorageContext
StudioApp.tsx      → new LayoutsAPI(workspace) → RemoteLayoutStorageContext
                     (only if ?workspace= and APP_CONFIG.apiUrl)
    │
    ▼
LayoutManagerProvider (providers/LayoutManagerProvider.tsx)
    ├── new LayoutManager({ local, remote, userProfile, remoteFavorites })
    ├── setOnline() from useNetworkState()
    └── sync loop (remote && online && tab visible) with exponential backoff + jitter
    │
    ▼
LayoutManager (services/LayoutManager/LayoutManager.ts)
    └── MutexLocked(
          NamespacedLayoutStorage(
            WriteThroughLayoutCache(IdbLayoutStorage), "local" | "remote-<workspace>"))
    │
    ▼
CurrentLayoutProvider (providers/CurrentLayoutProvider/index.tsx)
    ├── loadDefaultLayouts(layoutManager, LayoutLoader[])
    ├── initial layout selection, selected layout state
    └── performAction → panelsReducer (reducers.ts) → edited state
    │
    ▼
CurrentLayoutLocalStorageSyncAdapter (components/)
    └── debounced → layoutManager.updateLayout() + localStorage copy
```

## Key Files

| File | Role |
|------|------|
| `packages/suite-base/src/services/ILayoutStorage.ts` | `Layout`, `LayoutPermission`, `LayoutSyncStatus`, `ILayoutStorage`, `layoutIsShared` |
| `packages/suite-base/src/IdbLayoutStorage.ts` | IndexedDB implementation + legacy localStorage migration |
| `packages/suite-base/src/services/ILayoutManager.ts` | `ILayoutManager`, events, favorites |
| `packages/suite-base/src/services/LayoutManager/LayoutManager.ts` | CRUD, sharing rules, `syncWithRemote` |
| `packages/suite-base/src/services/LayoutManager/NamespacedLayoutStorage.ts` | Binds a namespace, runs migration/import once |
| `packages/suite-base/src/services/LayoutManager/WriteThroughLayoutCache.ts` | Per-namespace in-memory cache |
| `packages/suite-base/src/services/LayoutManager/utils/computeLayoutSyncOperations.ts` | Sync diff algorithm |
| `packages/suite-base/src/services/IRemoteLayoutStorage.ts` | Remote contract (`RemoteLayout`) |
| `packages/suite-base/src/api/layouts/LayoutsAPI.ts` | HTTP remote storage |
| `packages/suite-base/src/providers/LayoutManagerProvider.tsx` | Creates `LayoutManager`, sync loop |
| `packages/suite-base/src/providers/CurrentLayoutProvider/index.tsx` | Selected layout state machine |
| `packages/suite-base/src/providers/CurrentLayoutProvider/reducers.ts` | Panel-tree reducer |
| `packages/suite-base/src/providers/CurrentLayoutProvider/loadDefaultLayouts.ts` | Imports loader layouts once |
| `packages/suite-base/src/providers/CurrentLayoutProvider/constants.ts` | `MAX_SUPPORTED_LAYOUT_VERSION`, timeouts, `DEFAULT_LAYOUT` |
| `packages/suite-base/src/context/CurrentLayoutContext/actions.ts` | `LayoutData`, `PanelsActions` payloads |
| `packages/suite-base/src/services/ILayoutLoader.ts` | `LayoutLoader` (`namespace: "local"`, `fetchLayouts()`) |
| `packages/suite-base/src/services/migrateLayout/` | Layout data migrations applied on read |
| `packages/suite-base/src/components/CurrentLayoutLocalStorageSyncAdapter.tsx` | Persists edits |
| `packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts` | Desktop default layouts |

## Layout Data Model

```typescript
type Layout = {
  id: LayoutID;
  externalId?: string;            // only for remote layouts
  name: string;
  from?: string;                  // source file name for loader-provided layouts
  permission: LayoutPermission;   // "CREATOR_WRITE" | "ORG_READ" | "ORG_WRITE"
  baseline: LayoutBaseline;       // last explicit save: { data, savedAt }
  working: LayoutBaseline | undefined; // unsaved edits
  syncInfo: LayoutSyncInfo | undefined; // { status, lastRemoteSavedAt }
  /** @deprecated */ data?: LayoutData;
  /** @deprecated */ state?: LayoutData;
};

type LayoutSyncStatus = "new" | "updated" | "tracked" | "locally-deleted" | "remotely-deleted";
```

`LayoutData` (`context/CurrentLayoutContext/actions.ts`):

```typescript
type LayoutData = {
  configById: SavedProps;             // panel configs keyed by panel id
  layout?: MosaicNode<string>;        // react-mosaic tree
  globalVariables: GlobalVariables;
  playbackConfig: PlaybackConfig;
  userNodes?: UserScripts;
  /** @deprecated renamed to configById */ savedProps?: SavedProps;
  version?: number;                   // > MAX_SUPPORTED_LAYOUT_VERSION (1) → IncompatibleLayoutVersionAlert
};
```

### Permissions
- `CREATOR_WRITE` = personal. `ORG_READ` / `ORG_WRITE` = shared (`layoutIsShared()`;
  `ORG_PERMISSION_PREFIX = "ORG_"`).
- Shared layouts require remote storage **and** being online to create, rename, overwrite or delete
  (otherwise `LayoutManager` throws, e.g. "Cannot share a layout while offline").
- Personal layouts are stored with `syncInfo: undefined` on save/update/overwrite.
- `makePersonalCopy` creates a new `CREATOR_WRITE` copy and discards the source's `working` copy.
- Read/write enforcement for org members is not done client-side in `LayoutManager`.

## ILayoutStorage Interface

Defined in `packages/suite-base/src/services/ILayoutStorage.ts`. **Every** CRUD method takes a
`namespace` argument — there are no sync-time methods like `getLastSyncTime`.

```typescript
export interface ILayoutStorage {
  list(namespace: string): Promise<readonly Layout[]>;
  get(namespace: string, id: LayoutID): Promise<Layout | undefined>;
  put(namespace: string, layout: Layout): Promise<Layout>;
  delete(namespace: string, id: LayoutID): Promise<void>;

  // Optional one-time migration of pre-namespace local layouts
  migrateUnnamespacedLayouts?(namespace: string): Promise<void>;

  // Convert local layouts to personal layouts on login
  importLayouts(params: { fromNamespace: string; toNamespace: string }): Promise<void>;
}
```

## IdbLayoutStorage (IndexedDB Detail)

`packages/suite-base/src/IdbLayoutStorage.ts`:

```typescript
// DB name: `${KEY_WORKSPACE_PREFIX}lichtblick-layouts` (version 1)
// Object store: "layouts"
//   keyPath: ["namespace", "layout.id"]   (composite primary key)
//   index "namespace": keyPath "namespace" (non-unique)

interface LayoutsDB extends DBSchema {
  layouts: {
    key: [namespace: string, id: LayoutID];
    value: { namespace: string; layout: Layout };
    indexes: { namespace: string };
  };
}
```

- `list()` uses `getAllFromIndex("layouts", "namespace", namespace)`
- Every read passes the record through `migrateLayout()` before returning
- The stored value wraps the layout: `{ namespace, layout }` — the primary key reaches into
  `layout.id` via the `"layout.id"` keyPath segment
- `migrateUnnamespacedLayouts()` only migrates the legacy `studio.layouts.*` localStorage entries
- `importLayouts()` moves layouts in one transaction: copies those whose **name** isn't already in
  the target namespace, and deletes **all** source records (name duplicates are dropped)

## Namespaces

| Namespace | When |
|-----------|------|
| `"local"` (`LayoutManager.LOCAL_STORAGE_NAMESPACE`) | No remote storage |
| `` `remote-${workspace}` `` (`REMOTE_STORAGE_NAMESPACE_PREFIX`) | Remote storage present; `"local"` layouts are imported into it on construction |

> There is no `"org"` layout namespace — sharing is expressed through `permission`, not namespace.

## NamespacedLayoutStorage

`packages/suite-base/src/services/LayoutManager/NamespacedLayoutStorage.ts` — wraps an
`ILayoutStorage` and binds a namespace so callers omit it. It is **not** itself an `ILayoutStorage`
(its methods drop the namespace argument). The constructor kicks off an async migration/import:

```typescript
export class NamespacedLayoutStorage {
  #migration: Promise<void>;
  constructor(
    private storage: ILayoutStorage,
    private namespace: string,
    opts: { migrateUnnamespacedLayouts: boolean; importFromNamespace: string | undefined },
  ) {
    // runs migrateUnnamespacedLayouts?() and/or importLayouts() once (errors are logged)
  }

  async list(): Promise<readonly Layout[]>   { await this.#migration; return this.storage.list(this.namespace); }
  async get(id: LayoutID)                     { await this.#migration; return this.storage.get(this.namespace, id); }
  async put(layout: Layout)                   { await this.#migration; return this.storage.put(this.namespace, layout); }
  async delete(id: LayoutID)                  { await this.#migration; return this.storage.delete(this.namespace, id); }
}
```

## WriteThroughLayoutCache

`packages/suite-base/src/services/LayoutManager/WriteThroughLayoutCache.ts` — an `ILayoutStorage`
that calls the underlying `list()` once per namespace (via `LazilyInitialized`) and serves
subsequent reads from an in-memory `Map`, writing through to the inner storage on `put`/`delete`.
Assumes nothing else mutates the underlying storage.

```typescript
export default class WriteThroughLayoutCache implements ILayoutStorage {
  #cacheByNamespace = new Map<string, LazilyInitialized<Map<string, Layout>>>();
  constructor(private storage: ILayoutStorage) {}

  async put(namespace: string, layout: Layout): Promise<Layout> {
    const result = await this.storage.put(namespace, layout);
    (await this.#getOrCreateCache(namespace).get()).set(result.id, result);
    return result;
  }
  // get/list/delete read/write the per-namespace cache map
}
```

## LayoutManager

`packages/suite-base/src/services/LayoutManager/LayoutManager.ts` (implements `ILayoutManager`).

### Mutex Pattern
All local storage access is wrapped in a `MutexLocked` (from `@lichtblick/den/async`) so multi-step
operations are atomic. A single in-flight sync is tracked by `currentSync?: Promise<void>`
(concurrent `syncWithRemote` calls await the existing one).

```typescript
class LayoutManager {
  private local: MutexLocked<NamespacedLayoutStorage>;
  private currentSync?: Promise<void>;

  async getLayouts(): Promise<readonly Layout[]> {
    return await this.local.runExclusive(async (local) => await local.list());
  }
}
```

### Operations
| Method | Personal layout | Shared layout |
|--------|-----------------|---------------|
| `saveNewLayout` | `put` with new uuid, `syncInfo: undefined` | `remote.saveNewLayout` then cache as `tracked` |
| `updateLayout({ id, name?, data? })` | sets `working` (or `undefined` if equal to baseline via `isLayoutEqual`) | rename goes straight to the server (`updateOrFetchLayout`) |
| `overwriteLayout` | `working` → `baseline` | uploads, then `tracked` |
| `revertLayout` | drops `working` (emits `"revert"`) | same |
| `deleteLayout` | deletes; with remote marks `locally-deleted` | `remote.deleteLayout(externalId)` unless already `remotely-deleted` |
| `makePersonalCopy` | new `CREATOR_WRITE` copy | same |

Mutating methods are decorated with `@emitBusyStatus`. Events (`ILayoutManager.ts`): `change`
(`{ type: "change" | "revert" | "delete" }`), `busychange`, `onlinechange`, `errorchange`,
`favoriteschange`.

## Remote Sync

### Sync Loop (`LayoutManagerProvider.tsx`)
Runs only when remote storage exists, the browser is online (`useNetworkState`) and the document is
visible. Constants: `SYNC_INTERVAL_BASE_MS = 30_000`, `SYNC_INTERVAL_MAX_MS = 3 * 60_000`.

```text
loop until aborted:
  try   layoutManager.syncWithRemote(signal); failures = 0
  catch failures++
  wait  Math.random() * min(MAX, BASE * 2 ** failures)   // "full jitter" backoff
```

> ⚠️ The backoff lives in the provider, **not** in `LayoutManager`.

### `syncWithRemote` → `syncWithRemoteImpl`
1. Return early if no remote or offline.
2. In parallel: `local.list()` (under mutex) and `remote.getLayouts()`.
3. `computeLayoutSyncOperations(local, remote)`; partition by `op.local`.
4. Run local ops (one mutex section) and remote ops (server calls, then local cleanups) in parallel;
   both check `abortSignal`.

### computeLayoutSyncOperations()

`packages/suite-base/src/services/LayoutManager/utils/computeLayoutSyncOperations.ts`:

```typescript
export type SyncOperation =
  | { local: true;  type: "add-to-cache";   remoteLayout: RemoteLayout }
  | { local: true;  type: "delete-local";   localLayout: Layout }
  | { local: true;  type: "mark-deleted";   localLayout: Layout }
  | { local: false; type: "delete-remote";  localLayout: Layout }
  | { local: false; type: "upload-new";     localLayout: Layout }
  | { local: false; type: "upload-updated"; localLayout: Layout }
  | {
      local: true;
      type: "update-baseline";
      localLayout: Layout & { syncInfo: NonNullable<Layout["syncInfo"]> };
      remoteLayout: RemoteLayout;
    };
```

> ⚠️ There is no `"upload" | "download" | "conflict"` union, no `"conflict"`/`"synced"` status, and
> no `layoutId` field. Operations are keyed by `localLayout` / `remoteLayout`.

Decision table (by local `syncInfo.status`):

| Local status | Remote exists | Remote missing |
|--------------|---------------|----------------|
| `undefined` / `new` | `upload-new` (skipped + warn if shared) | nothing (shared → warn) |
| `updated` | `upload-updated` | personal → `delete-local`; shared → `mark-deleted` |
| `tracked` | `update-baseline` if `lastRemoteSavedAt !== remote.savedAt` (ignored if remote has no `savedAt`) | `delete-local` if no `working` or personal; else `mark-deleted` |
| `locally-deleted` | `delete-remote` | `delete-local` |
| `remotely-deleted` | warn only | `delete-local` if no `working` |

Remote-only layouts → `add-to-cache` (shared ones cached as `tracked`). `update-baseline` replaces
`baseline` but **keeps the local `working` copy** — remote changes never discard unsaved edits, and
there is no merge/conflict UI.

## CurrentLayoutProvider

`packages/suite-base/src/providers/CurrentLayoutProvider/index.tsx`.

### Initial Selection (on mount)
1. Skip if the URL already has `layoutId` (URL state wins).
2. `loadDefaultLayouts(layoutManager, loaders)` — saves loader layouts whose `from` is not already
   present, as `CREATOR_WRITE`.
3. Wait while `layoutManager.isBusy()` (poll `BUSY_POLLING_INTERVAL_MS`, give up after `BUSY_POLLING_TIMEOUT_MS`).
4. `appParameters.defaultLayout` (`?layout=` on web): pick by name, preferring `ORG_*` layouts; not
   saved to the user profile. Warn via snackbar if not found.
5. Favorite layout (`loadFavorites()` raced against `FAVORITES_TIMEOUT_MS`).
6. `currentLayoutId` from the user profile.
7. Otherwise first layout by name (org layouts preferred), else save and select `DEFAULT_LAYOUT`.

### Actions
`performAction(action)` ignores actions while loading, runs `panelsReducer`, and drops no-op
results (`_.isEqual` → `log.warn`). It sets `selectedLayout.edited = true` and prunes
`sharedPanelState` for panel types no longer in `configById`. Of the `LayoutManager` `change`
events, the provider only reacts to `"revert"` (reloads the selected layout's data) and `"delete"`
(selects the first remaining layout if the selected one was deleted).

### Persistence
`CurrentLayoutLocalStorageSyncAdapter` (mounted by `SyncAdapters` unless the app supplies its own
`syncAdapters`) debounces layout data (`250 ms`, `maxWait 500 ms`), writes it to
`localStorage[LOCAL_STORAGE_STUDIO_LAYOUT_KEY]` and calls `layoutManager.updateLayout({ id, data })`
(which updates `working`; an explicit save calls `overwriteLayout`).

## CurrentLayoutProvider Reducers

`packages/suite-base/src/providers/CurrentLayoutProvider/reducers.ts`. The actual action `type`
values handled are:

`CHANGE_PANEL_LAYOUT`, `SAVE_PANEL_CONFIGS`, `SAVE_FULL_PANEL_CONFIG`, `CREATE_TAB_PANEL`,
`OVERWRITE_GLOBAL_DATA`, `SET_GLOBAL_DATA`, `SET_USER_NODES`, `SET_PLAYBACK_CONFIG`, `CLOSE_PANEL`,
`SPLIT_PANEL`, `SWAP_PANEL`, `MOVE_TAB`, `ADD_PANEL`, `DROP_PANEL`, `START_DRAG`, `END_DRAG`.

> ⚠️ There are no `REMOVE_PANEL`, `MOVE_PANEL`, `UPDATE_PANEL_CONFIG` or `SET_SELECTED_LAYOUT`
> actions. Panel removal is `CLOSE_PANEL`; config writes go through `SAVE_PANEL_CONFIGS` /
> `SAVE_FULL_PANEL_CONFIG`; layout selection is `setSelectedLayoutId` in the provider.

### Panel Tree Operations (examples)

The tree is a `react-mosaic-component` `MosaicNode<string>` (leaf = panel id; parent =
`{ direction, first, second, splitPercentage? }`), edited with `updateTree` / `createRemoveUpdate`.

**ADD_PANEL** — add a new leaf (into a Tab panel when `tabId` is given).

**CLOSE_PANEL** — `createRemoveUpdate(root, path)` removes the leaf; the sibling takes the parent's place.

**SPLIT_PANEL** — replace the leaf at `path` with `{ first: id, second: newId, direction }` (also
inside Tab panels) and copy the config to `newId`.

### Config Update Pattern (SAVE_PANEL_CONFIGS)
```typescript
case "SAVE_PANEL_CONFIGS":
  // merges each { id, config, override?, defaultConfig? } entry into configById
  // (override: true replaces the existing config instead of merging)
```

## Layout Loaders

`LayoutLoader` (`services/ILayoutLoader.ts`): `{ namespace: "local"; fetchLayouts(): Promise<LayoutInfo[]> }`.

`DesktopLayoutLoader` (`packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts`) calls
`desktopBridge.fetchLayouts()`, which reads every `*.json` in `~/.lichtblick-suite/layouts`
(`packages/suite-desktop/src/preload/layouts.ts`), and maps each to
`{ from: fileName, name: fileName without ".json", data }`. It does **not** use `storageBridge`.
Web has no layout loader; it uses `?layout=` and the injected `LICHTBLICK_SUITE_DEFAULT_LAYOUT`
(`providers/CurrentLayoutProvider/defaultLayout.ts`).

## Common Issues

1. **Shared layout errors offline**: create/rename/overwrite/delete of `ORG_*` layouts throw without remote storage or while offline
2. **Stale cache**: `WriteThroughLayoutCache` lists the store only once per namespace — writes that bypass `LayoutManager` are invisible until reload
3. **Duplicate defaults**: `loadDefaultLayouts` dedups by `from` (file name); renaming a file imports it again
4. **Lost local layouts on login**: `importLayouts` drops source layouts whose name already exists in the remote namespace
5. **Incompatible version**: `data.version > MAX_SUPPORTED_LAYOUT_VERSION` shows `IncompatibleLayoutVersionAlert` instead of loading
6. **No-op actions**: reducer results equal to the old data are discarded with a warning — check the reducer if an edit "does nothing"
