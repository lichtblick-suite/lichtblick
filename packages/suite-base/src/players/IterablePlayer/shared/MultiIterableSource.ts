// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Semaphore } from "async-mutex";

import Logger from "@lichtblick/log";
import { compare } from "@lichtblick/rostime";
import {
  IterableSourceConstructor,
  MultiSource,
} from "@lichtblick/suite-base/players/IterablePlayer/shared/types";
import {
  accumulateMap,
  mergeMetadata,
  mergeTopicStats,
  setEndTime,
  setStartTime,
} from "@lichtblick/suite-base/players/IterablePlayer/shared/utils/mergeInitialization";
import { mergeSequentialIterators } from "@lichtblick/suite-base/players/IterablePlayer/shared/utils/mergeSequentialIterators";
import {
  filterSourcesForBackfill,
  filterSourcesByTimeRange,
} from "@lichtblick/suite-base/players/IterablePlayer/shared/utils/sourceTimeOverlap";
import {
  validateAndAddNewTopics,
  validateAndAddNewDatatypes,
} from "@lichtblick/suite-base/players/IterablePlayer/shared/utils/validateInitialization";
import { MessageEvent, PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import { getTelemetry } from "@lichtblick/suite-base/util/telemetry";

import {
  IIterableSource,
  IteratorResult,
  Initialization,
  MessageIteratorArgs,
  GetBackfillMessagesArgs,
  ISerializedIterableSource,
} from "../IIterableSource";
import { HydratedSourcePool } from "./HydratedSourcePool";
import { SOURCES_RELEVANT_METRIC, SOURCES_TOTAL_METRIC } from "./constants";

const log = Logger.getLogger(__filename);

// Default total cache budget for remote sources, matching the single-file default.
const DEFAULT_CACHE_TOTAL_BYTES = 1024 * 1024 * 500; // 500 MiB

// Floor per-source cache so large fan-out sessions still fit at least one MCAP summary/index read.
const MIN_CACHE_PER_SOURCE_BYTES = 1024 * 1024 * 10; // 10 MiB

// Small bounded multi-file read-ahead that coalesces sequential remote reads without outrunning
// the per-source cache budget.
const DEFAULT_READ_AHEAD_BUFFER_BYTES = 1024 * 1024 * 2; // 2 MiB

// Allow a genuinely disjoint seek/scrub read to open its own connection instead of tearing down
// an in-flight (possibly still-useful) read-ahead connection -- see CachedFilelike.ts.
const DEFAULT_MAX_CONCURRENT_CONNECTIONS = 2;

// Defaults for the optional MultiSourceHydrationOptions overrides (see shared/types.ts for the
// rationale behind each knob). Heuristic; tune against real datasets.
const DEFAULT_INIT_CONCURRENCY = 8;
// Raising the resident-reader budget made multi-file OOMs worse because evicted sources must fully
// rebuild their reader, cache, and parsed channels on re-hydration.
// Keep the smaller defaults until eviction can preserve the cheap per-source connection/cache
// while only dropping heavyweight reader state.
const DEFAULT_MAX_HYDRATED_SOURCES = 4;
const DEFAULT_MAX_HYDRATED_BYTES = 1024 * 1024 * 512; // 512 MiB

// Earliest-by-start sources to prewarm for t=0 playback. Not part of MultiSourceHydrationOptions:
// intentionally fixed and small to avoid a large open/request burst.
const PREWARM_EARLIEST_COUNT = 3;

export class MultiIterableSource<T extends ISerializedIterableSource, P>
  implements ISerializedIterableSource
{
  public readonly sourceType = "serialized";
  private SourceConstructor: IterableSourceConstructor<T, P>;
  private dataSource: MultiSource;
  private sourceImpl: IIterableSource<Uint8Array>[] = [];
  #pool: HydratedSourcePool | undefined;

  public constructor(dataSource: MultiSource, SourceConstructor: IterableSourceConstructor<T, P>) {
    this.dataSource = dataSource;
    this.SourceConstructor = SourceConstructor;
  }

  private async loadMultipleSources(): Promise<Initialization[]> {
    const { type } = this.dataSource;

    // Construct one bounded reader pool before branching; files and URLs use the same overrides.
    const maxHydratedCount = this.dataSource.maxHydratedSources ?? DEFAULT_MAX_HYDRATED_SOURCES;
    const maxHydratedBytes = this.dataSource.maxHydratedBytes ?? DEFAULT_MAX_HYDRATED_BYTES;
    this.#pool = new HydratedSourcePool({
      maxBytes: maxHydratedBytes,
      maxCount: maxHydratedCount,
    });

    let sources: IIterableSource<Uint8Array>[];
    if (type === "files") {
      sources = this.dataSource.files.map(
        (file) => new this.SourceConstructor({ type: "file", file, pool: this.#pool } as P),
      );
    } else {
      // Split remote cache budget across sources, but keep a floor so large fan-out sessions do
      // not drop below a single MCAP metadata read and crash CachedFilelike.
      const totalCache: number = this.dataSource.totalCacheSizeInBytes ?? DEFAULT_CACHE_TOTAL_BYTES;
      const minPerSource: number =
        this.dataSource.minCachePerSourceBytes ?? MIN_CACHE_PER_SOURCE_BYTES;
      const numSources: number = this.dataSource.urls.length;
      const perSourceCache: number = Math.max(minPerSource, Math.floor(totalCache / numSources));

      if (perSourceCache * numSources > totalCache) {
        log.warn(
          `Cache budget (${totalCache} bytes) is less than minimum per-source cache ` +
            `(${minPerSource} bytes) × ${numSources} sources. ` +
            `Each source will use ${perSourceCache} bytes; total may exceed budget.`,
        );
      }

      // Keep read-ahead enabled by default so sequential remote reads still coalesce into fewer
      // requests, but pair it with a small bounded buffer to stay within the per-source cache.
      // Callers can still opt out with readAheadEnabled: false.
      const readAheadEnabled: boolean = this.dataSource.readAheadEnabled ?? true;
      const readAheadBufferBytes: number | undefined =
        this.dataSource.readAheadBufferBytes ??
        (numSources > 1
          ? Math.min(DEFAULT_READ_AHEAD_BUFFER_BYTES, Math.floor(perSourceCache / 4))
          : undefined);
      const maxConcurrentConnections: number =
        this.dataSource.maxConcurrentConnections ?? DEFAULT_MAX_CONCURRENT_CONNECTIONS;

      sources = this.dataSource.urls.map(
        (url) =>
          new this.SourceConstructor({
            type: "url",
            url,
            cacheSizeInBytes: perSourceCache,
            readAheadEnabled,
            readAheadBufferBytes,
            maxConcurrentConnections,
            pool: this.#pool,
          } as P),
      );
    }

    this.sourceImpl.push(...sources);

    // Bound local and remote initialization: concurrent MCAP summary parsing can spike worker
    // memory in large multi-file sessions.
    const concurrency = this.dataSource.initConcurrency ?? DEFAULT_INIT_CONCURRENCY;

    return await this.initializeSources(sources, concurrency);
  }

  private async initializeSources(
    sources: IIterableSource<Uint8Array>[],
    concurrency: number,
  ): Promise<Initialization[]> {
    // Normalize overrides to a positive integer permit count.
    const floored = Math.floor(concurrency);
    const permits = Number.isFinite(floored) && floored >= 1 ? floored : 1;
    const semaphore = new Semaphore(permits);
    // Promise.all preserves input order regardless of settle order, so the returned
    // initializations stay aligned with `sources`.
    return await Promise.all(
      sources.map(
        async (source) => await semaphore.runExclusive(async () => await source.initialize()),
      ),
    );
  }

  public async initialize(): Promise<Initialization> {
    const initializations: Initialization[] = await this.loadMultipleSources();
    // Publish sources.total once all sources are loaded; no relevant subset exists before a read.
    this.#publishSourceCounts(undefined);

    const resultInit: Initialization = this.mergeInitializations(initializations);

    this.sourceImpl.sort((a, b) => {
      const aStart = a.getStart?.() ?? { sec: 0, nsec: 0 };
      const bStart = b.getStart?.() ?? { sec: 0, nsec: 0 };
      return compare(aStart, bStart);
    });

    // Warm earliest sources so t=0 playback does not stall re-hydrating them.
    await this.#prewarmEarliestSources();

    return resultInit;
  }

  // Touch earliest sources in descending start order so the earliest become most-recently-used.
  // Prewarm failures are non-fatal; the source will hydrate on demand later.
  async #prewarmEarliestSources(): Promise<void> {
    if (!this.#pool) {
      return;
    }
    const warmCount = Math.min(PREWARM_EARLIEST_COUNT, this.sourceImpl.length);
    for (let index = warmCount - 1; index >= 0; index--) {
      try {
        await this.sourceImpl[index]?.prewarm?.();
      } catch (err) {
        log.debug("prewarmEarliestSources: source prewarm failed", err);
      }
    }
  }

  public async *messageIterator(
    opt: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult<Uint8Array>>> {
    // Restrict iteration to sources overlapping the requested time range to avoid irrelevant
    // remote reads during block loading.
    const relevantSources = filterSourcesByTimeRange(this.sourceImpl, opt.start, opt.end);
    this.#publishSourceCounts(relevantSources.length);

    // Start later iterators only when playback reaches their start time, avoiding concurrent
    // byte-range requests to all remote MCAP files.
    yield* mergeSequentialIterators(relevantSources, opt);
  }
  public async getBackfillMessages(
    args: GetBackfillMessagesArgs,
  ): Promise<MessageEvent<Uint8Array>[]> {
    // Only consider sources that could contain messages at or before the backfill time.
    const relevantSources = filterSourcesForBackfill(this.sourceImpl, args.time);
    this.#publishSourceCounts(relevantSources.length);

    // Iterate newest-first so we start near the seek target and stop once every topic has a value,
    // avoiding redundant reads from earlier sources.
    const backfillMessages: MessageEvent<Uint8Array>[] = [];
    const missingTopics = new Map(args.topics);

    for (let index = relevantSources.length - 1; index >= 0; index--) {
      if (missingTopics.size === 0) {
        break;
      }

      const source = relevantSources[index]!;
      // Pass a snapshot of the still-missing topics so later mutation of `missingTopics` cannot
      // alias the map handed to the source.
      const topicsForSource = new Map(missingTopics);
      const messages = await source.getBackfillMessages({ ...args, topics: topicsForSource });
      if (messages.length === 0) {
        continue;
      }

      backfillMessages.push(...messages);
      for (const message of messages) {
        missingTopics.delete(message.topic);
      }
    }

    return backfillMessages;
  }

  // Gauges the number of sources and, when a relevant set was just computed (once per iterator /
  // backfill request, never per message), its size. The realm sink is resolved per call because
  // the worker installs its sink after this instance was constructed.
  #publishSourceCounts(relevantCount: number | undefined): void {
    const telemetry = getTelemetry();
    if (!telemetry.isEnabled()) {
      return;
    }
    telemetry.gauge(SOURCES_TOTAL_METRIC, this.sourceImpl.length, "count", "pipeline");
    if (relevantCount != undefined) {
      telemetry.gauge(SOURCES_RELEVANT_METRIC, relevantCount, "count", "pipeline");
    }
  }

  public async terminate(): Promise<void> {
    try {
      // Attempt every source terminate; one rejection must not skip the others or the pool teardown.
      const results = await Promise.allSettled(
        this.sourceImpl.map(async (source) => await source.terminate?.()),
      );
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      if (rejected.length > 0) {
        for (const failure of rejected) {
          log.error("MultiIterableSource source terminate failed", failure.reason);
        }
        throw rejected[0]!.reason;
      }
    } finally {
      // Always tear down the pool, even if a source failed to terminate.
      await this.#pool?.terminate();
    }
  }

  private buildSourceFileEntry(init: Initialization, index: number): PlayerSourceFile {
    const perFileExtras = {
      ...(init.mcapInfo != undefined && { mcapInfo: init.mcapInfo }),
      ...(init.metadata != undefined && init.metadata.length > 0 && { metadata: init.metadata }),
    };

    if (this.dataSource.type === "files") {
      const file = this.dataSource.files[index];
      const name = file instanceof File ? file.name : (init.name ?? `file-${index + 1}`);
      return {
        id: `file-${index}`,
        name,
        sizeBytes: file?.size,
        startTime: init.start,
        endTime: init.end,
        status: "ready",
        ...perFileExtras,
      };
    }

    const url = this.dataSource.urls[index] ?? "";
    let name = url;
    try {
      const pathname = new URL(url).pathname;
      const lastSlash = pathname.lastIndexOf("/");
      if (lastSlash >= 0 && lastSlash < pathname.length - 1) {
        name = pathname.slice(lastSlash + 1);
      }
    } catch {
      // Keep raw URL as name if unparseable.
    }
    return {
      id: `url-${index}`,
      name,
      location: url,
      ...(init.sizeBytes != undefined && { sizeBytes: init.sizeBytes }),
      startTime: init.start,
      endTime: init.end,
      status: "ready",
      ...perFileExtras,
    };
  }

  private mergeInitializations(initializations: Initialization[]): Initialization {
    const sourceFiles: PlayerSourceFile[] = [];
    const resultInit: Initialization = {
      start: { sec: Number.MAX_SAFE_INTEGER, nsec: Number.MAX_SAFE_INTEGER },
      end: { sec: Number.MIN_SAFE_INTEGER, nsec: Number.MIN_SAFE_INTEGER },
      datatypes: new Map(),
      metadata: [],
      alerts: [],
      profile: "",
      publishersByTopic: new Map(),
      topics: [],
      topicStats: new Map(),
      sourceFiles,
    };

    for (let i = 0; i < initializations.length; i++) {
      const init = initializations[i]!;
      resultInit.start = setStartTime(resultInit.start, init.start);
      resultInit.end = setEndTime(resultInit.end, init.end);

      resultInit.profile = init.profile ?? resultInit.profile;
      resultInit.publishersByTopic = accumulateMap(
        resultInit.publishersByTopic,
        init.publishersByTopic,
      );
      resultInit.topicStats = mergeTopicStats(resultInit.topicStats, init.topicStats);
      resultInit.metadata = mergeMetadata(resultInit.metadata, init.metadata);
      resultInit.alerts.push(...init.alerts);
      validateAndAddNewDatatypes(resultInit, init);
      validateAndAddNewTopics(resultInit, init);
      sourceFiles.push(this.buildSourceFileEntry(init, i));
    }
    return resultInit;
  }
}
