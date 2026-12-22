// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Channel, ServerCapability, ServerInfo } from "@foxglove/ws-protocol";

import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import { PlayerState } from "@lichtblick/suite-base/players/types";
import { BasicBuilder, defaults } from "@lichtblick/test-builders";

import { GET_ALL_PARAMS_PERIOD_MS } from "./constants";
import FoxgloveWebSocketPlayer from "./index";

type ClientEventHandler = (...args: unknown[]) => void;

// Handlers registered by the player on the most recently created FoxgloveClient.
const mockClientHandlers = new Map<string, ClientEventHandler>();
const mockGetParameters = jest.fn();

jest.mock("@foxglove/ws-protocol", () => {
  const actual: Record<string, unknown> = jest.requireActual("@foxglove/ws-protocol");
  class MockFoxgloveClient {
    public static SUPPORTED_SUBPROTOCOL = "foxglove.websocket.v1";
    public on(event: string, handler: ClientEventHandler): void {
      mockClientHandlers.set(event, handler);
    }
    public close(): void {}
    public subscribe(): number {
      return 0;
    }
    public getParameters(): void {
      mockGetParameters();
    }
  }
  return { ...actual, FoxgloveClient: MockFoxgloveClient };
});

const RECONNECT_DELAY_MS = 3000;
const originalWebSocket = globalThis.WebSocket;

function emitClientEvent(event: string, ...args: unknown[]): void {
  const handler = mockClientHandlers.get(event);
  if (!handler) {
    throw new Error(`No handler registered for client event "${event}"`);
  }
  handler(...args);
}

function buildServerInfo(props: Partial<ServerInfo> = {}): ServerInfo {
  return defaults<ServerInfo>(props, {
    op: "serverInfo",
    name: BasicBuilder.string(),
    capabilities: [],
    supportedEncodings: [],
    sessionId: BasicBuilder.string(),
  });
}

function buildJsonChannel(props: Partial<Channel> = {}): Channel {
  return defaults<Channel>(props, {
    id: BasicBuilder.number(),
    topic: `/${BasicBuilder.string()}`,
    encoding: "json",
    schemaName: BasicBuilder.string(),
    schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
  });
}

// Resolves after all pending promise callbacks (e.g. debounced state emissions) have run.
async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("FoxgloveWebSocketPlayer", () => {
  let players: FoxgloveWebSocketPlayer[];

  function createPlayer(): FoxgloveWebSocketPlayer {
    const player = new FoxgloveWebSocketPlayer({
      url: `ws://${BasicBuilder.string()}:8765`,
      metricsCollector: new NoopMetricsCollector(),
      sourceId: BasicBuilder.string(),
    });
    players.push(player);
    return player;
  }

  function listenToStates(player: FoxgloveWebSocketPlayer): () => PlayerState | undefined {
    let lastState: PlayerState | undefined;
    player.setListener(async (state) => {
      lastState = state;
    });
    return () => lastState;
  }

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    players = [];
    mockClientHandlers.clear();
    mockGetParameters.mockClear();
    // `Worker` is undefined in the jest environment, so the player connects through WebSocket.
    globalThis.WebSocket = jest.fn() as unknown as typeof WebSocket;
  });

  afterEach(() => {
    for (const player of players) {
      player.close();
    }
    jest.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
  });

  describe("serverInfo", () => {
    it("should keep datatypes of advertised channels when the server starts a new session", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const channel = buildJsonChannel();
      const newSessionId = BasicBuilder.string();
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [channel]);

      // When
      emitClientEvent("serverInfo", buildServerInfo({ sessionId: newSessionId }));
      await flushPromises();

      // Then
      const lastState = getLastState();
      expect(lastState?.playerId).toBe(newSessionId);
      expect(lastState?.activeData?.topics).toEqual([
        { name: channel.topic, schemaName: channel.schemaName },
      ]);
      expect(lastState?.activeData?.datatypes.has(channel.schemaName)).toBe(true);
    });

    it("should poll parameters with a single interval when the server starts a new session", () => {
      // Given
      createPlayer();
      const capabilities = [ServerCapability.parameters];
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo({ capabilities }));

      // When
      emitClientEvent("serverInfo", buildServerInfo({ capabilities }));
      mockGetParameters.mockClear();
      jest.advanceTimersByTime(GET_ALL_PARAMS_PERIOD_MS);

      // Then
      expect(mockGetParameters).toHaveBeenCalledTimes(1);
    });

    it("should stop polling parameters after close when the server started a new session", () => {
      // Given
      const player = createPlayer();
      const capabilities = [ServerCapability.parameters];
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo({ capabilities }));
      emitClientEvent("serverInfo", buildServerInfo({ capabilities }));
      mockGetParameters.mockClear();

      // When
      player.close();
      jest.advanceTimersByTime(GET_ALL_PARAMS_PERIOD_MS);

      // Then
      expect(mockGetParameters).not.toHaveBeenCalled();
    });
  });

  describe("reconnect", () => {
    it("should clear datatypes of previously advertised channels when the connection is re-opened", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const channel = buildJsonChannel();
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [channel]);
      emitClientEvent("close", {});
      // The expected "Connection failed" alert is logged via console.error.
      (console.error as jest.Mock).mockClear();
      jest.advanceTimersByTime(RECONNECT_DELAY_MS);

      // When
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      await flushPromises();

      // Then
      expect(getLastState()?.activeData?.datatypes.has(channel.schemaName)).toBe(false);
    });
  });
});
