/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";

import { signal } from "@lichtblick/den/async";
import { fromSec } from "@lichtblick/rostime";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import {
  InternalSubscribePayload,
  MessageEvent,
  PlayerPresence,
  PlayerState,
} from "@lichtblick/suite-base/players/types";
import { HIGH_FREQUENCY_ALERT } from "@lichtblick/suite-base/players/utils/constants";
import * as highFrequencyUtils from "@lichtblick/suite-base/players/utils/isTopicHighFrequency";
import { mockTopicSelection } from "@lichtblick/suite-base/test/mocks/mockTopicSelection";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";
import { BasicBuilder } from "@lichtblick/test-builders";

import {
  GetBackfillMessagesArgs,
  IDeserializedIterableSource,
  Initialization,
  IteratorResult,
  MessageIteratorArgs,
} from "./IIterableSource";
import { IterablePlayer } from "./IterablePlayer";

class TestSource implements IDeserializedIterableSource {
  public readonly sourceType = "deserialized";

  public async initialize(): Promise<Initialization> {
    return {
      start: { sec: 0, nsec: 0 },
      end: { sec: 1, nsec: 0 },
      topics: [],
      topicStats: new Map(),
      profile: undefined,
      alerts: [],
      datatypes: new Map(),
      publishersByTopic: new Map(),
      metadata: [{ name: "metadata1", metadata: { key: "value" } }],
    };
  }

  public async *messageIterator(
    _args: MessageIteratorArgs,
  ): AsyncIterableIterator<Readonly<IteratorResult>> {}

  public async getBackfillMessages(_args: GetBackfillMessagesArgs): Promise<MessageEvent[]> {
    return [];
  }
}

function messageEvent(props: Partial<MessageEvent> = {}): MessageEvent {
  const event = MessageEventBuilder.messageEvent({
    message: undefined,
    sizeInBytes: 0,
    schemaName: BasicBuilder.string(),
    topic: BasicBuilder.string(),
    ...props,
  });
  event.message = props.message;
  delete event.publishTime;
  delete event.topicConfig;
  return event;
}

const defaultTopic = BasicBuilder.string();

type PlayerStateWithoutPlayerId = Omit<PlayerState, "playerId">;

// Testing class used to keep track of expected number of state transitions
class PlayerStateStore {
  public done: Promise<PlayerStateWithoutPlayerId[]>;

  #playerStates: PlayerStateWithoutPlayerId[] = [];
  #expected: number;
  #resolve: (arg0: PlayerStateWithoutPlayerId[]) => void = () => {
    // no-op
  };

  /**
   * @param expected - number of state transitions to be listened to before done is resolved
   */
  public constructor(expected: number) {
    this.#expected = expected;
    this.done = new Promise((resolve) => {
      this.#resolve = resolve;
    });
  }

  // when add is hooked up to the listener each state will be added to the playerStates array
  // when the playerState length reaches the expected number of transitions it will resolve the promise
  // if it exceeds it will throw an error and break the test
  public async add(state: PlayerState): Promise<void> {
    const { playerId: _playerId, ...rest } = state;
    this.#playerStates.push(rest);
    if (this.#playerStates.length === this.#expected) {
      this.#resolve(this.#playerStates);
    }
    if (this.#playerStates.length > this.#expected) {
      const error = new Error(
        `Expected: ${this.#expected} messages, received: ${this.#playerStates.length}`,
      );
      this.done = Promise.reject(error);
      throw error;
    }
  }

  /**
   * reset allows for reinitializing without needing to create and hook up a new instance
   * @param expected - number of state transitions to be listened to before done is resolved
   */
  public reset(expected: number): void {
    this.#expected = expected;
    this.#playerStates = [];
    this.done = new Promise((resolve) => {
      this.#resolve = resolve;
    });
  }
}

describe("IterablePlayer", () => {
  let mockDateNow: jest.SpyInstance<number, []>;
  beforeEach(() => {
    mockDateNow = jest.spyOn(Date, "now").mockReturnValue(0);
  });
  afterEach(async () => {
    mockDateNow.mockRestore();
  });

  it("calls listener with initial player states", async () => {
    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });
    const playerStates = await store.done;

    const baseState: PlayerStateWithoutPlayerId = {
      activeData: {
        currentTime: { sec: 0, nsec: 0 },
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 1, nsec: 0 },
        datatypes: new Map(),
        isPlaying: false,
        lastSeekTime: 0,
        messages: [],
        totalBytesReceived: 0,
        speed: 1.0,
        topics: [],
        topicStats: new Map(),
        publishedTopics: new Map<string, Set<string>>(),
      },
      alerts: [],
      capabilities: [PLAYER_CAPABILITIES.setSpeed, PLAYER_CAPABILITIES.playbackControl],
      profile: undefined,
      presence: PlayerPresence.INITIALIZING,
      progress: {},
      urlState: {
        sourceId: "test",
        parameters: undefined,
      },
      name: undefined,
    };

    expect(playerStates).toEqual([
      // before initialize
      { ...baseState, activeData: undefined },
      // start delay
      {
        ...baseState,
        presence: PlayerPresence.PRESENT,
      },
      // initial play
      {
        ...baseState,
        presence: PlayerPresence.PRESENT,
        activeData: {
          ...baseState.activeData,
          currentTime: { sec: 0, nsec: 99000000 },
        },
      },
      // idle
      {
        ...baseState,
        presence: PlayerPresence.PRESENT,
        activeData: { ...baseState.activeData, currentTime: { sec: 0, nsec: 99000000 } },
        progress: {
          fullyLoadedFractionRanges: [{ start: 0, end: 0 }],
          messageCache: undefined,
        },
      },
    ]);

    player.close();
    await player.isClosed;
  });

  it("should return backfill messages from the iterable source when requested", async () => {
    // GIVEN - a source that can resolve backfill messages for a topic
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const backfillMessage = messageEvent({
      topic,
      receiveTime: { sec: 0, nsec: 1 },
    });
    const getBackfillMessagesSpy = jest
      .spyOn(source, "getBackfillMessages")
      .mockResolvedValue([backfillMessage]);
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const ready = signal();
    player.setListener(async (state) => {
      if (state.activeData) {
        ready.resolve();
      }
    });

    // Wait until initialization has populated the message range source.
    await ready;

    // WHEN - asking the player for a point-in-time backfill lookup
    const result = await player.getBackfillMessages({
      topics: new Map([[topic, { topic }]]),
      time: fromSec(1),
    });

    // THEN - the player delegates to the source and returns the matching messages
    expect(getBackfillMessagesSpy).toHaveBeenCalledWith({
      topics: new Map([[topic, { topic }]]),
      time: fromSec(1),
    });
    expect(result).toEqual([backfillMessage]);

    player.close();
    await player.isClosed;
  });

  it("should return no backfill messages before the range source is initialized", async () => {
    // GIVEN - a player whose asynchronous initialization has not completed
    const source = new TestSource();
    const sentinelMessage = messageEvent({ topic: "sentinel" });
    jest.spyOn(source, "getBackfillMessages").mockResolvedValue([sentinelMessage]);
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const topic = BasicBuilder.string();

    // WHEN - requesting a point-in-time backfill lookup immediately
    const result = await player.getBackfillMessages({
      topics: new Map([[topic, { topic }]]),
      time: fromSec(1),
    });

    // THEN - the player reports that there are no available messages yet
    expect(result).toEqual([]);

    player.close();
    await player.isClosed;
  });

  it("when seeking during a seek backfill, start another seek after the current one exits", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const schemaName = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setSubscriptions([{ topic }]);
    player.setListener(async (state) => {
      await store.add(state);
    });

    // Wait for initial setup
    await store.done;

    // Reset store to get state from the seeks
    store.reset(2);

    // replace the message iterator with our own implementation
    // This implementation performs a seekPlayback during backfill.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalMethod = source.getBackfillMessages;
    source.getBackfillMessages = async function () {
      // Set a new backfill method and initiate another seek
      source.getBackfillMessages = async function () {
        source.getBackfillMessages = originalMethod;
        return [messageEvent({ topic, receiveTime: { sec: 0, nsec: 1 }, schemaName })];
      };

      player.seekPlayback({ sec: 0, nsec: 1 });
      return [];
    };

    // starts a seek backfill
    player.seekPlayback({ sec: 0, nsec: 0 });

    const playerStates = await store.done;

    const baseState: PlayerStateWithoutPlayerId = {
      activeData: {
        currentTime: { sec: 0, nsec: 1 },
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 1, nsec: 0 },
        datatypes: new Map(),
        isPlaying: false,
        lastSeekTime: 0,
        messages: [],
        totalBytesReceived: 0,
        speed: 1.0,
        topics: [],
        topicStats: new Map(),
        publishedTopics: new Map<string, Set<string>>(),
      },
      alerts: [],
      capabilities: [PLAYER_CAPABILITIES.setSpeed, PLAYER_CAPABILITIES.playbackControl],
      profile: undefined,
      presence: PlayerPresence.PRESENT,
      progress: {
        fullyLoadedFractionRanges: [{ start: 0, end: 1 }],
        messageCache: undefined,
      },
      urlState: {
        sourceId: "test",
        parameters: undefined,
      },
      name: undefined,
    };

    const withMessages: PlayerStateWithoutPlayerId = {
      ...baseState,
      activeData: {
        ...baseState.activeData!,
        currentTime: { sec: 0, nsec: 1 },
        messages: [messageEvent({ topic, receiveTime: { sec: 0, nsec: 1 }, schemaName })],
      },
    };

    // The first seek is interrupted by the second seek.
    // The state order:
    // 1. a state update completing the second seek
    // 1. a state update for moving to idle
    expect(playerStates).toEqual([withMessages, baseState]);

    player.close();
    await player.isClosed;
  });

  it("while playing, seek keeps the cursor parked until the seek emit is released", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const schemaName = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    player.setSubscriptions([{ topic }]);

    const initialStore = new PlayerStateStore(4);
    const playingStarted = signal();
    const seekEmitEntered = signal();
    const releaseSeekEmit = signal();
    const resumedAfterSeekEmit = signal();

    let initialized = false;
    let inSeekEmit = false;
    let postInitStateCount = 0;
    let resumedCurrentNs: number | undefined;

    source.getBackfillMessages = async (args: GetBackfillMessagesArgs): Promise<MessageEvent[]> => {
      return [messageEvent({ topic, receiveTime: args.time, schemaName })];
    };

    player.setListener(async (state) => {
      if (!initialized) {
        await initialStore.add(state);
        return;
      }

      postInitStateCount += 1;

      if (state.activeData?.isPlaying === true) {
        playingStarted.resolve();
      }

      const messageNs = state.activeData?.messages[0]?.receiveTime.nsec;
      if (!inSeekEmit && messageNs === 1) {
        inSeekEmit = true;
        seekEmitEntered.resolve();
        await releaseSeekEmit;
      }

      if (inSeekEmit && messageNs !== 1 && state.activeData?.currentTime.nsec != undefined) {
        resumedCurrentNs = state.activeData.currentTime.nsec;
        resumedAfterSeekEmit.resolve();
      }
    });

    await initialStore.done;
    initialized = true;

    player.startPlayback();
    await playingStarted;

    player.seekPlayback({ sec: 0, nsec: 1 });
    await seekEmitEntered;

    const stateCountWhileParked = postInitStateCount;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(postInitStateCount).toBe(stateCountWhileParked);

    releaseSeekEmit.resolve();
    await resumedAfterSeekEmit;
    expect(resumedCurrentNs).toBeDefined();
    expect(resumedCurrentNs!).toBeGreaterThan(1);

    player.close();
    await player.isClosed;
  });

  describe("expandBackfill hook", () => {
    const topic = BasicBuilder.string();
    const schemaName = BasicBuilder.string();
    const raw = messageEvent({ topic, receiveTime: { sec: 0, nsec: 1 }, schemaName });
    const extra = messageEvent({
      topic,
      receiveTime: { sec: 0, nsec: 0 },
      schemaName,
    });

    it("invokes the hook with the raw backfill and emits its expanded result", async () => {
      const source = new TestSource();
      source.getBackfillMessages = async () => [raw];

      const expandBackfill = jest.fn(async (messages: MessageEvent[]) => [extra, ...messages]);

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
        expandBackfill,
      });
      const store = new PlayerStateStore(4);
      player.setSubscriptions([{ topic }]);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      store.reset(2);
      player.seekPlayback({ sec: 0, nsec: 1 });
      const playerStates = await store.done;

      expect(expandBackfill).toHaveBeenCalledTimes(1);
      expect(expandBackfill.mock.calls[0]![0]).toEqual([raw]);

      const seekState = playerStates.find((s) => (s.activeData?.messages.length ?? 0) > 0);
      expect(seekState?.activeData?.messages).toEqual([extra, raw]);

      player.close();
      await player.isClosed;
    });

    it("passes the raw backfill through unchanged when no hook is supplied", async () => {
      const source = new TestSource();
      source.getBackfillMessages = async () => [raw];

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });
      const store = new PlayerStateStore(4);
      player.setSubscriptions([{ topic }]);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      store.reset(2);
      player.seekPlayback({ sec: 0, nsec: 1 });
      const playerStates = await store.done;

      const seekState = playerStates.find((s) => (s.activeData?.messages.length ?? 0) > 0);
      expect(seekState?.activeData?.messages).toEqual([raw]);

      player.close();
      await player.isClosed;
    });
  });

  it("sets buffering presence when backfill takes too long", async () => {
    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setSubscriptions([{ topic: defaultTopic }]);
    player.setListener(async (state) => {
      await store.add(state);
    });

    // Wait for initial setup
    await store.done;

    // Reset store to get state from the seeks
    store.reset(3);

    // replace the message iterator with our own implementation
    source.getBackfillMessages = async function () {
      mockDateNow = jest.spyOn(Date, "now").mockReturnValue(1);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      mockDateNow = jest.spyOn(Date, "now").mockReturnValue(2);
      return [];
    };

    // starts a seek backfill
    player.seekPlayback({ sec: 0, nsec: 0 });

    const playerStates = await store.done;

    const baseState: PlayerStateWithoutPlayerId = {
      activeData: {
        currentTime: { sec: 0, nsec: 0 },
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 1, nsec: 0 },
        datatypes: new Map(),
        isPlaying: false,
        lastSeekTime: 2,
        messages: [],
        totalBytesReceived: 0,
        speed: 1.0,
        topics: [],
        topicStats: new Map(),
        publishedTopics: new Map<string, Set<string>>(),
      },
      alerts: [],
      capabilities: [PLAYER_CAPABILITIES.setSpeed, PLAYER_CAPABILITIES.playbackControl],
      profile: undefined,
      presence: PlayerPresence.PRESENT,
      progress: {
        fullyLoadedFractionRanges: [{ start: 0, end: 1 }],
        messageCache: undefined,
      },
      urlState: {
        sourceId: "test",
        parameters: undefined,
      },
      name: undefined,
    };

    const bufferingState: PlayerStateWithoutPlayerId = {
      ...baseState,
      presence: PlayerPresence.BUFFERING,
      activeData: {
        ...baseState.activeData!,
        lastSeekTime: 0,
      },
    };

    // The first seek is interrupted by the second seek.
    // The state order:
    // 1. a state update completing the second seek
    // 1. a state update for moving to idle
    expect(playerStates).toEqual([bufferingState, baseState, baseState]);

    player.close();
    await player.isClosed;
  });

  it("startPlayback emits when seek-backfill state is active", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const schemaName = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setSubscriptions([{ topic }]);
    player.setListener(async (state) => {
      await store.add(state);
    });

    // Wait for initial setup
    await store.done;

    const origMsgIterator = source.messageIterator.bind(source);
    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      source.messageIterator = origMsgIterator;

      yield {
        type: "message-event",
        msgEvent: messageEvent({
          topic,
          receiveTime: { sec: 0, nsec: 99000001 },
          schemaName,
        }),
      };
    };

    const backfillStarted = signal();

    let resolveBackfill: (value?: unknown) => void = () => {};
    const backfillPromise = new Promise((resolve) => {
      resolveBackfill = resolve;
    });
    // replace the message iterator with our own implementation
    // This implementation performs a seekPlayback during backfill.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalMethod = source.getBackfillMessages;
    source.getBackfillMessages = async function () {
      source.getBackfillMessages = originalMethod;
      backfillStarted.resolve();
      await backfillPromise;
      return [messageEvent({ topic, receiveTime: { sec: 0, nsec: 1 }, schemaName })];
    };

    // Reset store to get state from the seeks
    store.reset(1);
    const getIsPlaying = (state: PlayerStateWithoutPlayerId) => state.activeData?.isPlaying;
    // starts a seek backfill does not emit unless it takes too long or it finishes
    player.seekPlayback({ sec: 1, nsec: 0 });
    await backfillStarted;
    // emits state
    let playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([false]);
    store.reset(1);
    player.startPlayback();

    playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([true]);
    // emits state when backfill is finished
    store.reset(1);
    resolveBackfill();

    playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([true]);

    player.close();
    await player.isClosed;
  });

  it("honors startPlayback() called before the initial start-play finishes", async () => {
    // Regression test: calling startPlayback() as soon as presence turns PRESENT (which can
    // happen while the player is still in "initialize"/"start-play", before it ever reaches
    // "idle" for the first time) must not be silently dropped once start-play completes.

    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    let didStartEarly = false;
    const reachedEnd = signal();
    player.setListener(async (state) => {
      if (!didStartEarly && state.presence === PlayerPresence.PRESENT && state.activeData) {
        didStartEarly = true;
        // Fires while the player is still mid-"initialize", well before "start-play" completes.
        player.startPlayback();
        return;
      }

      if (state.activeData && _.isEqual(state.activeData.currentTime, state.activeData.endTime)) {
        reachedEnd.resolve();
      }
    });

    const timedOut = Symbol("timedOut");
    const result = await Promise.race([
      reachedEnd.then(() => "reachedEnd"),
      new Promise((resolve) => {
        setTimeout(() => {
          resolve(timedOut);
        }, 1000);
      }),
    ]);

    expect(result).toBe("reachedEnd");

    player.close();
    await player.isClosed;
  });

  it("pausePlayback emits when seek-backfill state is active", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const schemaName = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setSubscriptions([{ topic }]);
    player.setListener(async (state) => {
      await store.add(state);
    });

    // Wait for initial setup
    await store.done;
    // Reset store to get state from the seeks

    const origMsgIterator = source.messageIterator.bind(source);
    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      source.messageIterator = origMsgIterator;

      yield {
        type: "message-event",
        msgEvent: messageEvent({
          topic,
          receiveTime: { sec: 0, nsec: 99000001 },
          schemaName,
        }),
      };
    };

    let resolveBackfill: (value?: unknown) => void = () => {};
    const backfillPromise = new Promise((resolve) => {
      resolveBackfill = resolve;
    });

    const backfillStarted = signal();
    // replace the message iterator with our own implementation
    // This implementation performs a seekPlayback during backfill.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalMethod = source.getBackfillMessages;
    source.getBackfillMessages = async function () {
      source.getBackfillMessages = originalMethod;
      backfillStarted.resolve();
      await backfillPromise;
      return [messageEvent({ topic, receiveTime: { sec: 0, nsec: 1 }, schemaName })];
    };
    store.reset(1);
    // emit state
    player.startPlayback();

    const getIsPlaying = (state: PlayerStateWithoutPlayerId) => state.activeData?.isPlaying;
    let playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([true]);

    store.reset(1);
    // starts a seek backfill does not emit unless it takes too long or it finishes
    player.seekPlayback({ sec: 1, nsec: 0 });
    await backfillStarted;

    playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([true]);

    store.reset(1);
    // emits state
    player.pausePlayback();
    // emits state when backfill is finished

    playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([false]);
    store.reset(2);

    resolveBackfill();

    playerStates = await store.done;
    expect(playerStates.map(getIsPlaying)).toEqual([false, false]);

    player.close();

    await player.isClosed;
  });

  it("provides error message for inconsistent topic datatypes", async () => {
    class DuplicateTopicsSource implements IDeserializedIterableSource {
      public readonly sourceType = "deserialized";
      public async initialize(): Promise<Initialization> {
        return {
          start: { sec: 0, nsec: 0 },
          end: { sec: 1, nsec: 0 },
          topics: [
            { name: "A", schemaName: "B" },
            { name: "A", schemaName: "C" },
          ],
          topicStats: new Map(),
          profile: undefined,
          alerts: [],
          datatypes: new Map([
            ["B", { name: "B", definitions: [] }],
            ["C", { name: "C", definitions: [] }],
          ]),
          publishersByTopic: new Map(),
        };
      }

      public async *messageIterator() {}

      public async getBackfillMessages() {
        return [];
      }
    }

    const source = new DuplicateTopicsSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });
    const playerStates = await store.done;
    expect(_.last(playerStates)!.alerts).toEqual([
      {
        message: "Inconsistent datatype for topic: A",
        severity: "warn",
        tip: "Topic A has messages with multiple datatypes: B, C. This may result in errors during visualization.",
      },
    ]);
    (console.warn as jest.Mock).mockClear();
  });

  it("supports seek request during initialization", async () => {
    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setSubscriptions([{ topic: defaultTopic }]);
    player.setListener(async (state) => {
      await store.add(state);
    });

    // starts a seek backfill
    player.seekPlayback(fromSec(0.5));

    const baseState: PlayerStateWithoutPlayerId = {
      activeData: {
        currentTime: fromSec(0.5),
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 1, nsec: 0 },
        datatypes: new Map(),
        isPlaying: false,
        lastSeekTime: 0,
        messages: [],
        totalBytesReceived: 0,
        speed: 1.0,
        topics: [],
        topicStats: new Map(),
        publishedTopics: new Map<string, Set<string>>(),
      },
      alerts: [],
      capabilities: [PLAYER_CAPABILITIES.setSpeed, PLAYER_CAPABILITIES.playbackControl],
      profile: undefined,
      presence: PlayerPresence.PRESENT,
      progress: {
        fullyLoadedFractionRanges: [{ start: 0.500_000_001, end: 1 }],
        messageCache: undefined,
      },
      urlState: {
        sourceId: "test",
        parameters: undefined,
      },
      name: undefined,
    };

    const playerStates = await store.done;
    expect(playerStates).toEqual([
      {
        ...baseState,
        activeData: undefined,
        presence: PlayerPresence.INITIALIZING,
        progress: {},
      },
      { ...baseState, progress: {} },
      { ...baseState, progress: {} },
      baseState,
    ]);

    player.close();
    await player.isClosed;
  });

  it("should not raise an error alert when closed while the source is still initializing", async () => {
    // Given - a source whose initialize() stays pending until released
    const source = new TestSource();
    const initializeStarted = signal();
    const releaseInitialize = signal();
    const initialize = source.initialize.bind(source);
    source.initialize = async () => {
      initializeStarted.resolve();
      await releaseInitialize;
      return await initialize();
    };
    const terminate = jest.fn(async () => {});
    (source as IDeserializedIterableSource).terminate = terminate;
    const player = new IterablePlayer({ source, enablePreload: false, sourceId: "test" });
    const states: PlayerState[] = [];
    player.setListener(async (state) => {
      states.push(state);
    });
    await initializeStarted;

    // When - the player is closed while initialize() is pending, then initialize() completes
    player.close();
    await Promise.resolve();
    const terminateCallsWhileInitializing = terminate.mock.calls.length;
    releaseInitialize.resolve();
    await player.isClosed;

    // Then - the source is terminated only after initialize() returned, and no error is raised
    expect(terminateCallsWhileInitializing).toBe(0);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(states.length).toBeGreaterThan(0);
    const errorAlerts = states.flatMap((state) =>
      (state.alerts ?? []).filter((alert) => alert.severity === "error"),
    );
    expect(errorAlerts).toEqual([]);
  });

  it("should detect high frequency topics during initialization", async () => {
    class HighFrequencyTopicSource implements IDeserializedIterableSource {
      public readonly sourceType = "deserialized";
      public async initialize(): Promise<Initialization> {
        const topicStats = new Map();
        topicStats.set("high-freq-topic", {
          numMessages: 6000, // High message count
          firstMessageTime: { sec: 0, nsec: 0 },
          lastMessageTime: { sec: 1, nsec: 0 },
        });

        return {
          start: { sec: 0, nsec: 0 },
          end: { sec: 1, nsec: 0 },
          topics: [{ name: "high-freq-topic", schemaName: "std_msgs/String" }],
          topicStats,
          profile: undefined,
          alerts: [],
          datatypes: new Map(),
          publishersByTopic: new Map(),
        };
      }

      public async *messageIterator() {}
      public async getBackfillMessages() {
        return [];
      }
    }

    const source = new HighFrequencyTopicSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });

    const playerStates = await store.done;
    expect(_.last(playerStates)!.alerts).toEqual([
      {
        severity: HIGH_FREQUENCY_ALERT.severity,
        message: HIGH_FREQUENCY_ALERT.message,
        error: expect.any(Error),
      },
    ]);

    player.close();
    await player.isClosed;

    (console.warn as jest.Mock).mockClear();
  });

  it("should only call isTopicHighFrequency once even with multiple high frequency topics", async () => {
    const isTopicHighFrequencySpy = jest.spyOn(highFrequencyUtils, "isTopicHighFrequency");

    class MultiHighFreqTopicsSource implements IDeserializedIterableSource {
      public readonly sourceType = "deserialized";
      public async initialize(): Promise<Initialization> {
        const topicStats = new Map();
        // Add multiple high frequency topics
        topicStats.set("high-freq-topic-1", {
          numMessages: 6000,
          firstMessageTime: { sec: 0, nsec: 0 },
          lastMessageTime: { sec: 1, nsec: 0 },
        });
        topicStats.set("high-freq-topic-2", {
          numMessages: 7000,
          firstMessageTime: { sec: 0, nsec: 0 },
          lastMessageTime: { sec: 1, nsec: 0 },
        });

        return {
          start: { sec: 0, nsec: 0 },
          end: { sec: 1, nsec: 0 },
          topics: [
            { name: "high-freq-topic-1", schemaName: "std_msgs/String" },
            { name: "high-freq-topic-2", schemaName: "std_msgs/String" },
          ],
          topicStats,
          profile: undefined,
          alerts: [],
          datatypes: new Map(),
          publishersByTopic: new Map(),
        };
      }

      public async *messageIterator() {}
      public async getBackfillMessages() {
        return [];
      }
    }

    const source = new MultiHighFreqTopicsSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });

    const playerStates = await store.done;

    expect(isTopicHighFrequencySpy).toHaveBeenCalledTimes(1);
    expect(_.last(playerStates)!.alerts).toEqual([
      {
        severity: HIGH_FREQUENCY_ALERT.severity,
        message: HIGH_FREQUENCY_ALERT.message,
        error: expect.any(Error),
      },
    ]);

    player.close();
    await player.isClosed;

    isTopicHighFrequencySpy.mockRestore();

    (console.warn as jest.Mock).mockClear();
  });

  it("should start a new iterator mid-tick when old iterator finishes", async () => {
    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });

    await store.done;

    // Replace the message iterator to produce 1 message (for the first tick), and then
    // set back to not producing any messages. Playback should handle this properly rather
    // than entering an infinite loop within a tick.
    const origMsgIterator = source.messageIterator.bind(source);
    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      source.messageIterator = origMsgIterator;

      yield {
        type: "message-event",
        msgEvent: messageEvent({
          receiveTime: { sec: 0, nsec: 99000001 },
        }),
      };
    };

    // We only wait for 1 player state to test that tick did not enter an infinite loop
    store.reset(1);
    player.startPlayback();

    {
      const playerStates = await store.done;
      expect(playerStates).toHaveLength(1);
    }

    player.close();
    await player.isClosed;
  });

  it("should not override seek-backfill state when setPlayback speed is called", async () => {
    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });
    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });
    await store.done;

    player.seekPlayback({ sec: 0, nsec: 0 });
    player.setPlaybackSpeed(1);

    // // Replace the message iterator to produce 1 message (for the first tick), and then
    // // set back to not producing any messages
    const origMsgIterator = source.messageIterator.bind(source);
    source.messageIterator = async function* messageIterator(
      _args: MessageIteratorArgs,
    ): AsyncIterableIterator<Readonly<IteratorResult>> {
      source.messageIterator = origMsgIterator;

      yield {
        type: "message-event",
        msgEvent: messageEvent({
          receiveTime: { sec: 0, nsec: 99000001 },
        }),
      };
    };

    store.reset(1);

    {
      // if the playback iterator is undefined it will throw an invariant error
      expect(() => {
        player.startPlayback();
      }).not.toThrow();
      await store.done;
    }

    player.close();
    await player.isClosed;
  });

  it("should make a new message iterator when topic subscriptions change", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const secondTopic = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const messageIteratorSpy = jest.spyOn(source, "messageIterator");

    const store = new PlayerStateStore(4);
    player.setSubscriptions([{ topic }]);
    player.setListener(async (state) => {
      await store.add(state);
    });

    // Wait for initial setup
    await store.done;

    // Call set subscriptions and add a new topic
    store.reset(2);
    player.setSubscriptions([{ topic }, { topic: secondTopic }]);

    await store.done;

    expect(messageIteratorSpy.mock.calls).toEqual([
      [
        {
          start: { sec: 0, nsec: 0 },
          end: { sec: 1, nsec: 0 },
          topics: mockTopicSelection(topic),
          consumptionType: "partial",
        },
      ],
      [
        {
          start: { sec: 0, nsec: 99000001 },
          end: { sec: 1, nsec: 0 },
          topics: mockTopicSelection(secondTopic, topic),
          consumptionType: "partial",
        },
      ],
    ]);

    player.close();
    await player.isClosed;
  });

  it("strips unauthorized sampling requests from direct subscriptions", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const messageIteratorSpy = jest.spyOn(source, "messageIterator");
    player.setSubscriptions([
      {
        topic,
        samplingRequest: { mode: "latest-per-render-tick" },
      },
    ]);

    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });
    await store.done;

    expect(messageIteratorSpy).toHaveBeenCalledTimes(1);
    const messageIteratorArgs = messageIteratorSpy.mock.calls[0]?.[0];
    expect(messageIteratorArgs?.topics.get(topic)).toEqual({ topic });

    player.close();
    await player.isClosed;
  });

  it("keeps authorized sampling requests from trusted subscriptions", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const messageIteratorSpy = jest.spyOn(source, "messageIterator");
    player.setSubscriptions([
      {
        topic,
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      } as InternalSubscribePayload,
    ]);

    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });
    await store.done;

    expect(messageIteratorSpy).toHaveBeenCalledTimes(1);
    const messageIteratorArgs = messageIteratorSpy.mock.calls[0]?.[0];
    expect(messageIteratorArgs?.topics.get(topic)).toEqual({
      topic,
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: true,
    });

    player.close();
    await player.isClosed;
  });

  it("should allow changing subscriptions when player in start-play state", async () => {
    const source = new TestSource();
    const topic = BasicBuilder.string();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const messageIteratorSpy = jest.spyOn(source, "messageIterator");

    const store = new PlayerStateStore(3);
    player.setListener(async (state) => {
      await store.add(state);
    });
    // Wait for player to be in start-play state
    await store.done;
    player.setSubscriptions([{ topic }]);

    // Wait for player's initial setup to complete (seek-backfill + idle)
    store.reset(2);
    await store.done;

    expect(messageIteratorSpy.mock.calls).toEqual([
      [
        {
          start: { sec: 0, nsec: 99000001 },
          end: { sec: 1, nsec: 0 },
          topics: mockTopicSelection(topic),
          consumptionType: "partial",
        },
      ],
    ]);

    player.close();
    await player.isClosed;
  });

  it("should return the correct frozen metadata", async () => {
    const source = new TestSource();
    const player = new IterablePlayer({
      source,
      enablePreload: false,
      sourceId: "test",
    });

    const metadata = player.getMetadata();

    // At first, metadata is empty because it's initialized in an async way.
    expect(metadata).toHaveLength(0);

    // Setup store to player update to be in start-play state
    const store = new PlayerStateStore(4);
    player.setListener(async (state) => {
      await store.add(state);
    });
    // Wait for player to be in start-play state
    await store.done;

    const metadataInitialized = player.getMetadata();
    expect(metadataInitialized).toHaveLength(1);
    expect(() => {
      // @ts-expect-error because the array is type as readonly
      metadataInitialized.pop();
    }).toThrow();
  });

  describe("getBatchIterator", () => {
    it("should return undefined when messageRangeSource is not available", () => {
      const source = new TestSource();
      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Before initialization, messageRangeSource should be undefined
      const iterator = player.getBatchIterator("test_topic");
      expect(iterator).toBeUndefined();
    });

    it("should create correct topic selection and call messageIterator", async () => {
      const source = new TestSource();

      // Mock the messageIterator method to track calls
      const mockMessageIterator = jest.fn().mockImplementation(async function* () {
        yield {
          type: "message-event",
          msgEvent: messageEvent({
            topic: "test_topic",
            receiveTime: { sec: 1, nsec: 0 },
            message: { data: BasicBuilder.string() },
            sizeInBytes: 100,
            schemaName: "test_schema",
          }),
        };
      });

      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Wait for initialization
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      // Now getBatchIterator should work
      const iterator = player.getBatchIterator("test_topic");
      expect(iterator).toBeDefined();

      // Consume one item from the iterator to verify it works
      expect(iterator).toBeDefined();
      const result = await iterator!.next();
      expect(result.done).toBe(false);
      // Verify we got a message event
      expect((result as any).value.type).toBe("message-event");

      // Verify that messageIterator was called with correct parameters
      expect(mockMessageIterator).toHaveBeenCalledWith({
        topics: new Map([["test_topic", { topic: "test_topic" }]]),
        consumptionType: "full",
      });
    });

    it("should end full-range reads and not start new ones when the player closes", async () => {
      // Given
      const source = new TestSource();
      const mockMessageIterator = jest.fn().mockImplementation(async function* () {});
      source.messageIterator = mockMessageIterator;
      const player = new IterablePlayer({ source, enablePreload: false, sourceId: "test" });
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;
      const waiting = player.getBatchIterator("test_topic")!;

      // When
      player.close();
      await player.isClosed;
      const late = player.getBatchIterator("other_topic")!;

      // Then
      expect(await waiting.next()).toEqual({ done: true, value: undefined });
      expect(await late.next()).toEqual({ done: true, value: undefined });
      expect(mockMessageIterator).not.toHaveBeenCalledWith(
        expect.objectContaining({ consumptionType: "full" }),
      );
    });

    it("should forward start and end bounds to messageIterator", async () => {
      const source = new TestSource();
      const mockMessageIterator = jest.fn().mockImplementation(async function* () {});
      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      const start = { sec: 1, nsec: 0 };
      const end = { sec: 2, nsec: 0 };
      player.getBatchIterator("test_topic", { start, end });

      expect(mockMessageIterator).toHaveBeenCalledWith({
        topics: new Map([["test_topic", { topic: "test_topic" }]]),
        consumptionType: "full",
        start,
        end,
      });
    });

    it("should handle multiple topics correctly", async () => {
      const source = new TestSource();

      const mockMessageIterator = jest.fn().mockImplementation(async function* () {
        yield {
          type: "message-event",
          msgEvent: messageEvent({
            topic: "topic1",
            receiveTime: { sec: 1, nsec: 0 },
            message: { data: BasicBuilder.string() },
            sizeInBytes: 100,
            schemaName: "test_schema",
          }),
        };
        yield {
          type: "message-event",
          msgEvent: messageEvent({
            topic: "topic2",
            receiveTime: { sec: 2, nsec: 0 },
            message: { data: BasicBuilder.string() },
            sizeInBytes: 100,
            schemaName: "test_schema",
          }),
        };
      });

      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Wait for initialization
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      // Test getBatchIterator for topic1
      const iterator1 = player.getBatchIterator("topic1");
      expect(iterator1).toBeDefined();

      // Test getBatchIterator for topic2
      const iterator2 = player.getBatchIterator("topic2");
      expect(iterator2).toBeDefined();

      const [first1, first2] = await Promise.all([iterator1!.next(), iterator2!.next()]);

      // Both topics are read in one pass, and each iterator only gets its own topic
      expect(mockMessageIterator).toHaveBeenCalledTimes(1);
      expect(mockMessageIterator).toHaveBeenCalledWith({
        topics: new Map([
          ["topic1", { topic: "topic1" }],
          ["topic2", { topic: "topic2" }],
        ]),
        consumptionType: "full",
      });
      expect((first1.value as { msgEvent: { topic: string } }).msgEvent.topic).toBe("topic1");
      expect((first2.value as { msgEvent: { topic: string } }).msgEvent.topic).toBe("topic2");
    });

    it("should handle iterator that yields different result types", async () => {
      const source = new TestSource();

      const mockMessageIterator = jest.fn().mockImplementation(async function* () {
        yield {
          type: "message-event",
          msgEvent: messageEvent({
            topic: "test_topic",
            receiveTime: { sec: 1, nsec: 0 },
            message: { data: BasicBuilder.string() },
            sizeInBytes: 100,
            schemaName: "test_schema",
          }),
        };
        yield {
          type: "alert",
          connectionId: 1,
          alert: { severity: "info", message: "test alert" },
        };
        yield {
          type: "stamp",
          stamp: { sec: 1, nsec: 500000000 },
        };
      });

      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Wait for initialization
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      const iterator = player.getBatchIterator("test_topic");
      expect(iterator).toBeDefined();

      const results = [];
      for await (const result of iterator!) {
        results.push(result);
      }

      expect(results).toHaveLength(3);
      expect(results[0]?.type).toBe("message-event");
      expect(results[1]?.type).toBe("alert");
      expect(results[2]?.type).toBe("stamp");
    });

    it("should handle empty iterator", async () => {
      const source = new TestSource();

      const mockMessageIterator = jest.fn().mockImplementation(async function* () {
        // Empty iterator
      });

      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Wait for initialization
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      const iterator = player.getBatchIterator("test_topic");
      expect(iterator).toBeDefined();

      const result = await iterator!.next();
      expect(result.done).toBe(true);
    });

    it("should handle iterator errors gracefully", async () => {
      const source = new TestSource();

      const mockMessageIterator = jest.fn().mockImplementation(async function* () {
        yield {
          type: "message-event",
          msgEvent: messageEvent({
            topic: "test_topic",
            receiveTime: { sec: 1, nsec: 0 },
            message: { data: BasicBuilder.string() },
            sizeInBytes: 100,
            schemaName: "test_schema",
          }),
        };
        throw new Error("Iterator error");
      });

      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Wait for initialization
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      const iterator = player.getBatchIterator("test_topic");
      expect(iterator).toBeDefined();

      // Should get first message
      const result1 = await iterator!.next();
      expect(result1.done).toBe(false);
      expect(result1.value.type).toBe("message-event");

      // Should throw on second call
      await expect(iterator!.next()).rejects.toThrow("Iterator error");
    });

    it("should use full consumption type", async () => {
      const source = new TestSource();

      const mockMessageIterator = jest.fn().mockImplementation(async function* () {
        yield {
          type: "message-event",
          msgEvent: messageEvent({
            topic: "test_topic",
            receiveTime: { sec: 1, nsec: 0 },
            message: { data: BasicBuilder.string() },
            sizeInBytes: 100,
            schemaName: "test_schema",
          }),
        };
      });

      source.messageIterator = mockMessageIterator;

      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "test",
      });

      // Wait for initialization
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      await store.done;

      const iterator = player.getBatchIterator("test_topic");
      await iterator!.next();

      // Verify that consumptionType is "full"
      expect(mockMessageIterator).toHaveBeenCalledWith({
        topics: expect.any(Map),
        consumptionType: "full",
      });
    });
  });

  describe("fileCount", () => {
    it("emits fileCount on player state when configured", async () => {
      // Given
      const source = new TestSource();
      const player = new IterablePlayer({
        source,
        name: "a.mcap, b.mcap, c.mcap",
        fileCount: 3,
        enablePreload: false,
        sourceId: "test",
      });

      // When
      const store = new PlayerStateStore(2);
      player.setListener(async (state) => {
        await store.add(state);
      });
      const states = await store.done;

      // Then
      expect(states[0]?.fileCount).toBe(3);
      expect(states[1]?.fileCount).toBe(3);
      player.close();
    });

    it("emits fileCount on error player state when initialization fails", async () => {
      // Given
      const source = new TestSource();
      source.initialize = jest.fn().mockRejectedValue(new Error("boom"));
      const player = new IterablePlayer({
        source,
        name: "a.mcap, b.mcap",
        fileCount: 2,
        enablePreload: false,
        sourceId: "test",
      });

      // When
      const store = new PlayerStateStore(2);
      player.setListener(async (state) => {
        await store.add(state);
      });
      const states = await store.done;

      // Then
      const errorState = states.find((state) => state.presence === PlayerPresence.ERROR);
      expect(errorState?.fileCount).toBe(2);
      expect((console.error as jest.Mock).mock.calls.length).toBeGreaterThan(0);
      (console.error as jest.Mock).mockClear();
      player.close();
    });
  });

  describe("sourceFiles", () => {
    it("should transition single-file sourceFiles from loading to ready with start/end", async () => {
      // Given
      const source = new TestSource();
      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "mcap-local-file",
        fileCount: 1,
        sourceFiles: [
          { id: "file-0", name: "drive.mcap", sizeBytes: 1024, format: "MCAP", status: "loading" },
        ],
      });

      // When
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      const states = await store.done;

      // Then
      expect(states[0]?.sourceFiles).toEqual([
        { id: "file-0", name: "drive.mcap", sizeBytes: 1024, format: "MCAP", status: "loading" },
      ]);
      const finalFiles = states[states.length - 1]?.sourceFiles;
      expect(finalFiles).toEqual([
        {
          id: "file-0",
          name: "drive.mcap",
          sizeBytes: 1024,
          format: "MCAP",
          startTime: { sec: 0, nsec: 0 },
          endTime: { sec: 1, nsec: 0 },
          status: "ready",
        },
      ]);
      expect(Object.isFrozen(finalFiles)).toBe(true);
    });

    it("should preserve initial format when merging multi-file initResult.sourceFiles", async () => {
      // Given
      const source = new TestSource();
      source.initialize = async () => ({
        start: { sec: 0, nsec: 0 },
        end: { sec: 10, nsec: 0 },
        topics: [],
        topicStats: new Map(),
        datatypes: new Map(),
        profile: "ros2",
        alerts: [],
        publishersByTopic: new Map(),
        sourceFiles: [
          {
            id: "file-0",
            name: "a.mcap",
            startTime: { sec: 0, nsec: 0 },
            endTime: { sec: 5, nsec: 0 },
            status: "ready",
          },
          {
            id: "file-1",
            name: "b.mcap",
            startTime: { sec: 5, nsec: 0 },
            endTime: { sec: 10, nsec: 0 },
            status: "ready",
          },
        ],
      });
      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "mcap-local-file",
        fileCount: 2,
        sourceFiles: [
          { id: "file-0", name: "a.mcap", format: "MCAP", status: "loading" },
          { id: "file-1", name: "b.mcap", format: "MCAP", status: "loading" },
        ],
      });

      // When
      const store = new PlayerStateStore(4);
      player.setListener(async (state) => {
        await store.add(state);
      });
      const states = await store.done;

      // Then
      expect(states[states.length - 1]?.sourceFiles).toEqual([
        {
          id: "file-0",
          name: "a.mcap",
          format: "MCAP",
          startTime: { sec: 0, nsec: 0 },
          endTime: { sec: 5, nsec: 0 },
          status: "ready",
        },
        {
          id: "file-1",
          name: "b.mcap",
          format: "MCAP",
          startTime: { sec: 5, nsec: 0 },
          endTime: { sec: 10, nsec: 0 },
          status: "ready",
        },
      ]);
    });

    it("should mark sourceFiles as error when initialization fails", async () => {
      // Given
      const source = new TestSource();
      source.initialize = async () => {
        throw new Error("corrupt footer");
      };
      const player = new IterablePlayer({
        source,
        enablePreload: false,
        sourceId: "mcap-local-file",
        fileCount: 1,
        sourceFiles: [{ id: "file-0", name: "bad.mcap", format: "MCAP", status: "loading" }],
      });

      // When
      const store = new PlayerStateStore(2);
      player.setListener(async (state) => {
        await store.add(state);
      });
      const states = await store.done;

      // Then
      expect(states[states.length - 1]?.sourceFiles).toEqual([
        {
          id: "file-0",
          name: "bad.mcap",
          format: "MCAP",
          status: "error",
          errorMessage: "Error initializing: corrupt footer",
        },
      ]);
      (console.error as jest.Mock).mockClear();
    });
  });
});
