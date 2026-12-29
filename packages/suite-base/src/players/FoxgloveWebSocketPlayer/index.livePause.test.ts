// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  BinaryOpcode,
  Channel,
  MessageData,
  ServerCapability,
  ServerInfo,
  StatusLevel,
} from "@foxglove/ws-protocol";

import { fromMillis } from "@lichtblick/rostime";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import { MessageEvent, PlayerState } from "@lichtblick/suite-base/players/types";
import { HIGH_FREQUENCY_ALERT } from "@lichtblick/suite-base/players/utils/constants";
import { BasicBuilder } from "@lichtblick/test-builders";

import FoxgloveWebSocketPlayer from "./index";

type Handler = (...args: unknown[]) => void;

class MockFoxgloveClient {
  #handlers = new Map<string, Handler[]>();
  #nextSubscriptionId = 0;

  public on(event: string, handler: Handler): void {
    this.#handlers.set(event, [...(this.#handlers.get(event) ?? []), handler]);
  }

  public emit(event: string, ...args: unknown[]): void {
    for (const handler of this.#handlers.get(event) ?? []) {
      handler(...args);
    }
  }

  public subscribe(): number {
    return this.#nextSubscriptionId++;
  }

  public unsubscribe(): void {}
  public close(): void {}
}

const mockClients: MockFoxgloveClient[] = [];

jest.mock("@foxglove/ws-protocol", () => ({
  ...jest.requireActual("@foxglove/ws-protocol"),
  FoxgloveClient: Object.assign(
    jest.fn().mockImplementation(() => {
      const client = new MockFoxgloveClient();
      mockClients.push(client);
      return client;
    }),
    { SUPPORTED_SUBPROTOCOL: "foxglove.websocket.v1" },
  ),
}));
jest.mock("./WorkerSocketAdapter");

const textEncoder = new TextEncoder();

function buildServerInfo(capabilities: string[] = []): ServerInfo {
  return { op: "serverInfo", name: BasicBuilder.string(), capabilities, sessionId: "session" };
}

function buildJsonChannel(topic: string): Channel {
  return {
    id: 1,
    topic,
    encoding: "json",
    schemaName: BasicBuilder.string(),
    schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
    schemaEncoding: "jsonschema",
  };
}

function buildMessageData(value: number): MessageData {
  return {
    op: BinaryOpcode.MESSAGE_DATA,
    subscriptionId: 0,
    timestamp: 0n,
    data: textEncoder.encode(JSON.stringify({ value })),
  };
}

async function flushEmits(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const RECONNECT_DELAY_MS = 3000;

/** Closes the connection and reconnects to the same session, returning the new client. */
function reconnectToSameSession(
  client: MockFoxgloveClient,
  serverCapabilities: string[],
): MockFoxgloveClient {
  jest.useFakeTimers();
  client.emit("close", {});
  // The expected "Connection failed" alert is logged via console.error.
  (console.error as jest.Mock).mockClear();
  jest.advanceTimersByTime(RECONNECT_DELAY_MS);
  jest.useRealTimers();
  const newClient = mockClients.at(-1)!;
  newClient.emit("open");
  newClient.emit("serverInfo", buildServerInfo(serverCapabilities));
  return newClient;
}

async function setup({ serverCapabilities }: { serverCapabilities?: string[] } = {}) {
  const topic = `/${BasicBuilder.string()}`;
  const states: PlayerState[] = [];
  const player = new FoxgloveWebSocketPlayer({
    url: "ws://localhost:8765",
    metricsCollector: new NoopMetricsCollector(),
    sourceId: "foxglove-websocket",
  });
  const client = mockClients.at(-1)!;
  player.setListener(async (state) => {
    states.push(state);
  });
  client.emit("open");
  client.emit("serverInfo", buildServerInfo(serverCapabilities));
  client.emit("advertise", [buildJsonChannel(topic)]);
  player.setSubscriptions([{ topic }]);
  await flushEmits();

  const emittedMessages = (fromIndex: number): MessageEvent[] =>
    states.slice(fromIndex).flatMap((state) => state.activeData?.messages ?? []);

  return { player, client, states, emittedMessages, topic };
}

describe("FoxgloveWebSocketPlayer", () => {
  const originalWorker = global.Worker;

  beforeAll(() => {
    // Makes the player use the mocked WorkerSocketAdapter instead of a real WebSocket.
    Object.defineProperty(global, "Worker", { value: jest.fn(), writable: true });
  });

  afterAll(() => {
    Object.defineProperty(global, "Worker", { value: originalWorker, writable: true });
  });

  afterEach(() => {
    mockClients.length = 0;
  });

  describe("pausePlayback", () => {
    it("should report that playback is paused", async () => {
      // Given
      const { player, states } = await setup();

      // When
      player.pausePlayback();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.isPlaying).toBe(false);
    });

    it("should discard messages received while paused", async () => {
      // Given
      const { player, client, states, emittedMessages } = await setup();
      player.pausePlayback();
      await flushEmits();
      const pausedStateIndex = states.length;

      // When
      client.emit("message", buildMessageData(BasicBuilder.number()));
      player.startPlayback();
      await flushEmits();

      // Then
      expect(emittedMessages(pausedStateIndex)).toEqual([]);
    });

    it("should count messages received while paused in the topic stats", async () => {
      // Given
      const { player, client, states, topic } = await setup();
      player.pausePlayback();
      await flushEmits();

      // When
      client.emit("message", buildMessageData(BasicBuilder.number()));
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.topicStats.get(topic)?.numMessages).toBe(1);
    });

    it("should freeze the current time while paused", async () => {
      // Given
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_000);
      const { player, client, states } = await setup();
      player.pausePlayback();
      await flushEmits();

      // When
      nowSpy.mockReturnValue(5_000);
      client.emit("status", {
        op: "status",
        level: StatusLevel.INFO,
        message: BasicBuilder.string(),
      });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.currentTime).toEqual(fromMillis(1_000));
    });

    it("should not signal a seek while paused when the server clock goes backwards", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime;
      player.pausePlayback();

      // When
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforePause);
    });

    it("should keep the pause and the frozen time when reconnecting to the same session", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      player.pausePlayback();
      await flushEmits();

      // When
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      newClient.emit("status", {
        op: "status",
        level: StatusLevel.INFO,
        message: BasicBuilder.string(),
      });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        currentTime: fromMillis(10_000),
      });
    });

    it("should defer the seek while paused when the server clock went backwards across a reconnect", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime;
      player.pausePlayback();
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        lastSeekTime: lastSeekTimeBeforePause,
      });
    });

    it.each([
      { direction: "forward", timestamp: 20_000_000_000n },
      { direction: "backwards", timestamp: 1_000_000_000n },
    ])("should keep the start and end times at the frozen time when the first clock after a reconnect moves $direction", async ({
      timestamp,
    }) => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      player.pausePlayback();
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        startTime: fromMillis(10_000),
        endTime: fromMillis(10_000),
        currentTime: fromMillis(10_000),
      });
    });

    it("should keep the time known when pausing if the clock goes backwards before the paused state is emitted", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      let releaseListener: (() => void) | undefined;
      // Holds each emit until released, like a listener still rendering the previous frame.
      player.setListener(async (state) => {
        states.push(state);
        await new Promise<void>((resolve) => {
          releaseListener = resolve;
        });
      });
      player.pausePlayback();
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });

      // When
      releaseListener?.();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        currentTime: fromMillis(10_000),
      });
    });

    it("should resume without the previous session's frozen time when a new session starts while paused", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      player.pausePlayback();
      await flushEmits();

      // When
      client.emit("serverInfo", {
        ...buildServerInfo([ServerCapability.time]),
        sessionId: BasicBuilder.string(),
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: true,
        currentTime: fromMillis(1_000),
        endTime: fromMillis(1_000),
      });
    });
  });

  describe("startPlayback", () => {
    it("should emit messages received after resuming", async () => {
      // Given
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_000);
      const { player, client, states, emittedMessages } = await setup();
      player.pausePlayback();
      await flushEmits();
      nowSpy.mockReturnValue(60_000);
      player.startPlayback();
      await flushEmits();
      const resumedStateIndex = states.length;
      const value = BasicBuilder.number();

      // When
      client.emit("message", buildMessageData(value));
      await flushEmits();

      // Then
      expect(emittedMessages(resumedStateIndex).map((msg) => msg.message)).toEqual([{ value }]);
    });

    it("should signal the seek on resume when the server clock went backwards while paused", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime ?? 0;
      player.pausePlayback();
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });

      // When
      player.startPlayback();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforePause + 1);
    });

    it("should signal the seek on resume when the server clock went backwards across a reconnect while paused", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime ?? 0;
      player.pausePlayback();
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });

      // When
      player.startPlayback();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforePause + 1);
    });

    it("should signal the seek when the first clock after a paused reconnect went backwards and playback resumed before it", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime ?? 0;
      player.pausePlayback();
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      player.startPlayback();
      await flushEmits();

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforePause + 1);
    });

    it("should keep the last server time after resuming until the first clock after a reconnect", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      player.pausePlayback();
      await flushEmits();
      reconnectToSameSession(client, [ServerCapability.time]);

      // When
      player.startPlayback();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: true,
        currentTime: fromMillis(10_000),
      });
    });

    it("should keep the paused time when pausing again before the first clock after a reconnect", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      player.pausePlayback();
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      player.startPlayback();
      player.pausePlayback();
      await flushEmits();

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        currentTime: fromMillis(10_000),
      });
    });

    it("should signal the seek when resuming twice before the first clock after a reconnect went backwards", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime ?? 0;
      player.pausePlayback();
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      player.startPlayback();
      player.pausePlayback();
      player.startPlayback();
      await flushEmits();

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforePause + 1);
    });

    it("should signal a rewind only once when it happened before a reconnect and playback resumed before the next clock", async () => {
      // Given
      const { player, client, states } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforePause = states.at(-1)?.activeData?.lastSeekTime ?? 0;
      player.pausePlayback();
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      player.startPlayback();
      await flushEmits();

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_500_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforePause + 1);
    });
  });

  describe("reconnecting to the same session", () => {
    it("should signal a seek when the server clock went backwards across the reconnect", async () => {
      // Given
      const { client, states } = await setup({ serverCapabilities: [ServerCapability.time] });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const lastSeekTimeBeforeReconnect = states.at(-1)?.activeData?.lastSeekTime ?? 0;
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);

      // When
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.lastSeekTime).toBe(lastSeekTimeBeforeReconnect + 1);
    });

    it("should keep the last server time until the first clock after the reconnect", async () => {
      // Given
      const { client, states } = await setup({ serverCapabilities: [ServerCapability.time] });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();

      // When
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      newClient.emit("status", {
        op: "status",
        level: StatusLevel.INFO,
        message: BasicBuilder.string(),
      });
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.currentTime).toEqual(fromMillis(10_000));
    });

    it("should keep a message received before the first clock when that clock went backwards", async () => {
      // Given
      const { player, client, states, emittedMessages, topic } = await setup({
        serverCapabilities: [ServerCapability.time],
      });
      client.emit("time", { op: BinaryOpcode.TIME, timestamp: 10_000_000_000n });
      await flushEmits();
      const newClient = reconnectToSameSession(client, [ServerCapability.time]);
      newClient.emit("advertise", [buildJsonChannel(topic)]);
      let releaseListener: (() => void) | undefined;
      // Holds each emit until released, like a listener still rendering the previous frame.
      player.setListener(async (state) => {
        states.push(state);
        await new Promise<void>((resolve) => {
          releaseListener = resolve;
        });
      });
      const heldStateIndex = states.length;
      const value = BasicBuilder.number();
      newClient.emit("message", buildMessageData(value));
      newClient.emit("time", { op: BinaryOpcode.TIME, timestamp: 1_000_000_000n });

      // When
      releaseListener?.();
      await flushEmits();

      // Then
      expect(emittedMessages(heldStateIndex)).toEqual([
        expect.objectContaining({ message: { value }, receiveTime: fromMillis(1_000) }),
      ]);
    });
  });

  describe("high frequency detection", () => {
    it("should not report a high frequency topic because of the messages counted while paused", async () => {
      // Given
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_000);
      const { player, client, states } = await setup();
      // One second of messages at 10 Hz, then a ten second pause at the same rate.
      for (let index = 1; index <= 10; index++) {
        nowSpy.mockReturnValue(1_000 + index * 100);
        client.emit("message", buildMessageData(index));
        await flushEmits();
      }
      player.pausePlayback();
      for (let index = 1; index <= 100; index++) {
        client.emit("message", buildMessageData(index));
      }
      await flushEmits();
      let releaseListener: (() => void) | undefined;
      // Holds each emit until released, so the resume is not emitted before the next message.
      player.setListener(async (state) => {
        states.push(state);
        await new Promise<void>((resolve) => {
          releaseListener = resolve;
        });
      });
      player.startPlayback();
      nowSpy.mockReturnValue(12_100);

      // When
      client.emit("message", buildMessageData(BasicBuilder.number()));
      releaseListener?.();
      await flushEmits();

      // Then
      expect(states.at(-1)?.alerts).not.toContainEqual(
        expect.objectContaining({ message: HIGH_FREQUENCY_ALERT.message }),
      );
    });
  });
});
