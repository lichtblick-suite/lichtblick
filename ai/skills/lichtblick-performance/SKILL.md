---
name: lichtblick-performance
description: "Use when writing hot-path code or diagnosing performance in the Lichtblick monorepo: dropped frames during playback, avoidable React re-renders, render-state reference stability, allocations in render loops or player tick(), main-thread work to move to Web Workers (Comlink.transfer), memory leaks and GC pressure, cache budgets, 3D or Plot rendering cost. Contains the coding rules for all TS/TSX code plus the profiling workflow, common bottlenecks and optimization patterns."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Lichtblick performance

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

## Coding rules

These rules apply to ALL TypeScript and TSX code in the Lichtblick monorepo. Violations cause
measurable frame drops, memory pressure, or delayed startup.

### Allocation rules

- Never allocate inside render loops, `requestAnimationFrame`, or `tick()` callbacks
- Reuse typed arrays and buffers — prefer `.set()` over creating new instances
- Prefer `for` loops over `.map()` / `.filter()` / `.reduce()` in hot paths (avoids intermediate
  allocations)
- Avoid lodash chains and per-element iteratees (`_.chain`, `_.map`, `_.filter`, `_.cloneDeep`) in
  hot paths — native loops avoid the extra function-call and allocation overhead; reserve lodash for
  non-critical code (e.g., `memoize` for settings).
- Use object pools for frequently created/destroyed objects (e.g., `THREE.Vector3`)

### React performance

#### Memoization strategy

- Memoize expensive computations with `useMemo` — include correct dependency arrays
- Use `useCallback` for event handlers passed as props to memoized child components
- Avoid inline object/array literals in JSX props (creates new reference every render)
- Prefer `React.memo()` for pure presentational components receiving complex props that render
  frequently
- Do NOT over-memoize — small, fast-rendering components don't need `React.memo()`; the comparison
  overhead may exceed the render cost
- Profile first: use React DevTools Profiler to confirm a component re-renders expensively before
  adding memoization

#### Re-render prevention

- Never call `setState` unconditionally inside `useEffect` — causes double render
- Avoid anonymous functions in JSX when passing to memoized children (breaks reference equality)
- Move utility/pure functions outside the component body — prevents recreation on every render
- Use `useTransition` for non-urgent updates (e.g., filtering large datasets) to keep the UI
  responsive
- Use `useDeferredValue` to defer expensive derived computations without blocking user input

#### Context optimization

- Split React Context into small, domain-specific contexts — a single context update re-renders ALL
  consumers
- Keep frequently-changing state (e.g., playback position) in zustand stores with selectors, not in
  Context
- Context is appropriate for static/rarely-changing values: theme, locale, feature flags
- Use custom hooks with selectors to read only needed values from a context

#### List & virtualization

- Virtualize large lists (>50 items) — render only visible items plus a buffer
- Use stable, unique `key` props (never array index for dynamic/reorderable lists)
- Memoize list item components with `React.memo` when items receive complex props
- Cache filtered/sorted arrays with `useMemo` to avoid recomputation on every render

#### Code splitting & lazy loading

- Use `React.lazy()` + `Suspense` for heavy panels and rarely-used views
- Lazy-load 3rd-party integrations (chart libraries, editors, maps) on demand
- Route-level code splitting is handled by webpack — keep panel entry points dynamic-importable

#### State colocation

- Keep state as close as possible to where it's used — avoid lifting state unnecessarily
- Local component state that only affects one subtree should NOT live in a global store
- When multiple sibling components need the same state, lift to the nearest common parent only

### Worker & async patterns

- Offload CPU-intensive work (>16ms) to Web Workers
- Use `Comlink.transfer()` for large `ArrayBuffer`/`TypedArray` to avoid copying
- Batch state updates — avoid emitting state on every single message
- Debounce high-frequency emitters (use `requestAnimationFrame` or explicit intervals)

### Memory management

- Release references to large buffers when no longer needed
- Use `FinalizationRegistry` for cleanup of Worker proxies (see `ComlinkWrap`)
- Watch for subscription leaks — always unsubscribe in cleanup/dispose
- Avoid retaining full message history when only latest value is needed

### Data structures

- Use `Map` / `Set` over plain objects for dynamic keys (better GC, O(1) ops)
- Prefer `TypedArray` for numeric data (compact, no boxing)
- Use structural sharing (immutable updates) in state stores to enable reference-equality checks

### Measurement

- Profile with Chrome DevTools Performance tab before and after changes
- Use React DevTools Profiler to identify components with high render frequency or cost
- Watch for GC pressure spikes in the Memory panel
- Validate with `performance.now()` for timing-critical paths
- Check bundle impact with `yarn build:packages` — avoid unnecessary imports
- Measure before you optimize: if profiling shows no measurable issue, don't add complexity

## Profiling workflow

### Chrome DevTools

1. **Performance tab**: Record during playback, look for long tasks (>50ms)
2. **Memory tab**: Take heap snapshots before/after operations, check for leaks
3. **Performance Monitor**: Watch JS heap size, DOM nodes, layouts/sec in real-time
4. **Layers panel**: Identify unnecessary compositing layers (GPU memory)

### Key metrics

- **Frame budget**: 16.6ms at 60fps — anything longer causes jank
- **Tick budget**: IterablePlayer caps at 300ms per tick
- **GC pressure**: Frequent minor GCs indicate excessive allocation
- **Transfer size**: Transferable objects (ArrayBuffer) should use zero-copy transfer

## Common bottlenecks

### 1. Message processing (Player → Pipeline)

- **Symptom**: Dropped frames during high-rate playback
- **Cause**: Too many messages per tick, deserialization cost
- **Fix**: Batch processing, Worker-based deserialization, subscription filtering

### 2. Render state building (Pipeline → Panel)

- **Symptom**: All panels re-render even when their data hasn't changed
- **Cause**: Missing memoization in `renderState.ts`, non-stable references
- **Fix**: Ensure `buildRenderState` returns same reference when data unchanged

### 3. 3D scene updates (Panel rendering)

- **Symptom**: Low FPS in 3D panel with many objects
- **Cause**: Per-frame geometry creation, excessive draw calls
- **Fix**: `DynamicBufferGeometry` reuse, instanced rendering, frustum culling

### 4. Chart rendering (Plot panel)

- **Symptom**: Plot panel laggy with many data points
- **Cause**: Chart.js processing 50k+ points on main thread
- **Fix**: Worker-based dataset building (50k cap per series), OffscreenCanvas

### 5. Memory pressure (Caching)

- **Symptom**: Browser tab crashes or becomes unresponsive
- **Cause**: Cache exceeds budget, large messages retained
- **Fix**: Respect the 600MB player-level message cache budget (`CachingIterableSource`), evict
  behind read head, lazy deserialization. Note: this is separate from the 500MB default HTTP-layer
  cache in `RemoteFileReadable`/`CachedFilelike` used for remote file reads.

## Optimization patterns

### Zero-copy transfer

```typescript
// Transfer ArrayBuffer to Worker (not copy)
Comlink.transfer({ buffer: myArrayBuffer }, [myArrayBuffer]);
// After transfer, myArrayBuffer.byteLength === 0 (detached)
```

### Object pooling (3D)

```typescript
// Reuse Vector3 instances instead of creating new ones
const tempVec = new THREE.Vector3();
function updatePosition(x: number, y: number, z: number) {
  tempVec.set(x, y, z);
  mesh.position.copy(tempVec);
}
```

### Structural sharing (state)

```typescript
// Only create new object if data actually changed
const newMessages = messages !== prevMessages ? [...messages, ...newBatch] : prevMessages;
```

### Debounced emission

```typescript
// Coalesce rapid state updates
#scheduleEmit() {
  if (this.#emitScheduled) return;
  this.#emitScheduled = true;
  queueMicrotask(() => {
    this.#emitScheduled = false;
    this.#emitStateImpl();
  });
}
```

### Subscription filtering

```typescript
// Only request data for topics panels actually need
const activeTopics = mergeSubscriptions(allPanelSubscriptions);
player.setSubscriptions(activeTopics); // Player only iterates these
```

## Finding and fixing memory leaks

### Identifying leaks

1. Take heap snapshot A (baseline)
2. Perform operation (open/close panel, play/seek)
3. Force GC (DevTools → Memory → Collect garbage)
4. Take heap snapshot B
5. Compare: Objects in B not in A = potential leaks

### Common leak sources

- Unremoved event listeners (especially on `window` or `document`)
- Unreleased Comlink proxies (Worker not disposed)
- Retained message references in closed panels
- Subscription callbacks not unsubscribed on unmount

### Prevention

- `FinalizationRegistry` for Worker proxy cleanup (see `ComlinkWrap`)
- `useEffect` cleanup functions for all subscriptions
- `WeakRef` / `WeakMap` for caches that shouldn't prevent GC
- Explicit `.dispose()` calls in panel unmount

## Benchmarking

- Project benchmark suite: `benchmark/` directory
- Run: `cd benchmark && yarn start`
- Measures: message throughput, deserialization speed, render time
- Use for before/after comparison when optimizing; to interpret benchmark reports and triage
  regressions, use the `lichtblick-benchmark-analysis` skill

## Related skills

- `lichtblick-benchmark-analysis` — interpreting benchmark reports and regression triage
- `lichtblick-player-internals` — tick loop budget, batching and emission in the player
- `lichtblick-message-pipeline` — subscription merging and render-state reference stability
- `lichtblick-web-workers` — Comlink, transfer handlers and worker lifecycle
- `lichtblick-caching-internals` — cache budgets, eviction and read-ahead
- `lichtblick-3d-rendering` — GPU buffers, instancing and 3D frame cost
- `lichtblick-plot-internals` — chart dataset building and OffscreenCanvas rendering
