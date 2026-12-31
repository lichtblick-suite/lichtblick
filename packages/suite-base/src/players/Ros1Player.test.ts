// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { signal } from "@lichtblick/den/async";
import { Sockets } from "@lichtblick/electron-socket/renderer";
import { RosNode } from "@lichtblick/ros1";
import { fromMillis, Time } from "@lichtblick/rostime";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import Ros1Player from "@lichtblick/suite-base/players/Ros1Player";
import { PlayerState } from "@lichtblick/suite-base/players/types";
import RosTimeBuilder from "@lichtblick/suite-base/testing/builders/RosTimeBuilder";
import { BasicBuilder } from "@lichtblick/test-builders";

jest.mock("@lichtblick/electron-socket/renderer", () => ({
  Sockets: { Create: jest.fn() },
}));
jest.mock("@lichtblick/ros1", () => ({
  RosNode: jest.fn(),
}));
jest.mock("@lichtblick/suite-base/OsContextSingleton", () => ({
  __esModule: true,
  default: { pid: 1 },
}));

type Handler = (...args: unknown[]) => void;

class MockSubscription {
  #handlers = new Map<string, Handler>();

  public on(event: string, handler: Handler): void {
    this.#handlers.set(event, handler);
  }

  public emit(event: string, ...args: unknown[]): void {
    this.#handlers.get(event)?.(...args);
  }
}

const TOPIC = "/chatter";
const CLOCK_TOPIC = "/clock";

function makeMockRosNode() {
  const subscriptions = new Map<string, MockSubscription>();
  return {
    subscriptions,
    publications: new Map(),
    on: jest.fn(),
    start: jest.fn().mockResolvedValue(undefined),
    getPublishedTopics: jest.fn().mockResolvedValue([
      [TOPIC, "std_msgs/String"],
      [CLOCK_TOPIC, "rosgraph_msgs/Clock"],
    ]),
    subscribeAllParams: jest.fn().mockResolvedValue(new Map()),
    getSystemState: jest.fn().mockResolvedValue({
      publishers: new Map(),
      subscribers: new Map(),
      services: new Map(),
    }),
    subscribe: jest.fn(({ topic }: { topic: string }) => {
      const subscription = new MockSubscription();
      subscriptions.set(topic, subscription);
      return subscription;
    }),
    unsubscribe: jest.fn(),
    receivedBytes: jest.fn().mockReturnValue(0),
    shutdown: jest.fn(),
  };
}

describe("Ros1Player", () => {
  let player: Ros1Player;
  let rosNode: ReturnType<typeof makeMockRosNode>;
  let states: PlayerState[];

  const receiveMessage = () => {
    rosNode.subscriptions
      .get(TOPIC)
      ?.emit("message", { data: BasicBuilder.string() }, new Uint8Array(8), undefined);
  };

  const receiveClock = (clock: Time) => {
    rosNode.subscriptions
      .get(CLOCK_TOPIC)
      ?.emit("message", { clock }, new Uint8Array(8), undefined);
  };

  const emittedMessagesSince = (index: number) =>
    states.slice(index).flatMap((state) => state.activeData?.messages ?? []);

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    rosNode = makeMockRosNode();
    (RosNode as unknown as jest.Mock).mockImplementation(() => rosNode);
    (Sockets.Create as jest.Mock).mockResolvedValue({
      createHttpServer: jest.fn().mockResolvedValue({}),
      createServer: jest.fn().mockResolvedValue({ listen: jest.fn().mockResolvedValue(undefined) }),
    });
    states = [];

    const connected = signal();
    player = new Ros1Player({
      url: "http://localhost:11311",
      hostname: "localhost",
      metricsCollector: new NoopMetricsCollector(),
      sourceId: "ros1-socket",
    });
    player.setListener(async (state) => {
      states.push(state);
      if (state.activeData) {
        connected.resolve();
      }
    });
    await connected;
    player.setSubscriptions([{ topic: TOPIC }]);
  });

  afterEach(() => {
    player.close();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  describe("pausePlayback", () => {
    it("should report that playback is paused", async () => {
      // Given
      const initialStateCount = states.length;

      // When
      player.pausePlayback();
      await jest.advanceTimersByTimeAsync(0);

      // Then
      expect(states.slice(initialStateCount).at(-1)?.activeData?.isPlaying).toBe(false);
    });

    it("should discard messages received while paused", async () => {
      // Given
      player.pausePlayback();
      await jest.advanceTimersByTimeAsync(0);
      const pausedStateIndex = states.length;

      // When
      receiveMessage();
      player.startPlayback();
      await jest.advanceTimersByTimeAsync(0);

      // Then
      expect(emittedMessagesSince(pausedStateIndex)).toEqual([]);
    });

    it("should count messages received while paused in the topic stats", async () => {
      // Given
      player.pausePlayback();
      await jest.advanceTimersByTimeAsync(0);

      // When
      receiveMessage();
      await jest.advanceTimersByTimeAsync(0);

      // Then
      expect(states.at(-1)?.activeData?.topicStats.get(TOPIC)?.numMessages).toBe(1);
    });

    it("should keep tracking the /clock time while paused", async () => {
      // Given
      const clock = RosTimeBuilder.time();
      player.pausePlayback();
      await jest.advanceTimersByTimeAsync(0);

      // When
      receiveClock(clock);
      player.startPlayback();
      await jest.advanceTimersByTimeAsync(0);

      // Then
      expect(states.at(-1)?.activeData?.currentTime).toEqual(clock);
    });

    it("should freeze the time when pausing while the listener is busy", async () => {
      // Given
      const pauseTimeMs = Date.now();
      let releaseListener: (() => void) | undefined;
      // Holds each emit until released, like a listener still rendering the previous frame.
      player.setListener(async (state) => {
        states.push(state);
        await new Promise<void>((resolve) => {
          releaseListener = resolve;
        });
      });
      await jest.advanceTimersByTimeAsync(0);
      player.pausePlayback();
      jest.setSystemTime(pauseTimeMs + 1000);

      // When
      releaseListener?.();
      await jest.advanceTimersByTimeAsync(0);

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        currentTime: fromMillis(pauseTimeMs),
      });
    });
  });

  describe("startPlayback", () => {
    it("should emit messages received after resuming", async () => {
      // Given
      player.pausePlayback();
      player.startPlayback();
      await jest.advanceTimersByTimeAsync(0);
      const resumedStateIndex = states.length;

      // When
      receiveMessage();
      await jest.advanceTimersByTimeAsync(0);

      // Then
      expect(emittedMessagesSince(resumedStateIndex)).toHaveLength(1);
    });
  });
});
