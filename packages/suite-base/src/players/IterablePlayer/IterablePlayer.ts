// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import assert from "assert";
import * as _ from "lodash-es";
import { v4 as uuidv4 } from "uuid";

import { debouncePromise } from "@lichtblick/den/async";
import { filterMap } from "@lichtblick/den/collection";
import Log from "@lichtblick/log";
import {
  Time,
  add,
  clampTime,
  compare,
  fromMillis,
  fromNanoSec,
  toRFC3339String,
  toString,
} from "@lichtblick/rostime";
import { Immutable, MessageEvent, Metadata, ParameterValue } from "@lichtblick/suite";
import { DeserializedSourceWrapper } from "@lichtblick/suite-base/players/IterablePlayer/DeserializedSourceWrapper";
import { DeserializingIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/DeserializingIterableSource";
import { freezeMetadata } from "@lichtblick/suite-base/players/IterablePlayer/freezeMetadata";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import PlayerAlertManager from "@lichtblick/suite-base/players/PlayerAlertManager";
import { subtractTimes } from "@lichtblick/suite-base/players/UserScriptPlayer/transformerWorker/typescript/userUtils/time";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import { applySamplingGuardToSubscriptions } from "@lichtblick/suite-base/players/samplingGuard";
import {
  AdvertiseOptions,
  Player,
  PlayerMetricsCollectorInterface,
  PlayerPresence,
  PlayerSourceFile,
  PlayerState,
  PlayerStateActiveData,
  Progress,
  PublishPayload,
  SubscribePayload,
  Topic,
  TopicSelection,
  TopicStats,
} from "@lichtblick/suite-base/players/types";
import { HIGH_FREQUENCY_ALERT } from "@lichtblick/suite-base/players/utils/constants";
import { isTopicHighFrequency } from "@lichtblick/suite-base/players/utils/isTopicHighFrequency";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import delay from "@lichtblick/suite-base/util/delay";
import {
  getTelemetry,
  type TelemetryEventName,
  type TelemetryLabels,
  type TelemetryPhase,
} from "@lichtblick/suite-base/util/telemetry";

import { BlockLoader } from "./BlockLoader";
import { BufferedIterableSource } from "./BufferedIterableSource";
import {
  GetBackfillMessagesArgs,
  IDeserializedIterableSource,
  ISerializedIterableSource,
  IteratorResult,
} from "./IIterableSource";
import { RawRangeStore } from "./RawRangeStore/RawRangeStore";
import { DEFAULT_MAX_STORE_BYTES } from "./RawRangeStore/constants";
import { SharedRangeReader } from "./SharedRangeReader";
import { coversFullRange } from "./coversFullRange";
import { memoryMetricName } from "./memoryMetricName";

const log = Log.getLogger(__filename);
// Number of bytes that we aim to keep in the cache.
// Setting this to higher than 1.5GB caused the renderer process to crash on linux.
// See: https://github.com/foxglove/studio/pull/1733
const DEFAULT_CACHE_SIZE_BYTES = 1.0e9;

// Amount to wait until panels have had the chance to subscribe to topics before
// we start playback
const START_DELAY_MS = 100;

// Messages are laid out in blocks with a fixed number of milliseconds.
const MIN_MEM_CACHE_BLOCK_SIZE_NS = 0.1e9;

// Original comment from webviz:
// Preloading algorithms slow when there are too many blocks.
// Adaptive block sizing is simpler than using a tree structure for immutable updates but
// less flexible, so we may want to move away from a single-level block structure in the future.
const MAX_BLOCKS = 100;

// Amount to seek into the data source from the start when loading the player. The purpose of this
// is to provide some initial data to subscribers.
const SEEK_ON_START_NS = BigInt(99 * 1e6);

const MEMORY_INFO_BUFFERED_MSGS = "Buffered messages";

const EMPTY_ARRAY = Object.freeze([]);

/**
 * Hook invoked on a seek to optionally expand the backfill messages before they are emitted, e.g.
 * to replay a video GOP so a P/B-frame is decodable. It receives the raw backfill messages, a
 * function to fetch further backfill from the source, and a getter for the current abort signal,
 * and returns the (possibly expanded) message set. Kept generic so the player carries no
 * codec-specific knowledge; the data-source layer decides whether to supply one.
 *
 * Not exported: it is referenced only by `IterablePlayerOptions` below; consumers supply a
 * structurally-compatible function (e.g. `expandVideoSeekBackfill`) without naming the type.
 */
type ExpandBackfill = (
  messages: MessageEvent[],
  getBackfillMessages: (args: GetBackfillMessagesArgs) => Promise<MessageEvent[]>,
  getAbortSignal: () => AbortSignal | undefined,
) => Promise<MessageEvent[]>;

type IterablePlayerOptions = {
  metricsCollector?: PlayerMetricsCollectorInterface;

  source: IDeserializedIterableSource | ISerializedIterableSource;

  // Optional player name
  name?: string;

  // Optional number of files opened by this player
  fileCount?: number;

  // Optional initial per-file metadata (merged with source initialization once loaded)
  sourceFiles?: readonly PlayerSourceFile[];

  // Optional set of key/values to store with url handling
  urlParams?: Record<string, string | string[]>;

  // Source identifier used in constructing state urls.
  sourceId: string;

  isSampleDataSource?: boolean;

  // Set to _false_ to disable preloading. (default: true)
  enablePreload?: boolean;

  // Max. time that messages will be buffered ahead for smoother playback. (default: 10sec)
  readAheadDuration?: Time;

  // Optional hook to expand the seek backfill (e.g. replay a video GOP). No-op when omitted,
  // keeping the player free of codec-specific knowledge.
  expandBackfill?: ExpandBackfill;
};

type IterablePlayerState =
  | "preinit"
  | "initialize"
  | "start-play"
  | "idle"
  | "seek-backfill"
  | "play"
  | "close"
  | "reset-playback-iterator";

/**
 * IterablePlayer implements the Player interface for IIterableSource instances.
 *
 * The iterable player reads messages from an IIterableSource. The player is implemented as a state
 * machine. Each state runs until it finishes. A request to change state is handled by each state
 * detecting that there is another state waiting and cooperatively ending itself.
 */
export class IterablePlayer implements Player {
  #urlParams?: Record<string, string | string[]>;
  #name?: string;
  readonly #fileCount?: number;
  #sourceFiles?: readonly PlayerSourceFile[];
  #nextState?: IterablePlayerState;
  #state: IterablePlayerState = "preinit";
  #runningState: boolean = false;

  #isPlaying: boolean = false;
  #listener?: (playerState: PlayerState) => Promise<void>;
  #speed: number = 1.0;
  #start?: Time;
  #end?: Time;
  #enablePreload = true;
  readonly #expandBackfill?: ExpandBackfill;

  // next read start time indicates where to start reading for the next tick
  // after a tick read, it is set to 1nsec past the end of the read operation (preparing for the next tick)
  #lastTickMillis?: number;
  // This is the "lastSeekTime" emitted in the playerState. This indicates the emit is due to a seek.
  #lastSeekEmitTime: number = Date.now();

  #providerTopics: Topic[] = [];
  #providerTopicStats = new Map<string, TopicStats>();
  #providerDatatypes: RosDatatypes = new Map();

  #capabilities: string[] = [PLAYER_CAPABILITIES.setSpeed, PLAYER_CAPABILITIES.playbackControl];
  #profile: string | undefined;
  #metricsCollector: PlayerMetricsCollectorInterface;
  #subscriptions: SubscribePayload[] = [];
  #allTopics: TopicSelection = new Map();
  #preloadTopics: TopicSelection = new Map();

  #progress: Progress = {};
  #id: string = uuidv4();
  #messages: Immutable<MessageEvent[]> = [];
  #receivedBytes: number = 0;
  #hasError = false;
  #lastRangeMillis?: number;
  #lastMessageEvent?: MessageEvent;
  #lastStamp?: Time;
  #publishedTopics = new Map<string, Set<string>>();
  #seekTarget?: Time;
  #presence = PlayerPresence.INITIALIZING;

  // To keep reference equality for downstream user memoization cache the currentTime provided in the last activeData update
  // See additional comments below where _currentTime is set
  #currentTime?: Time;

  #alertManager = new PlayerAlertManager();

  #iterableSource: IDeserializedIterableSource | ISerializedIterableSource;
  #bufferedSource: IDeserializedIterableSource;
  // Buffering source implementation. We store a reference to it here so we can access buffer information such as loaded ranges & memory size.
  #bufferImpl: BufferedIterableSource;
  readonly #deserializingSource?: DeserializingIterableSource;

  // Some states register an abort controller to signal they should abort
  #abort?: AbortController;

  // The iterator for reading messages during playback
  #playbackIterator?: AsyncIterator<Readonly<IteratorResult>>;

  #blockLoader?: BlockLoader;
  #blockLoadingProcess?: Promise<void>;

  #messageRangeSource?: IDeserializedIterableSource;
  #sharedRangeReader?: SharedRangeReader;
  #rawRangeStore?: RawRangeStore;
  #samplingEnabled: boolean = false;

  #queueEmitState: ReturnType<typeof debouncePromise>;

  readonly #sourceId: string;

  #metadata: readonly Metadata[] = Object.freeze([]);

  #untilTime?: Time;

  // --- Phase telemetry. Every emit is guarded by getTelemetry().isEnabled().
  // #firstMessageSeen and #blockLoadingStarted are cheap booleans set unconditionally (no
  // allocation); only the event emission that reads them is gated. The #telemetryPlaybackActive /
  // #telemetryClose / #telemetryPreload markers pair start/end events and only leave their
  // initial value once a start event has been emitted, i.e. while telemetry is enabled. Close and
  // preload are emitted at most once per player. ---
  #telemetryLabels?: TelemetryLabels;
  #firstMessageSeen = false;
  #telemetryPlaybackActive = false;
  #telemetryClose: "pending" | "active" | "done" = "pending";
  #telemetryPreload: "pending" | "active" | "done" = "pending";
  #blockLoadingStarted = false;

  /** Promise that resolves when the player is closed. Only used for testing currently */
  public readonly isClosed: Promise<void>;
  #resolveIsClosed: () => void = () => {};

  public constructor(options: IterablePlayerOptions) {
    const {
      metricsCollector,
      urlParams,
      source,
      name,
      fileCount,
      sourceFiles,
      enablePreload,
      sourceId,
      readAheadDuration = { sec: 10, nsec: 0 },
      expandBackfill,
    } = options;

    this.#iterableSource = source;
    if (source.sourceType === "deserialized") {
      this.#bufferImpl = new BufferedIterableSource(source);
      this.#bufferedSource = new DeserializedSourceWrapper(this.#bufferImpl);
    } else {
      const MEGABYTE_IN_BYTES = 1024 * 1024;
      const bufferInterface = new BufferedIterableSource(source, {
        readAheadDuration,
        maxCacheSizeBytes: 300 * MEGABYTE_IN_BYTES, // 300mb
      });
      this.#bufferImpl = bufferInterface;
      this.#deserializingSource = new DeserializingIterableSource(bufferInterface);
      this.#bufferedSource = this.#deserializingSource;
    }

    this.#name = name;
    this.#fileCount = fileCount;
    this.#sourceFiles = sourceFiles ? Object.freeze(sourceFiles) : undefined;
    this.#urlParams = urlParams;
    this.#metricsCollector = metricsCollector ?? new NoopMetricsCollector();
    this.#metricsCollector.playerConstructed();

    this.#enablePreload = enablePreload ?? true;
    this.#sourceId = sourceId;
    this.#expandBackfill = expandBackfill;

    this.isClosed = new Promise((resolveClose) => {
      this.#resolveIsClosed = resolveClose;
    });

    // Wrap emitStateImpl in a debouncePromise for our states to call. Since we can emit from states
    // or from block loading updates we use debouncePromise to guard against concurrent emits.
    this.#queueEmitState = debouncePromise(this.#emitStateImpl.bind(this));
  }

  public setListener(listener: (playerState: PlayerState) => Promise<void>): void {
    if (this.#listener) {
      throw new Error("Cannot setListener again");
    }
    this.#listener = listener;
    this.#setState("initialize");
  }

  public startPlayback(): void {
    this.#startPlayImpl();
  }

  public playUntil(time: Time): void {
    this.#startPlayImpl({ untilTime: time });
  }

  #startPlayImpl(opt?: { untilTime: Time }): void {
    if (this.#isPlaying || this.#untilTime != undefined || !this.#start || !this.#end) {
      return;
    }

    if (opt?.untilTime) {
      if (this.#currentTime && compare(opt.untilTime, this.#currentTime) <= 0) {
        throw new Error("Invariant: playUntil time must be after the current time");
      }
      this.#untilTime = clampTime(opt.untilTime, this.#start, this.#end);
    }
    this.#isPlaying = true;
    this.#onPlaybackStarted();

    // If we are idling we can start playing, if we have a next state queued we let that state
    // finish and it will see that we should be playing
    if (this.#state === "idle" && (!this.#nextState || this.#nextState === "idle")) {
      this.#setState("play");
    } else {
      this.#queueEmitState(); // update isPlaying state to UI
    }
  }

  public pausePlayback(): void {
    if (!this.#isPlaying) {
      return;
    }
    // clear out last tick millis so we don't read a huge chunk when we unpause
    this.#lastTickMillis = undefined;
    this.#isPlaying = false;
    this.#onPlaybackEnded("pause");
    this.#untilTime = undefined;
    this.#lastRangeMillis = undefined;
    if (this.#state === "play") {
      this.#setState("idle");
    } else {
      this.#queueEmitState(); // update isPlaying state to UI
    }
  }

  public setPlaybackSpeed(speed: number): void {
    this.#lastRangeMillis = undefined;
    this.#speed = speed;

    // Queue event state update to update speed in player state to UI
    this.#queueEmitState();
  }

  public seekPlayback(time: Time): void {
    // Records the request: the seek may still be deferred until initialization or be a no-op.
    this.#emitPhase("seek.requested", "instant");

    // Wait to perform seek until initialization is complete
    if (this.#state === "preinit" || this.#state === "initialize") {
      log.debug(`Ignoring seek, state=${this.#state}`);
      this.#seekTarget = time;
      return;
    }

    if (!this.#start || !this.#end) {
      throw new Error("invariant: initialized but no start/end set");
    }

    // Limit seek to within the valid range
    const targetTime = clampTime(time, this.#start, this.#end);

    // We are already seeking to this time, no need to reset seeking
    if (this.#seekTarget && compare(this.#seekTarget, targetTime) === 0) {
      log.debug(`Ignoring seek, already seeking to this time`);
      return;
    }

    // We are already at this time, no need to reset seeking
    if (this.#currentTime && compare(this.#currentTime, targetTime) === 0) {
      log.debug(`Ignoring seek, already at this time`);
      return;
    }

    this.#seekTarget = targetTime;
    this.#untilTime = undefined;
    this.#lastTickMillis = undefined;
    this.#lastRangeMillis = undefined;

    this.#setState("seek-backfill");
  }

  public setSubscriptions(newSubscriptions: SubscribePayload[]): void {
    log.debug("set subscriptions", newSubscriptions);
    this.#subscriptions = applySamplingGuardToSubscriptions(newSubscriptions);
    this.#samplingEnabled = this.#subscriptions.some(
      (subscription) => subscription.samplingRequest?.mode === "latest-per-render-tick",
    );
    // Warn once when sampling is requested on a deserialized source, where it is not supported.
    // Sampling (latest-per-render-tick) is only implemented for serialized sources via
    // DeserializingIterableSource. For deserialized sources all messages are yielded as-is.
    if (!this.#samplingEnabled && this.#deserializingSource == undefined) {
      log.debug(
        "latest-per-render-tick sampling is not supported for deserialized sources. Messages will be delivered without sampling.",
      );
    }
    if (!this.#samplingEnabled) {
      this.#deserializingSource?.setSamplingWindowEnd(undefined);
    }

    const allTopics: TopicSelection = new Map(
      this.#subscriptions.map((subscription) => [subscription.topic, subscription]),
    );
    const preloadTopics = new Map(
      filterMap(this.#subscriptions, (sub) =>
        sub.preloadType === "full" ? [sub.topic, sub] : undefined,
      ),
    );

    // If there are no changes to topics there's no reason to perform a "seek" to trigger loading
    if (_.isEqual(allTopics, this.#allTopics) && _.isEqual(preloadTopics, this.#preloadTopics)) {
      return;
    }

    this.#allTopics = allTopics;
    this.#preloadTopics = preloadTopics;

    this.#blockLoader?.setTopics(this.#preloadTopics);
    if (this.#preloadTopics.size === 0) {
      // The last full-preload subscription is gone: nothing is left to preload.
      this.#onPreloadEnded("cancelled");
    } else {
      this.#maybeStartPreloadTelemetry();
    }

    // If the player is playing, the playing state will detect any subscription changes and adjust
    // iterators accordingly. However if we are idle or already seeking then we need to manually
    // trigger the backfill.
    if (
      this.#state === "idle" ||
      this.#state === "seek-backfill" ||
      this.#state === "play" ||
      this.#state === "start-play"
    ) {
      if (!this.#isPlaying && this.#currentTime) {
        this.#seekTarget ??= this.#currentTime;
        this.#untilTime = undefined;
        this.#lastTickMillis = undefined;
        this.#lastRangeMillis = undefined;

        // Trigger a seek backfill to load any missing messages and reset the forward iterator
        this.#setState("seek-backfill");
      }
    }
  }

  public setPublishers(_publishers: AdvertiseOptions[]): void {
    // no-op
  }

  public getBatchIterator(
    topic: string,
    options?: { start?: Time; end?: Time; abort?: AbortSignal },
  ): AsyncIterableIterator<Readonly<IteratorResult>> | undefined {
    // Deserialized sources share full-range reads here; serialized ones in the RawRangeStore below
    // the deserializer. Cancelling via return() stops a shared read, so it ignores the abort signal.
    if (
      this.#sharedRangeReader != undefined &&
      options?.start == undefined &&
      options?.end == undefined
    ) {
      return this.#sharedRangeReader.iterator(topic);
    }

    const topicSelection = new Map([[topic, { topic }]]);

    return this.#messageRangeSource?.messageIterator({
      topics: topicSelection,
      consumptionType: "full",
      start: options?.start,
      end: options?.end,
      abort: options?.abort,
    });
  }

  // Reuses #messageRangeSource (already independent of the live playback cursor/state machine,
  // same source instance used by getBatchIterator) so point-in-time reads never interfere with
  // seeking/backfilling the live playhead and can safely run concurrently with each other.
  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<MessageEvent[]> {
    return (await this.#messageRangeSource?.getBackfillMessages(args)) ?? [];
  }

  public setParameter(_key: string, _value: ParameterValue): void {
    throw new Error("Parameter editing is not supported by this data source");
  }

  public publish(_payload: PublishPayload): void {
    throw new Error("Publishing is not supported by this data source");
  }

  public async callService(): Promise<unknown> {
    throw new Error("Service calls are not supported by this data source");
  }

  public close(): void {
    // Telemetry only: a close() after the close phase completed re-runs the close state but does
    // not emit a second start/end pair.
    if (this.#telemetryClose === "pending" && getTelemetry().isEnabled()) {
      this.#telemetryClose = "active";
      this.#emitPhase("datasource.close", "start");
    }
    this.#setState("close");
  }

  public setGlobalVariables(): void {
    // no-op
  }

  public getMetadata(): ReadonlyArray<Readonly<Metadata>> {
    return this.#metadata;
  }

  /** Whether a state transition has been requested. Used to re-check after awaiting; reading
   * through a method avoids the type checker narrowing `#nextState` to a constant across `await`
   * boundaries */
  #hasPendingState(): boolean {
    return this.#nextState != undefined;
  }

  /** Request the state to switch to newState */
  #setState(newState: IterablePlayerState) {
    // nothing should override closing the player
    if (this.#nextState === "close") {
      return;
    }
    log.debug(`Set next state: ${newState}`);
    this.#nextState = newState;
    this.#abort?.abort();
    this.#abort = undefined;
    void this.#runState();
  }

  /**
   * Run the requested state while there is a state to run.
   *
   * Ensures that only one state is running at a time.
   * */
  async #runState() {
    if (this.#runningState) {
      return;
    }

    this.#runningState = true;
    try {
      while (this.#nextState) {
        const state = (this.#state = this.#nextState);
        this.#nextState = undefined;

        log.debug(`Start state: ${state}`);

        // If we are going into a state other than play or idle we throw away the playback iterator since
        // we will need to make a new one.
        if (state !== "idle" && state !== "play" && this.#playbackIterator) {
          log.debug("Ending playback iterator because next state is not IDLE or PLAY");
          await this.#playbackIterator.return?.();
          this.#playbackIterator = undefined;
        }

        switch (state) {
          case "preinit":
            this.#queueEmitState();
            break;
          case "initialize":
            await this.#stateInitialize();
            break;
          case "start-play":
            await this.#stateStartPlay();
            break;
          case "idle":
            await this.#stateIdle();
            break;
          case "seek-backfill":
            // We allow aborting requests when moving on to the next state
            await this.#stateSeekBackfill();
            break;
          case "play":
            await this.#statePlay();
            break;
          case "close":
            await this.#stateClose();
            break;
          case "reset-playback-iterator":
            await this.#stateResetPlaybackIterator();
        }

        log.debug(`Done state ${state}`);
      }
    } catch (e: unknown) {
      const err = e as Error;
      log.error(err);
      this.#setError(err.message, err);
      this.#queueEmitState();
    } finally {
      this.#runningState = false;
    }
  }

  #setError(message: string, error?: Error): void {
    this.#hasError = true;
    if (this.#sourceFiles) {
      const errored: PlayerSourceFile[] = [];
      for (const file of this.#sourceFiles) {
        errored.push(
          file.status === "ready" ? file : { ...file, status: "error", errorMessage: message },
        );
      }
      this.#sourceFiles = Object.freeze(errored);
    }
    this.#alertManager.addAlert("global-error", {
      severity: "error",
      message,
      error,
    });
    this.#isPlaying = false;
    this.#onPlaybackEnded("error");
  }

  // Initialize the source and player members
  async #stateInitialize(): Promise<void> {
    // emit state indicating start of initialization
    this.#queueEmitState();
    this.#emitPhase("datasource.open", "start");

    try {
      const initResult = await this.#bufferedSource.initialize();
      const {
        start,
        end,
        topics,
        profile,
        topicStats,
        alerts,
        publishersByTopic,
        datatypes,
        name,
        metadata,
        sourceFiles: initSourceFiles,
        sizeBytes: initSizeBytes,
      } = initResult;

      // Prior to initialization, the seekTarget may have been set to an out-of-bounds value
      // This brings the value in bounds
      if (this.#seekTarget) {
        this.#seekTarget = clampTime(this.#seekTarget, start, end);
      }

      this.#metadata = metadata ?? [];

      // This freezing has to be done here, in the main thread.
      // If it is done inside the web worker, it will be serialized and deserialized
      // and will lose the frozen attributes.
      freezeMetadata(this.#metadata);

      if (initSourceFiles) {
        const merged: PlayerSourceFile[] = [];
        for (let i = 0; i < initSourceFiles.length; i++) {
          const item = initSourceFiles[i]!;
          const initial = this.#sourceFiles?.[i];
          merged.push(initial?.format && !item.format ? { ...item, format: initial.format } : item);
        }
        this.#sourceFiles = Object.freeze(merged);
      } else if (this.#sourceFiles) {
        const resolved: PlayerSourceFile[] = [];
        for (const file of this.#sourceFiles) {
          resolved.push({
            ...file,
            ...(file.sizeBytes == undefined &&
              initSizeBytes != undefined && { sizeBytes: initSizeBytes }),
            startTime: start,
            endTime: end,
            status: "ready",
          });
        }
        this.#sourceFiles = Object.freeze(resolved);
      }

      this.#profile = profile;
      this.#start = start;
      this.#currentTime = this.#seekTarget ?? start;
      this.#end = end;
      this.#publishedTopics = publishersByTopic;
      this.#providerDatatypes = datatypes;
      this.#name = name ?? this.#name;

      // Studio does not like duplicate topics or topics with different datatypes
      // Check for duplicates or for mismatched datatypes
      const uniqueTopics = new Map<string, Topic>();
      const duration = subtractTimes(this.#end, this.#start);
      this.#providerTopicStats = topicStats;
      let hasHighFrequencyTopic = false;

      for (const topic of topics) {
        const existingTopic = uniqueTopics.get(topic.name);
        if (existingTopic) {
          alerts.push({
            severity: "warn",
            message: `Inconsistent datatype for topic: ${topic.name}`,
            tip: `Topic ${topic.name} has messages with multiple datatypes: ${existingTopic.schemaName}, ${topic.schemaName}. This may result in errors during visualization.`,
          });
          continue;
        }
        uniqueTopics.set(topic.name, topic);

        if (!hasHighFrequencyTopic) {
          hasHighFrequencyTopic = isTopicHighFrequency({
            topicStats,
            topic,
            duration,
          });

          if (hasHighFrequencyTopic) {
            this.#alertManager.addAlert(HIGH_FREQUENCY_ALERT.id, {
              severity: HIGH_FREQUENCY_ALERT.severity,
              message: HIGH_FREQUENCY_ALERT.message,
              error: new Error(HIGH_FREQUENCY_ALERT.errorMessage),
            });
          }
        }
      }

      this.#providerTopics = Array.from(uniqueTopics.values());

      let idx = 0;
      for (const alert of alerts) {
        this.#alertManager.addAlert(`init-alert-${idx}`, alert);
        idx += 1;
      }

      if (this.#iterableSource.sourceType === "deserialized") {
        this.#messageRangeSource = this.#iterableSource;
        this.#sharedRangeReader = new SharedRangeReader(this.#messageRangeSource);
      } else {
        this.#rawRangeStore = new RawRangeStore(this.#iterableSource, {
          maxBytes: () =>
            Math.min(
              DEFAULT_MAX_STORE_BYTES,
              Math.max(0, DEFAULT_CACHE_SIZE_BYTES - (this.#blockLoader?.currentBytes() ?? 0)),
            ),
        });
        this.#messageRangeSource = new DeserializingIterableSource(this.#rawRangeStore);
        (this.#messageRangeSource as DeserializingIterableSource).initializeDeserializers(
          initResult,
        );
      }

      if (this.#enablePreload) {
        // --- setup block loader which loads messages for _full_ subscriptions in the "background"
        try {
          let blockLoaderSource;
          if (this.#iterableSource.sourceType === "deserialized") {
            blockLoaderSource = this.#iterableSource;
          } else {
            blockLoaderSource = new DeserializingIterableSource(this.#iterableSource);
            // We must not call initialize() here, as the #iterableSource was already initialized above.
            blockLoaderSource.initializeDeserializers(initResult);
          }

          this.#blockLoader = new BlockLoader({
            cacheSizeBytes: DEFAULT_CACHE_SIZE_BYTES,
            source: blockLoaderSource,
            start: this.#start,
            end: this.#end,
            maxBlocks: MAX_BLOCKS,
            minBlockDurationNs: MIN_MEM_CACHE_BLOCK_SIZE_NS,
            alertManager: this.#alertManager,
          });
        } catch (err: unknown) {
          log.error(err);

          const startStr = toRFC3339String(this.#start);
          const endStr = toRFC3339String(this.#end);

          this.#alertManager.addAlert("block-loader", {
            severity: "warn",
            message: "Failed to initialize message preloading",
            tip: `The start (${startStr}) and end (${endStr}) of your data is too far apart.`,
            error: err as Error,
          });
        }
      }

      this.#presence = PlayerPresence.PRESENT;
      this.#emitPhase("datasource.open", "end");
    } catch (error) {
      this.#emitPhase("datasource.open", "end", "error");
      this.#setError(`Error initializing: ${error.message}`, error);
    }
    this.#queueEmitState();

    if (!this.#hasError && this.#start) {
      // Wait a bit until panels have had the chance to subscribe to topics before we start
      // playback.
      await delay(START_DELAY_MS);

      this.#blockLoader?.setTopics(this.#preloadTopics);

      // Block loadings is constantly running and tries to keep the preloaded messages in memory
      this.#blockLoadingProcess = this.#startBlockLoading().catch((err: unknown) => {
        this.#setError((err as Error).message, err as Error);
      });

      this.#setState("start-play");
    }
  }

  async #resetPlaybackIterator() {
    if (!this.#currentTime) {
      throw new Error("Invariant: Tried to reset playback iterator with no current time.");
    }

    if (!this.#start) {
      throw new Error("Invariant: Tried to reset playback iterator with no start time.");
    }

    // When resetting the iterator to the start of the source, we must not add 1 ns otherwise we
    // might skip messages whose timestamp is equal to the source start time.
    const next =
      compare(this.#currentTime, this.#start) === 0
        ? this.#start
        : add(this.#currentTime, { sec: 0, nsec: 1 });

    log.debug("Ending previous iterator");
    await this.#playbackIterator?.return?.();

    // set the playIterator to the seek time
    await this.#bufferImpl.stopProducer();
    this.#lastStamp = undefined;

    log.debug("Initializing forward iterator from", next);
    this.#playbackIterator = this.#bufferedSource.messageIterator({
      topics: this.#allTopics,
      start: next,
      consumptionType: "partial",
    });
  }

  async #stateResetPlaybackIterator() {
    if (!this.#currentTime) {
      throw new Error("Invariant: Tried to reset playback iterator with no current time.");
    }

    await this.#resetPlaybackIterator();
    this.#setState(this.#isPlaying ? "play" : "idle");
  }

  // Read a small amount of data from the data source with the hope of producing a message or two.
  // Without an initial read, the user would be looking at a blank layout since no messages have yet
  // been delivered.
  async #stateStartPlay() {
    if (!this.#start || !this.#end) {
      throw new Error("Invariant: start and end must be set");
    }

    // If we have a target seek time, the seekPlayback function will take care of backfilling messages.
    if (this.#seekTarget) {
      this.#setState("seek-backfill");
      return;
    }

    const stopTime = clampTime(
      add(this.#start, fromNanoSec(SEEK_ON_START_NS)),
      this.#start,
      this.#end,
    );
    if (this.#samplingEnabled) {
      this.#deserializingSource?.setSamplingWindowEnd(stopTime);
    }

    log.debug(`Playing from ${toString(this.#start)} to ${toString(stopTime)}`);

    if (this.#playbackIterator) {
      throw new Error("Invariant. playbackIterator was already set");
    }

    log.debug("Initializing forward iterator from", this.#start);
    this.#playbackIterator = this.#bufferedSource.messageIterator({
      topics: this.#allTopics,
      start: this.#start,
      consumptionType: "partial",
    });

    this.#lastMessageEvent = undefined;
    this.#messages = [];

    const messageEvents: MessageEvent[] = [];

    // If we take too long to read the data, we set the player into a BUFFERING presence. This
    // indicates that the player is waiting to load more data.
    const tickTimeout = setTimeout(() => {
      this.#presence = PlayerPresence.BUFFERING;
      this.#queueEmitState();
    }, 100);

    try {
      for (;;) {
        const result = await this.#playbackIterator.next();
        if (result.done === true) {
          break;
        }
        const iterResult = result.value;
        // Bail if a new state is requested while we are loading messages
        // This usually happens when seeking before the initial load is complete
        if (this.#nextState) {
          return;
        }

        if (iterResult.type === "alert") {
          this.#alertManager.addAlert(`connid-${iterResult.connectionId}`, iterResult.alert);
          continue;
        }

        if (iterResult.type === "stamp" && compare(iterResult.stamp, stopTime) >= 0) {
          if (!this.#lastStamp || compare(iterResult.stamp, this.#lastStamp) > 0) {
            this.#lastStamp = iterResult.stamp;
          }
          break;
        }

        if (iterResult.type === "message-event") {
          // The message is past the tick end time, we need to save it for next tick
          if (compare(iterResult.msgEvent.receiveTime, stopTime) > 0) {
            this.#lastMessageEvent = iterResult.msgEvent;
            break;
          }

          messageEvents.push(iterResult.msgEvent);
        }
      }
    } finally {
      clearTimeout(tickTimeout);
    }

    this.#currentTime = stopTime;
    this.#messages = messageEvents;
    this.#presence = PlayerPresence.PRESENT;
    this.#queueEmitState();
    // `startPlayback()` may have been called while still in "initialize"/"start-play" setting `#isPlaying` before we ever reach "idle". Honor it
    // here instead of always going idle
    this.#setState(this.#isPlaying ? "play" : "idle");
  }

  // Process a seek request. The seek is performed by requesting a getBackfillMessages from the source.
  // This provides the last message on all subscribed topics.
  async #stateSeekBackfill() {
    if (!this.#start || !this.#end) {
      throw new Error("invariant: stateSeekBackfill prior to initialization");
    }

    if (!this.#seekTarget) {
      return;
    }

    // Ensure the seek time is always within the data source bounds
    const targetTime = clampTime(this.#seekTarget, this.#start, this.#end);

    this.#lastMessageEvent = undefined;

    // If the backfill does not complete within 100 milliseconds, we emit with no messages to
    // indicate buffering. This provides feedback to the user that we've acknowledged their seek
    // request but haven't loaded the data.
    //
    // Note: we explicitly avoid setting _lastSeekEmitTime so panels do not reset visualizations
    const seekAckTimeout = setTimeout(() => {
      this.#presence = PlayerPresence.BUFFERING;
      this.#messages = [];
      this.#currentTime = targetTime;
      this.#queueEmitState();
    }, 100);

    try {
      this.#abort = new AbortController();
      const backfillMessages = await this.#bufferedSource.getBackfillMessages({
        topics: this.#allTopics,
        time: targetTime,
        abortSignal: this.#abort.signal,
      });
      // An optional, source-supplied hook may expand the backfill before emit (e.g. replaying a
      // video GOP so a P/B-frame is decodable). When no hook is supplied the raw backfill is used
      // unchanged, keeping the player itself free of codec-specific knowledge.
      const messages = this.#expandBackfill
        ? await this.#expandBackfill(
            backfillMessages,
            this.#bufferedSource.getBackfillMessages.bind(this.#bufferedSource),
            () => this.#abort?.signal,
          )
        : backfillMessages;

      // We've successfully loaded the messages and will emit those, no longer need the ackTimeout
      clearTimeout(seekAckTimeout);

      if (this.#nextState) {
        return;
      }

      this.#messages = messages;
      this.#currentTime = targetTime;
      this.#lastSeekEmitTime = Date.now();
      this.#presence = PlayerPresence.PRESENT;
      this.#queueEmitState();
      await this.#resetPlaybackIterator();

      // When seeking while playing, park the cursor on the seek target until the emitted frame is
      // actually rendered. The render barrier (the panel `done` callback) now waits for in-flight
      // video decode, so awaiting the emit blocks here until the seek frame is painted instead of
      // resuming playback and racing the video forward to catch up.
      if (this.#isPlaying) {
        await this.#queueEmitState.currentPromise;
        if (this.#hasPendingState()) {
          return;
        }
        this.#lastTickMillis = undefined;
        this.#lastRangeMillis = undefined;
      }

      this.#setState(this.#isPlaying ? "play" : "idle");
    } catch (e: unknown) {
      const err = e as Error;
      if (this.#nextState && err.name === "AbortError") {
        log.debug("Aborted backfill");
      } else {
        throw err;
      }
    } finally {
      // Unless the next state is a seek backfill, we clear the seek target since we have finished seeking
      if (this.#nextState !== "seek-backfill") {
        this.#seekTarget = undefined;
      }
      clearTimeout(seekAckTimeout);
      this.#abort = undefined;
    }
  }

  /** Emit the player state to the registered listener */
  async #emitStateImpl() {
    if (!this.#listener) {
      return;
    }

    if (this.#hasError) {
      await this.#listener({
        name: this.#name,
        ...(this.#fileCount != undefined && { fileCount: this.#fileCount }),
        ...(this.#sourceFiles != undefined && { sourceFiles: this.#sourceFiles }),
        presence: PlayerPresence.ERROR,
        progress: {},
        capabilities: this.#capabilities,
        profile: this.#profile,
        playerId: this.#id,
        activeData: undefined,
        alerts: this.#alertManager.alerts(),
        urlState: {
          sourceId: this.#sourceId,
          parameters: this.#urlParams,
        },
      });
      return;
    }

    this.#publishMemoryInfo();

    const messages = this.#messages;

    // First non-empty batch delivered to subscribers since open (once per player).
    if (!this.#firstMessageSeen && messages.length > 0) {
      this.#firstMessageSeen = true;
      this.#emitPhase("datasource.firstMessage", "instant");
    }

    // After we emit the messages we clear the outgoing message array so we do not emit the messages again
    // Use a stable EMPTY_ARRAY so we don't keep emitting a new messages reference as if messages have changed
    this.#messages = EMPTY_ARRAY;

    let activeData: PlayerStateActiveData | undefined;
    if (this.#start && this.#end && this.#currentTime) {
      activeData = {
        messages,
        totalBytesReceived: this.#receivedBytes,
        currentTime: this.#currentTime,
        startTime: this.#start,
        endTime: this.#end,
        isPlaying: this.#isPlaying,
        speed: this.#speed,
        lastSeekTime: this.#lastSeekEmitTime,
        topics: this.#providerTopics,
        topicStats: this.#providerTopicStats,
        datatypes: this.#providerDatatypes,
        publishedTopics: this.#publishedTopics,
      };
    }

    const data: PlayerState = {
      name: this.#name,
      ...(this.#fileCount != undefined && { fileCount: this.#fileCount }),
      ...(this.#sourceFiles != undefined && { sourceFiles: this.#sourceFiles }),
      presence: this.#presence,
      progress: this.#progress,
      capabilities: this.#capabilities,
      profile: this.#profile,
      playerId: this.#id,
      alerts: this.#alertManager.alerts(),
      activeData,
      urlState: {
        sourceId: this.#sourceId,
        parameters: this.#urlParams,
      },
    };

    await this.#listener(data);
  }

  /**
   * Run one tick loop by reading from the message iterator a "tick" worth of messages.
   * */
  async #tick(): Promise<void> {
    if (!this.#isPlaying) {
      return;
    }
    if (!this.#start || !this.#end) {
      throw new Error("Invariant: start & end should be set before tick()");
    }

    // compute how long of a time range we want to read by taking into account
    // the time since our last read and how fast we're currently playing back
    const tickTime = performance.now();
    const durationMillis =
      this.#lastTickMillis != undefined && this.#lastTickMillis !== 0
        ? tickTime - this.#lastTickMillis
        : 20;
    this.#lastTickMillis = tickTime;

    // Read at most 300ms worth of messages, otherwise things can get out of control if rendering
    // is very slow. Also, smooth over the range that we request, so that a single slow frame won't
    // cause the next frame to also be unnecessarily slow by increasing the frame size.
    let rangeMillis = Math.min(durationMillis * this.#speed, 300);
    if (this.#lastRangeMillis != undefined) {
      rangeMillis = this.#lastRangeMillis * 0.9 + rangeMillis * 0.1;
    }
    this.#lastRangeMillis = rangeMillis;

    if (!this.#currentTime) {
      throw new Error("Invariant: Tried to play with no current time.");
    }

    // The end time when we want to stop reading messages and emit state for the tick
    // The end time is inclusive.
    const targetTime = add(this.#currentTime, fromMillis(rangeMillis));
    const end: Time = clampTime(targetTime, this.#start, this.#untilTime ?? this.#end);
    if (this.#samplingEnabled) {
      this.#deserializingSource?.setSamplingWindowEnd(end);
    }

    // If a lastStamp is available from the previous tick we check the stamp against our current
    // tick's end time. If this stamp is after our current tick's end time then we don't need to
    // read any messages and can shortcut the rest of the logic to set the current time to the tick
    // end time and queue an emit.
    //
    // If we have a lastStamp but it isn't after the tick end, then we clear it and proceed with the
    // tick logic.
    if (this.#lastStamp) {
      if (compare(this.#lastStamp, end) >= 0) {
        // Wait for the previous render frame to finish
        await this.#queueEmitState.currentPromise;

        this.#currentTime = end;
        this.#messages = [];
        this.#queueEmitState();
        if (this.#untilTime && compare(this.#currentTime, this.#untilTime) >= 0) {
          this.pausePlayback();
        }
        return;
      }

      this.#lastStamp = undefined;
    }

    const msgEvents: MessageEvent[] = [];

    // When ending the previous tick, we might have already read a message from the iterator which
    // belongs to our tick. This logic brings that message into our current batch of message events.
    if (this.#lastMessageEvent) {
      // If the last message we saw is still ahead of the tick end time, we don't emit anything
      if (compare(this.#lastMessageEvent.receiveTime, end) > 0) {
        // Wait for the previous render frame to finish
        await this.#queueEmitState.currentPromise;

        this.#currentTime = end;
        this.#messages = msgEvents;
        this.#queueEmitState();

        if (this.#untilTime && compare(this.#currentTime, this.#untilTime) >= 0) {
          this.pausePlayback();
        }
        return;
      }

      msgEvents.push(this.#lastMessageEvent);
      this.#lastMessageEvent = undefined;
    }

    // If we take too long to read the tick data, we set the player into a BUFFERING presence. This
    // indicates that the player is waiting to load more data. When the tick finally finishes, we
    // clear this timeout.
    const tickTimeout = setTimeout(() => {
      this.#presence = PlayerPresence.BUFFERING;
      this.#queueEmitState();
    }, 500);

    try {
      // Read from the iterator through the end of the tick time
      for (;;) {
        if (!this.#playbackIterator) {
          throw new Error("Invariant. this._playbackIterator is undefined.");
        }

        const result = await this.#playbackIterator.next();
        if (result.done === true || this.#nextState) {
          break;
        }
        const iterResult = result.value;

        if (iterResult.type === "alert") {
          this.#alertManager.addAlert(`connid-${iterResult.connectionId}`, iterResult.alert);
          continue;
        }

        if (iterResult.type === "stamp" && compare(iterResult.stamp, end) >= 0) {
          this.#lastStamp = iterResult.stamp;
          break;
        }

        if (iterResult.type === "message-event") {
          // The message is past the tick end time, we need to save it for next tick
          if (compare(iterResult.msgEvent.receiveTime, end) > 0) {
            this.#lastMessageEvent = iterResult.msgEvent;
            break;
          }

          msgEvents.push(iterResult.msgEvent);
        }
      }
    } finally {
      clearTimeout(tickTimeout);
    }

    // Set the presence back to PRESENT since we are no longer buffering
    this.#presence = PlayerPresence.PRESENT;

    if (this.#nextState) {
      return;
    }

    // Wait on any active emit state to finish as part of this tick
    // Without waiting on the emit state to finish we might drop messages since our emitState
    // might get debounced
    await this.#queueEmitState.currentPromise;

    this.#currentTime = end;
    this.#messages = msgEvents;
    this.#queueEmitState();

    // This tick has reached the end of the untilTime so we go back to pause
    if (this.#untilTime && compare(this.#currentTime, this.#untilTime) >= 0) {
      this.pausePlayback();
    }
  }

  async #stateIdle() {
    assert(this.#abort == undefined, "Invariant: some other abort controller exists");

    // Entering idle while still playing means playback reached the end of the data (auto-pause).
    if (this.#isPlaying) {
      this.#onPlaybackEnded("end");
    }
    this.#isPlaying = false;
    this.#presence = PlayerPresence.PRESENT;

    // set the latest value of the loaded ranges for the next emit state
    this.#progress = {
      ...this.#progress,
      fullyLoadedFractionRanges: this.#bufferImpl.loadedRanges(),
      messageCache: this.#progress.messageCache,
    };

    const abort = (this.#abort = new AbortController());
    const aborted = new Promise((resolve) => {
      abort.signal.addEventListener("abort", resolve);
    });

    const rangeChangeHandler = () => {
      this.#progress = {
        fullyLoadedFractionRanges: this.#bufferImpl.loadedRanges(),
        messageCache: this.#progress.messageCache,
        memoryInfo: {
          ...this.#progress.memoryInfo,
          [MEMORY_INFO_BUFFERED_MSGS]: this.#bufferImpl.getCacheSize(),
        },
      };
      this.#queueEmitState();
    };

    // While idle, the buffered source might still be loading and we still want to update downstream
    // with the new ranges we've buffered. This event will update progress and queue state emits
    this.#bufferImpl.on("loadedRangesChange", rangeChangeHandler);

    this.#queueEmitState();
    await aborted;
    this.#bufferImpl.off("loadedRangesChange", rangeChangeHandler);
  }

  async #statePlay() {
    this.#presence = PlayerPresence.PRESENT;

    if (!this.#currentTime) {
      throw new Error("Invariant: currentTime not set before statePlay");
    }
    if (!this.#start || !this.#end) {
      throw new Error("Invariant: start & end should be set before statePlay");
    }

    // Track the identity of allTopics, if this changes we need to reset our iterator to
    // get new messages for new topics
    const allTopics = this.#allTopics;

    try {
      while (this.#isPlaying && !this.#hasError && !this.#nextState) {
        if (compare(this.#currentTime, this.#end) >= 0) {
          // Playback has ended. Reset internal trackers for maintaining the playback speed.
          this.#lastTickMillis = undefined;
          this.#lastRangeMillis = undefined;
          this.#lastStamp = undefined;
          this.#setState("idle");
          return;
        }

        const start = Date.now();

        await this.#tick();
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/strict-boolean-expressions
        if (this.#nextState) {
          return;
        }

        // Update with the latest loaded ranges from the buffered source
        // The messageCache is updated separately by block loader events
        this.#progress = {
          fullyLoadedFractionRanges: this.#bufferImpl.loadedRanges(),
          messageCache: this.#progress.messageCache,
          memoryInfo: {
            ...this.#progress.memoryInfo,
            [MEMORY_INFO_BUFFERED_MSGS]: this.#bufferImpl.getCacheSize(),
          },
        };

        // If subscriptions changed, update to the new subscriptions
        if (this.#allTopics !== allTopics) {
          // Discard any last message event since the new iterator will repeat it
          this.#lastMessageEvent = undefined;

          // Bail playback and reset the playback iterator when topics have changed so we can load
          // the new topics
          this.#setState("reset-playback-iterator");
          return;
        }

        const time = Date.now() - start;
        // make sure we've slept at least 16 millis or so (aprox 1 frame)
        // to give the UI some time to breathe and not burn in a tight loop
        if (time < 16) {
          await delay(16 - time);
        }
      }
    } catch (e: unknown) {
      const err = e as Error;
      this.#setError(err.message, err);
      this.#queueEmitState();
    }
  }

  async #stateClose() {
    this.#isPlaying = false;
    this.#onPlaybackEnded("close");

    try {
      this.#sharedRangeReader?.close();
      this.#rawRangeStore?.close();
      await this.#blockLoader?.stopLoading();
      await this.#blockLoadingProcess;
      await this.#bufferImpl.terminate();
      await this.#playbackIterator?.return?.();
      this.#playbackIterator = undefined;
      await this.#iterableSource.terminate?.();
    } catch (err: unknown) {
      this.#onCloseEnded("error");
      throw err;
    }
    this.#onCloseEnded(undefined);
    this.#resolveIsClosed();
  }

  async #startBlockLoading() {
    const blockLoader = this.#blockLoader;
    if (!blockLoader) {
      return;
    }
    this.#blockLoadingStarted = true;
    this.#maybeStartPreloadTelemetry();
    try {
      await this.#loadBlocks(blockLoader);
    } catch (err: unknown) {
      this.#onPreloadEnded("error");
      throw err;
    }
    // startLoading() only returns once stopped (close) — if the full range was not covered by
    // then, the preload phase ends as cancelled.
    this.#onPreloadEnded("cancelled");
  }

  async #loadBlocks(blockLoader: BlockLoader) {
    await blockLoader.startLoading({
      progress: async (progress) => {
        // The range store yields its budget to the block cache, so shrink it as blocks load.
        this.#rawRangeStore?.trim();
        if (
          this.#telemetryPreload === "active" &&
          coversFullRange(progress.fullyLoadedFractionRanges)
        ) {
          this.#onPreloadEnded(undefined);
        }
        this.#progress = {
          fullyLoadedFractionRanges: this.#progress.fullyLoadedFractionRanges,
          messageCache: progress.messageCache,
          memoryInfo: {
            ...this.#progress.memoryInfo,
            ...progress.memoryInfo,
          },
        };
        // If we are in playback, we will let playback queue state updates
        if (this.#state === "play") {
          return;
        }

        this.#queueEmitState();
      },
    });
  }
  /**
   * Emit a telemetry lifecycle event (scope "pipeline", labels `{ sourceId[, reason] }`).
   * No-op (no label allocation) when telemetry is disabled.
   */
  #emitPhase(name: TelemetryEventName, phase: TelemetryPhase, reason?: string): void {
    const telemetry = getTelemetry();
    if (!telemetry.isEnabled()) {
      return;
    }
    this.#telemetryLabels ??= Object.freeze({ sourceId: this.#sourceId });
    telemetry.event(
      name,
      phase,
      "pipeline",
      reason == undefined ? this.#telemetryLabels : { sourceId: this.#sourceId, reason },
    );
  }

  /**
   * Gauges every `progress.memoryInfo` entry as `pipeline.memory.<lowerCamelCaseKey>` (e.g.
   * "Buffered messages" → `pipeline.memory.bufferedMessages`; bytes, label `{ sourceId }`).
   * Called from the debounced state emit rather than at the three merge sites: the idle-state
   * merge runs on every buffered-range change (i.e. per new timestamp while the read-ahead fills),
   * whereas emits are bounded by the tick / progress cadence and always carry the latest merged
   * values.
   */
  #publishMemoryInfo(): void {
    const memoryInfo = this.#progress.memoryInfo;
    if (memoryInfo == undefined) {
      return;
    }
    const telemetry = getTelemetry();
    if (!telemetry.isEnabled()) {
      return;
    }
    this.#telemetryLabels ??= Object.freeze({ sourceId: this.#sourceId });
    for (const key in memoryInfo) {
      const metric = memoryMetricName(key);
      if (metric != undefined) {
        telemetry.gauge(metric, memoryInfo[key]!, "bytes", "pipeline", this.#telemetryLabels);
      }
    }
  }

  #onPlaybackStarted(): void {
    if (this.#telemetryPlaybackActive || !getTelemetry().isEnabled()) {
      return;
    }
    this.#telemetryPlaybackActive = true;
    this.#emitPhase("playback", "start");
  }

  /** reason: "pause" | "end" (auto-pause at end of data) | "error" | "close" */
  #onPlaybackEnded(reason: string): void {
    if (!this.#telemetryPlaybackActive) {
      return;
    }
    this.#telemetryPlaybackActive = false;
    this.#emitPhase("playback", "end", reason);
  }

  #onCloseEnded(reason: string | undefined): void {
    if (this.#telemetryClose !== "active") {
      return;
    }
    this.#telemetryClose = "done";
    this.#emitPhase("datasource.close", "end", reason);
  }

  /**
   * `preload` start: once per player, when block loading is running AND at least one
   * `preloadType: "full"` subscription exists (otherwise the BlockLoader has nothing to load).
   * `preload` end: when the BlockLoader progress first covers the full [0, 1] range; if loading
   * stops first, end is emitted with reason "cancelled" (close, or the last `preloadType: "full"`
   * subscription removed while loading) or "error". There is one preload phase per player: an end
   * with a reason is final, and a later `preloadType: "full"` subscription (e.g. after a layout
   * switch) does not restart it, so the phase always measures the first preload attempt.
   */
  #maybeStartPreloadTelemetry(): void {
    if (
      this.#telemetryPreload !== "pending" ||
      !this.#blockLoadingStarted ||
      this.#preloadTopics.size === 0 ||
      !getTelemetry().isEnabled()
    ) {
      return;
    }
    this.#telemetryPreload = "active";
    this.#emitPhase("preload", "start");
  }

  #onPreloadEnded(reason: string | undefined): void {
    if (this.#telemetryPreload !== "active") {
      return;
    }
    this.#telemetryPreload = "done";
    this.#emitPhase("preload", "end", reason);
  }
}
