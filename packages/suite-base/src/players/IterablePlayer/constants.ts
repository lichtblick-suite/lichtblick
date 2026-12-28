// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Tolerance when summing preloaded fraction ranges (block boundaries are float divisions).
export const FULLY_PRELOADED_EPSILON = 1e-9;

// Cadence at which worker telemetry is pulled into the main-thread sink (matches the sink's
// default 1 Hz publish cadence).
export const TELEMETRY_DRAIN_INTERVAL_MS = 1000;

// Upper bound for the final worker telemetry drain on terminate() (waiting for an in-flight
// periodic drain plus the final drain). A dead worker never answers, and the worker must still be
// disposed.
export const TELEMETRY_FINAL_DRAIN_TIMEOUT_MS = 1000;

// Rejection message of a WorkerSerializedIterableSource.initialize() call that lost the race with
// terminate() or a newer initialize().
export const SUPERSEDED_INITIALIZE_ERROR_MESSAGE =
  "WorkerSerializedIterableSource initialize() was superseded by terminate() or a newer initialize()";

// Telemetry: prefix of the `pipeline.memory.<lowerCamelCaseKey>` gauges derived from
// `progress.memoryInfo` keys (see memoryMetricName).
export const MEMORY_METRIC_PREFIX = "pipeline.memory.";

// Telemetry (scope "pipeline", no labels: the BlockLoader has no stable id of its own).
export const BLOCK_CACHE_METRICS = {
  /** gauge (bytes): preloaded bytes, emitted with every progress report */
  bytes: "pipeline.blockCache.bytes",
  /** gauge (bytes): configured cache budget, emitted with every progress report */
  maxBytes: "pipeline.blockCache.maxBytes",
  /** gauge (ratio 0..1): share of blocks fully loaded for the current topics */
  loadedFraction: "pipeline.blockCache.loadedFraction",
  /** counter (count): blocks trimmed by an over-budget eviction pass */
  evictions: "pipeline.blockCache.evictions",
} as const;

// Telemetry for CachingIterableSource (scope "pipeline", no labels: the cache has no
// stable id of its own).
//
// - hits / misses count block lookups in messageIterator(), never messages: each time the read
//   head is resolved either to a cached block (hit, served from memory) or to a gap that must be
//   read from the underlying source (miss).
// - evictions counts blocks evicted to stay within the total size budget.
// - bytes is gauged on cache changes: block finalized (size cap or end of a source read), eviction,
//   topic-change purge and terminate. While a block is being filled it is not re-gauged per
//   message; the per-tick value is exported by IterablePlayer as `pipeline.memory.bufferedMessages`.
export const SOURCE_CACHE_METRICS = {
  bytes: "pipeline.sourceCache.bytes",
  hits: "pipeline.sourceCache.hits",
  misses: "pipeline.sourceCache.misses",
  evictions: "pipeline.sourceCache.evictions",
} as const;

// RawRangeStore (shared full-range topic reads):
// - hits / misses / passthrough count full-range topic requests: served by an existing entry,
//   needing a new entry and source read, or read straight from the source because the entry's
//   start was dropped.
// - passes counts source reads that fill entries; one pass serves every topic requested together.
// - evictions counts what the budget dropped, by `reason`: "idleTopic" (a finished topic nobody
//   reads), "readChunk" (a chunk every reader passed) or "unreadChunk" (a chunk a reader still
//   needed, which makes that reader fall back).
// - fallbacks counts readers that continue with their own source read after an unreadChunk drop.
// - bytes is gauged when a chunk is sealed, after evictions and on close.
export const RANGE_STORE_METRICS = {
  bytes: "pipeline.rangeStore.bytes",
  hits: "pipeline.rangeStore.hits",
  misses: "pipeline.rangeStore.misses",
  passthrough: "pipeline.rangeStore.passthrough",
  passes: "pipeline.rangeStore.passes",
  evictions: "pipeline.rangeStore.evictions",
  fallbacks: "pipeline.rangeStore.fallbacks",
} as const;
