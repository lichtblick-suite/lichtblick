---
name: runtime-invariants
description: "Cross-cutting runtime invariants where Lichtblick bugs are costly and easy to miss: async iterator/generator cancellation, shared memory budgets between caches, worker transfer and zero-copy, render-state reference stability, frame backpressure (pauseFrame/done), subscription stability during playback, and desktop/web parity. Each has a review check and a test pattern. Use when writing or reviewing code in players, IterablePlayer sources, MessagePipeline, PanelExtensionAdapter, workers, or any async generator, cache or budget."
---

# Runtime Invariants

Rules that, when broken, cause leaks, stalls, budget overruns or frame drops that ordinary unit
tests rarely catch. For a change in these areas, walk the **Check** and add the **Test** when the
change touches the invariant. Subsystem detail lives in the linked skills.

## 1. Async generators start lazily: acquire resources on the first `next()`

**Rule.** An `async function*` body does not run until the first `next()`. Calling `return()` on
a generator that has not started completes it **without running its body or `finally`**. Anything
acquired *before* the body runs (slots, ref-counts, scheduled reads, listeners) leaks if the
consumer cancels before the first `next()`.

**Where.** `IIterableSource.messageIterator()` implementations and wrappers:
`DeserializingIterableSource.messageIterator` (calls the raw source eagerly and wraps it),
`RawRangeStore` (`messageIterator` → `#read`), `SharedRangeReader`, `BufferedIterableSource`, and
`createMessageRangeIterator` in `components/PanelExtensionAdapter/messageRangeIterator.ts`. Panels
can cancel while awaiting a dynamic `import()`, on unmount, on message-path edits and under
React StrictMode's double effects.

**Example.** `RawRangeStore` creates a topic slot and schedules the shared pass inside `#read` (the
generator body) rather than in `messageIterator()`, so a reader cancelled before its first
`next()` leaves nothing behind.

**Check.** Does any code between "iterator created" and "first `next()`" acquire something that
only the generator body releases? Is every `AbortSignal` listener removed in `finally`?

**Test.** Create the iterator, call `return()` before any `next()`, advance past any batching
window with fake timers, and assert the underlying source started no read and holds no slot.

## 2. Memory budgets are shared: re-check them when another cache grows

**Rule.** Player caches share one budget. A cap computed as "total minus another cache" is only
correct if it is re-applied when the other cache grows, not only when this cache writes.

**Where.** `IterablePlayer` (`DEFAULT_CACHE_SIZE_BYTES` = 1e9); `BlockLoader` (`currentBytes()`);
`RawRangeStore` with budget `min(DEFAULT_MAX_STORE_BYTES (512 MB), 1 GB − BlockLoader bytes)`,
re-applied through `RawRangeStore.trim()` from the BlockLoader progress callback;
`CachingIterableSource`, `BufferedIterableSource`; `HydratedSourcePool` (`#maxBytes`). Details:
[caching-internals](../caching-internals/SKILL.md), [player-internals](../player-internals/SKILL.md).

**Check.** Which events change the inputs of the budget, and does each one re-enforce it? When the
budget is below one unit of work (for example one chunk), does the cache step aside instead of
adding delay and duplicate reads? Are idle entries dropped before active readers are affected?

**Test.** Drive the other cache's size through the budget function, trigger the growth event, and
assert this cache's bytes fall under the new limit. Add a case with a budget of `0` that asserts
the passthrough path (no store work).

## 3. Large data crosses worker boundaries by transfer, not by copy

**Rule.** Message payloads crossing a worker boundary use `Comlink.transfer` with their underlying
`ArrayBuffer`s. Every extra main-thread copy of message bytes shows up as long tasks and lower FPS
at high message rates.

**Where.** `WorkerSerializedIterableSourceWorker` (`Comlink.transfer(messages, messages.map(pickTransferableBuffer))`),
`ComlinkTransferIteratorCursor`, `WorkerIterableSource` / `WorkerIterableSourceWorker`,
`packages/den/worker` (`ComlinkWrap`). Details: [web-workers](../web-workers/SKILL.md).

**Check.** Does new code copy message bytes on the main thread (slice, concat, re-pack, structured
clone) when the work could run in the worker or hand over ownership? After a transfer the
sender's buffer is detached: is it never read again? Should new shared state live in the worker
that already wraps the source?

**Test.** Assert that the transfer list contains each message's buffer, or that the sender's buffer
has `byteLength === 0` after posting.

## 4. Render state keeps references stable when data has not changed

**Rule.** Panels re-render when a render-state field changes by reference.
`initRenderStateBuilder` (`components/PanelExtensionAdapter/renderState.ts`) only replaces a field
and sets `shouldRender` when `newValue !== prevValue`. Rebuilding an equal array or object every
frame makes every panel render every frame.

**Where.** `PanelExtensionAdapter/renderState.ts`, MessagePipeline store and selectors
(`components/MessagePipeline/store.ts`), zustand selectors in hooks. Details:
[panel-extension-api](../panel-extension-api/SKILL.md), [message-pipeline](../message-pipeline/SKILL.md).

**Check.** Is a derived array or object recomputed unconditionally (`map`, `filter`, spread, object
literal) in a builder or selector? Are `memoizeWeak` inputs stable references, not fresh objects?

**Test.** Call the builder twice with identical inputs and assert it returns `undefined` (no
render) or the same field references (`toBe`, not `toEqual`).

## 5. Frame backpressure: every paused frame resumes

**Rule.** `pauseFrame(name)` (MessagePipeline `store.ts`) registers a promise the pipeline waits on
before the next frame, and returns the resume function. `PanelExtensionAdapter` pauses before
calling the panel's `renderFn` and resumes in the panel's `done()` callback (a second `done()` is
ignored with a warning). A missed resume stalls playback for every panel until
`MAX_PROMISE_TIMEOUT_TIME_MS` (5 s, `pauseFrameForPromise.ts`) expires.

**Check.** Does every path through a render, including errors, early returns and unmount, call
`done()` / the resume function exactly once?

**Test.** Make the render throw or the panel unmount mid-frame, and assert the frame promise
resolves before the timeout (fake timers).

## 6. Subscriptions stay stable; preload only what is read from blocks

**Rule.** Changing subscriptions while playing moves `IterablePlayer` to
`reset-playback-iterator`, and `preloadType: "full"` makes `BlockLoader` load the topic into the
shared budget (see invariant 2). Unstable subscription arrays (new objects each render) cause
resets and reloads.

**Where.** `IterablePlayer` state machine (`#setState("reset-playback-iterator")`), panel
`useSubscriptions` hooks, `players/subscribePayloadFromMessagePath.ts`. Details:
[player-internals](../player-internals/SKILL.md).

**Check.** Are subscription payloads memoized on their inputs? Does a panel request
`preloadType: "full"` (or `preload: true`) only for data it actually reads from blocks?

**Test.** Re-render the panel or hook with equal inputs and assert `setSubscriptions` is not called
again.

## 7. Desktop and web parity

**Rule.** Code in `packages/suite-base/**` runs in Electron and in the browser. No Node or Electron
APIs there; platform specifics go through `packages/suite-desktop` / `packages/suite-web` and their
providers. The web build is served cross-origin isolated (COOP `same-origin`, COEP
`credentialless` in `packages/suite-web/src/webpackConfigs.ts`, `vercel.json` and
`web/.cloudflare/_headers`); keep these in sync and make sure new third-party resources load under
COEP.

**Where.** Details: [electron-internals](../electron-internals/SKILL.md),
[web-platform](../web-platform/SKILL.md).

**Check.** New imports of `fs`, `path`, `electron` or Node-only globals in shared packages? Behavior
that depends on file-system access, window management or cross-origin resources?

**Test.** Jest runs in Node by default; add `/** @jest-environment jsdom */` for DOM-dependent
tests. For UI flows, cover desktop E2E first and add a web spec only when behavior differs.
