---
name: lichtblick-layouts-internals
description: "Use when working on layout storage, sync or the current-layout state in the Lichtblick monorepo: `ILayoutStorage`, `IdbLayoutStorage`, `NamespacedLayoutStorage`, `WriteThroughLayoutCache`, `LayoutManager`/`LayoutManagerProvider` sync, `computeLayoutSyncOperations`, `CurrentLayoutProvider` state and reducers, layout permissions (`packages/suite-base/src/services/LayoutManager/`, `providers/CurrentLayoutProvider/`). Covers the IndexedDB schema, namespaces, remote sync, conflicts and backoff."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Layouts internals

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

How panel layouts are stored, synced and managed across devices: the storage stack, the
`LayoutManager` sync orchestrator, the current-layout state and its reducers, and permissions.

## Architecture

```text
CurrentLayoutProvider (React context + state)
    │
    ├── Current layout state & reducers (panelsReducer)
    ├── Selected layout tracking (LayoutState.selectedLayout)
    └── Panel config persistence via CurrentLayoutSyncAdapter (debounced updateLayout)
    │
    ▼
LayoutManager (orchestrator)
    │
    ├── Mutex-locked operations (MutexLocked)
    ├── Local + remote sync coordination (syncWithRemote)
    └── Exponential backoff retry — lives in LayoutManagerProvider, not in LayoutManager
    │
    ▼
ILayoutStorage implementations (local storage stack)
    │
    ├── NamespacedLayoutStorage (namespace isolation; wraps the stack, not an ILayoutStorage)
    ├── WriteThroughLayoutCache (performance cache)
    └── IdbLayoutStorage (IndexedDB — primary store)
    │
    ▼
Remote Sync (optional, IRemoteLayoutStorage)
    │
    ├── computeLayoutSyncOperations() (local vs remote diff)
    └── API calls (fetch/push changes)
```

`LayoutManager` composes the stack in its constructor:
`new MutexLocked(new NamespacedLayoutStorage(new WriteThroughLayoutCache(local), namespace, opts))`,
where `local` is the `IdbLayoutStorage` provided through `LayoutStorageContext` (`App.tsx`,
`StudioApp.tsx`).

## Core components

Paths are relative to `packages/suite-base/src/`.

| File | Role |
|------|------|
| `providers/CurrentLayoutProvider/index.tsx` | React context for active layout state (there is no `CurrentLayoutProvider.tsx`) |
| `providers/CurrentLayoutProvider/reducers.ts` | `panelsReducer` for panel and tree actions |
| `components/CurrentLayoutSyncAdapter.tsx` | Writes edited layouts to `LayoutManager` |
| `services/LayoutManager/LayoutManager.ts` | Sync orchestration with mutex |
| `providers/LayoutManagerProvider.tsx` | Creates `LayoutManager`, tracks online state, sync loop with backoff |
| `services/ILayoutStorage.ts` | Storage interface contract and `Layout` types |
| `IdbLayoutStorage.ts` | IndexedDB-backed implementation |
| `services/LayoutManager/NamespacedLayoutStorage.ts` | Scopes operations to a namespace |
| `services/LayoutManager/WriteThroughLayoutCache.ts` | In-memory cache layer |
| `services/LayoutManager/utils/computeLayoutSyncOperations.ts` | Sync operation computation |
| `services/LayoutManager/utils/updateOrFetchLayouts.ts` | Remote update with conflict fallback |

## Layout data model

`packages/suite-base/src/services/ILayoutStorage.ts`:

```typescript
export type LayoutPermission = "CREATOR_WRITE" | "ORG_READ" | "ORG_WRITE";

export type LayoutSyncStatus =
  | "new"               // not tracked on the server yet (e.g. makePersonalCopy())
  | "updated"           // local changes pending upload (upload-updated)
  | "tracked"           // Matches a remote version (lastRemoteSavedAt)
  | "locally-deleted"   // Marked for remote deletion (delete-remote)
  | "remotely-deleted"; // gone from the server, kept while a working copy exists

export type LayoutBaseline = {
  data: LayoutData;
  savedAt: ISO8601Timestamp | undefined;
};

export type LayoutSyncInfo = {
  status: LayoutSyncStatus;
  lastRemoteSavedAt: ISO8601Timestamp | undefined;
};

export type Layout = {
  id: LayoutID;                         // UUID (uuidv4)
  externalId?: string;                  // Only for remote
  name: string;                         // Human-readable name
  from?: string;                        // file name of a layout imported by a LayoutLoader
  permission: LayoutPermission;
  baseline: LayoutBaseline;             // last explicitly saved version
  working: LayoutBaseline | undefined;  // unsaved edits since the last explicit save
  syncInfo: LayoutSyncInfo | undefined; // remote status
  data?: LayoutData;                    // @deprecated, migrated to working/baseline
  state?: LayoutData;                   // @deprecated, migrated to working/baseline
};
```

> ⚠️ There is no top-level `savedAt` or `syncStatus`: timestamps live in `baseline` / `working`
> and the status in `syncInfo.status`, which is only
> `"new" | "updated" | "tracked" | "locally-deleted" | "remotely-deleted"` — there is no `synced`,
> `locally-modified`, `remotely-modified`, `conflict` or `deleted` status.

Helpers in the same file: `layoutPermissionIsShared()` / `layoutIsShared()` (any permission other
than `CREATOR_WRITE`) and `layoutAppearsDeleted()` (`locally-deleted`, or `remotely-deleted`
without a `working` copy); `LayoutManager.getLayouts()` hides layouts that appear deleted.

### Layout data (panel tree)

`packages/suite-base/src/context/CurrentLayoutContext/actions.ts`:

```typescript
export type LayoutData = {
  configById: SavedProps;           // { [panelId: string]: PanelConfig }
  layout?: MosaicNode<string>;      // tree root (react-mosaic-component)
  globalVariables: GlobalVariables;
  playbackConfig: PlaybackConfig;
  userNodes?: UserScripts;
  savedProps?: SavedProps;          // @deprecated, renamed to configById
  version?: number;                 // keeps older, incompatible versions from loading the layout
};

// react-mosaic-component
type MosaicNode<T> =
  | T // Leaf: panel ID
  | { direction: "row" | "column"; first: MosaicNode<T>; second: MosaicNode<T>; splitPercentage?: number };
```

The tree is binary (`first` / `second`; an unset `splitPercentage` renders as 50), not a
`PanelNode` with a `children` / `sizes` list. `PanelConfig` is `{ [key: string]: unknown }`.
`CurrentLayoutProvider` refuses a layout whose `version` is greater than
`MAX_SUPPORTED_LAYOUT_VERSION` (`1`, in `providers/CurrentLayoutProvider/constants.ts`) and shows
`IncompatibleLayoutVersionAlert`.

## ILayoutStorage interface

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

## IdbLayoutStorage (IndexedDB)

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

- Key: composite `[namespace, layoutId]`; the database is not named `"layouts"` (only the object
  store is) and the index is `"namespace"`, not `"by-namespace"`
- `list()` uses `getAllFromIndex("layouts", "namespace", namespace)` for efficient listing
- Every read passes the record through `migrateLayout()` before returning
- The stored value wraps the layout: `{ namespace, layout }` — the primary key reaches into
  `layout.id` via the `"layout.id"` keyPath segment
- `importLayouts()` copies each layout of `fromNamespace` into `toNamespace` unless one with the
  same name already exists there, and deletes every source record, in one `readwrite` transaction
- `migrateUnnamespacedLayouts()` moves legacy `localStorage` layouts (keys prefixed
  `studio.layouts.`) into IndexedDB

## Namespaces

- `"local"` (`LayoutManager.LOCAL_STORAGE_NAMESPACE`) — user's personal layouts when no remote
  storage is configured (never synced)
- `"remote-<workspace>"` (`REMOTE_STORAGE_NAMESPACE_PREFIX` + `remote.workspace`) — used when an
  `IRemoteLayoutStorage` exists; layouts still in `"local"` are moved into it when the
  `LayoutManager` is created (`importFromNamespace`) and become the user's cloud personal layouts
- Personal and organization shared layouts of a workspace live in the same namespace and differ
  only by `permission`; there is no `"org"` layout namespace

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
    // runs migrateUnnamespacedLayouts?() and/or importLayouts() once
  }

  async list(): Promise<readonly Layout[]>   { await this.#migration; return this.storage.list(this.namespace); }
  async get(id: LayoutID)                     { await this.#migration; return this.storage.get(this.namespace, id); }
  async put(layout: Layout)                   { await this.#migration; return this.storage.put(this.namespace, layout); }
  async delete(id: LayoutID)                  { await this.#migration; return this.storage.delete(this.namespace, id); }
}
```

Migration and import errors are logged, not thrown.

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

- Reads: return from memory (no IndexedDB round-trip after the first `list()`)
- Writes: the inner storage (IndexedDB) is awaited first, then the memory map is updated
- Invalidation: none — the cache is never refreshed from IDB; sync results are written through it

## LayoutManager (sync orchestrator)

`packages/suite-base/src/services/LayoutManager/LayoutManager.ts` (implements `ILayoutManager`
from `packages/suite-base/src/services/ILayoutManager.ts`).

### Mutex pattern
All local storage access is wrapped in a `MutexLocked` (from `@lichtblick/den/async`) so multi-step
operations are atomic. A single in-flight sync is tracked by `currentSync?: Promise<void>`.

```typescript
class LayoutManager {
  private local: MutexLocked<NamespacedLayoutStorage>;
  private currentSync?: Promise<void>;

  async getLayouts(): Promise<readonly Layout[]> {
    return await this.local.runExclusive(async (local) => await local.list());
  }
}
```

### Working copy and baseline
- `updateLayout({ id, name?, data? })` stores edits as `working` (cleared when
  `isLayoutEqual(baseline.data, data)`); renaming a shared layout goes directly to the server
- `overwriteLayout({ id })` is the explicit save: `working` becomes the new `baseline` (for shared
  layouts through `updateOrFetchLayout()`, online only)
- `revertLayout({ id })` drops `working`
- `getLayout(id)` reads the local copy; if missing and online it fetches the remote layout and
  caches it

### Sync loop (syncWithRemote)
```text
1. Prevent concurrent syncs: if one is in flight (currentSync), await it and return
2. Return unless remote storage exists and isOnline
3. Fetch in parallel: local.list() and remote.getLayouts() (full list, no If-Modified-Since)
4. Stop if the AbortSignal was aborted
5. Compute sync operations: computeLayoutSyncOperations(localLayouts, remoteLayouts)
6. Execute operations in parallel, partitioned by `local`:
   performLocalSyncOperations()  — one runExclusive for all local ops
   performRemoteSyncOperations() — server calls, then local cleanups in one runExclusive
7. Emit "change" and clear the error, or setError(error) and rethrow
8. Schedule the next sync: done by LayoutManagerProvider, not here
```

There is no "Acquire mutex … Release mutex" around the whole sync: each `runExclusive` call holds
the lock only for its own storage access.

### Scheduling and exponential backoff (LayoutManagerProvider)

> ⚠️ `LayoutManager` does **not** implement exponential backoff / jitter / `#baseInterval` /
> `#maxInterval`. Sync scheduling (and any retry/online-trigger behavior) lives in the provider
> layer, not in `LayoutManager`. Do not assume a built-in backoff timer here.

`packages/suite-base/src/providers/LayoutManagerProvider.tsx` runs the loop:

- Enabled only while `remoteLayoutStorage != undefined && online && visibilityState === "visible"`
  (`useNetworkState`, `useVisibilityState`); `online` is also pushed via `layoutManager.setOnline()`
- Base interval: 30 seconds (`SYNC_INTERVAL_BASE_MS = 30_000`)
- Max interval: 3 minutes (`SYNC_INTERVAL_MAX_MS = 3 * 60_000`)
- Wait = `Math.random() * Math.min(SYNC_INTERVAL_MAX_MS, SYNC_INTERVAL_BASE_MS * 2 ** failures)`:
  full jitter between 0 and the capped interval (not ±15%)
- `failures` resets to 0 after a successful sync (not on user actions such as save/create/delete);
  effect cleanup aborts the loop through an `AbortController`

## computeLayoutSyncOperations()

`packages/suite-base/src/services/LayoutManager/utils/computeLayoutSyncOperations.ts`. The real
`SyncOperation` is a tagged union carrying a `local` boolean and the operation `type`:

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

> ⚠️ There is no `"upload" | "download" | "conflict"` union, no `layoutId` field, and no
> `syncStatus`/`baseline.savedAt` comparison. Operations are keyed by `localLayout` /
> `remoteLayout`, and the `local` flag indicates whether the op mutates local (cache) or remote
> storage.

The function iterates local layouts (matching against a `remoteLayoutsById` map) and then any
remaining remote-only layouts, pushing the appropriate operation for each:

| Local `syncInfo.status` | Layout also on remote | Layout missing on remote |
|-------------------------|-----------------------|--------------------------|
| `undefined` / `"new"` | `upload-new` (shared: warning only) | nothing (shared: warning) |
| `"updated"` | `upload-updated` | personal: `delete-local`; shared: `mark-deleted` |
| `"tracked"` | `update-baseline` when `lastRemoteSavedAt !== remote.savedAt` (skipped if the remote has no `savedAt`) | `delete-local`, or `mark-deleted` for a shared layout with a `working` copy |
| `"locally-deleted"` | `delete-remote` | `delete-local` |
| `"remotely-deleted"` | nothing (warning) | `delete-local` when there is no `working` copy |
| (remote only) | `add-to-cache` | — |

Applying them in `LayoutManager`: `add-to-cache` stores the remote layout as `baseline` (status
`tracked` if shared); `update-baseline` replaces `baseline`, `name` and `permission` from the
remote but keeps the local `working`; `mark-deleted` sets `remotely-deleted`; `upload-new` /
`upload-updated` mark the layout `tracked` with the server's `savedAt`; `delete-remote` deletes on
the server (by `externalId`) and then locally.

### Conflicts

There is no conflict status that the user resolves and no merge. `updateOrFetchLayout()`
(`services/LayoutManager/utils/updateOrFetchLayouts.ts`) calls `remote.updateLayout()`; when the
server answers `{ status: "conflict" }` it fetches the server copy and returns it ("Layout update
rejected, using server version") — the server wins. During sync, `update-baseline` puts a newer
remote baseline under the user's unsaved `working` copy.

## CurrentLayoutProvider (state machine)

`packages/suite-base/src/providers/CurrentLayoutProvider/index.tsx` manages the active layout in
`LayoutState.selectedLayout`:

```text
undefined
  → { id, loading: true, data: undefined }            setSelectedLayoutId(id) → layoutManager.getLayout(id)
  → { id, loading: false, data: working ?? baseline data, name }
  → { id, data: newData, name, edited: true }          after performAction(action)
```

- Selecting a layout is not a reducer action (there is no `SET_SELECTED_LAYOUT`):
  `setSelectedLayoutId()` loads it and saves `currentLayoutId` to the user profile (unless called
  with `saveToProfile: false`)
- `performAction(action)` runs `panelsReducer(oldData, action)`; it is ignored while loading, a
  result equal to the old data (`_.isEqual`) is dropped, and `sharedPanelState` of panel types no
  longer in the layout is discarded
- `CurrentLayoutSyncAdapter` (`packages/suite-base/src/components/CurrentLayoutSyncAdapter.tsx`)
  collects `edited` layouts and calls `layoutManager.updateLayout()` debounced by
  `SAVE_INTERVAL_MS` (1000 ms)

### Reducers

`packages/suite-base/src/providers/CurrentLayoutProvider/reducers.ts`. Actions are typed as
`PanelsActions` in `context/CurrentLayoutContext/actions.ts` (there is no `LayoutAction` type). The
actual action `type` values handled are:

`CHANGE_PANEL_LAYOUT`, `SAVE_PANEL_CONFIGS`, `SAVE_FULL_PANEL_CONFIG`, `CREATE_TAB_PANEL`,
`OVERWRITE_GLOBAL_DATA`, `SET_GLOBAL_DATA`, `SET_USER_NODES`, `SET_PLAYBACK_CONFIG`, `CLOSE_PANEL`,
`SPLIT_PANEL`, `SWAP_PANEL`, `MOVE_TAB`, `ADD_PANEL`, `DROP_PANEL`, `START_DRAG`, `END_DRAG`.

> ⚠️ There are no `REMOVE_PANEL`, `MOVE_PANEL`, or `UPDATE_PANEL_CONFIG` actions. Panel removal is
> `CLOSE_PANEL`; config writes go through `SAVE_PANEL_CONFIGS` / `SAVE_FULL_PANEL_CONFIG`.

### Panel tree operations (examples)

**ADD_PANEL** — wrap the current root (or the active tab's layout) as
`{ direction: "row", first: newId, second: layout }`, or make the panel the root when the layout is
empty; its `config` (if given) is saved with it.

**CLOSE_PANEL** — remove leaf → if parent collapses to a single child, hoist it (react-mosaic
`createRemoveUpdate`); closing the only panel clears the layout.

**SPLIT_PANEL**:
```text
Replace leaf with { direction, first: existingLeaf, second: newLeaf }
(no splitPercentage is set, so react-mosaic splits 50/50)
```

**SWAP_PANEL** — replace a leaf (`originalId`) with a new panel of `type` and `config`.

**DROP_PANEL** — insert a new panel (`newPanelType`) next to `destinationPath` at a drop
`position` (`"top" | "bottom" | "left" | "right"`, default `"left"`).

**CHANGE_PANEL_LAYOUT** — replaces `layout` and, unless `trimConfigById: false`, drops
`configById` entries of panels no longer in the tree.

### Config update pattern (SAVE_PANEL_CONFIGS)
```typescript
case "SAVE_PANEL_CONFIGS":
  // payload.configs: { id, config: PanelConfig, defaultConfig?, override? }[]
  // merges { ...defaultConfig, ...oldConfig, ...config } into configById
  // (optionally override: true replaces the config); unchanged configs keep the same object
```

`SAVE_FULL_PANEL_CONFIG` applies a `perPanelFunc` to the config of every panel of `panelType`.

## Permissions & access control

| Permission | Meaning | Creator | Org Members |
|-----------|---------|---------|-------------|
| CREATOR_WRITE | Only creator can edit | Read/Write | — |
| ORG_READ | Organization can read | Read/Write | Read |
| ORG_WRITE | Organization can edit | Read/Write | Read/Write |

- Default new layout: `CREATOR_WRITE` (`DEFAULT_LAYOUT`, layouts from a `LayoutLoader`,
  `makePersonalCopy()`)
- Shared (`ORG_*`) layouts need remote storage (`supportsSharing`), and creating, renaming,
  saving or deleting one fails while offline
- No API changes the permission of an existing layout: the layout browser's share action saves a
  copy with `ORG_WRITE` via `saveNewLayout()`, and `makePersonalCopy()` creates a new
  `CREATOR_WRITE` layout. A shared layout is therefore never demoted in place (prevents data loss)

## DesktopLayoutLoader

`packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts` — `namespace = "local"`.
It implements `LayoutLoader` (`packages/suite-base/src/services/ILayoutLoader.ts`:
`namespace: "local"`, `fetchLayouts()`), not `ILayoutStorage`, and does not use the
`storageBridge`: `fetchLayouts()` calls `desktopBridge.fetchLayouts()` (the preload reads the
`*.json` files in `~/.lichtblick-suite/layouts`) and maps each file to
`{ from, name: from without ".json", data: layoutJson }`.

`CurrentLayoutProvider` receives the loaders as its `loaders` prop, and `loadDefaultLayouts()`
saves every fetched layout whose `from` is not already present as a new `CREATOR_WRITE` layout.

## Key files

The files in "Core components" above, plus:
- `packages/suite-base/src/providers/CurrentLayoutProvider/` (`constants.ts`,
  `loadDefaultLayouts.ts`)
- `packages/suite-base/src/context/CurrentLayoutContext/actions.ts`
- `packages/suite-base/src/services/ILayoutManager.ts`
- `packages/suite-base/src/services/IRemoteLayoutStorage.ts`
- `packages/suite-base/src/services/ILayoutLoader.ts`
- `packages/suite-base/src/services/LayoutManager/`
- `packages/suite-desktop/src/renderer/services/DesktopLayoutLoader.ts`

## Common issues

1. **Sync conflicts**: User edits while offline → both sides changed → there is no manual
   resolution step: if the server rejects a save as a conflict, `overwriteLayout()` stores the
   server version as `baseline` and clears `working`, so the local edits are lost
2. **Mutex deadlock**: `runExclusive` (async-mutex) releases the lock when the body throws, but a
   body that never settles blocks every later storage access. The only timeout is at startup:
   `CurrentLayoutProvider` waits for `layoutManager.isBusy()` at most `BUSY_POLLING_TIMEOUT_MS`
   (5000 ms) and then continues anyway
3. **IndexedDB quota**: Large layouts with many panels → check quota before save
4. **Baseline drift**: If baseline gets corrupted, sync does not detect it (there is no conflict
   status; only `syncInfo.lastRemoteSavedAt` is compared) → reset baseline

## Related skills

- `lichtblick-panel-extension-api` — how panels read and save the configs stored in `configById`
- `lichtblick-panel-user-scripts` — user scripts persisted as `userNodes` in the layout data
- `lichtblick-electron-internals` — desktop preload bridge behind `DesktopLayoutLoader`
- `lichtblick-unit-testing` — Jest conventions for `LayoutManager`, reducer and sync tests
