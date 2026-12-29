// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Channel, ServerCapability, ServerInfo, Service } from "@foxglove/ws-protocol";

import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import { PlayerState } from "@lichtblick/suite-base/players/types";
import { BasicBuilder, defaults } from "@lichtblick/test-builders";

import { GET_ALL_PARAMS_PERIOD_MS } from "./constants";
import FoxgloveWebSocketPlayer from "./index";

type ClientEventHandler = (...args: unknown[]) => void;

// Handlers registered by the player on the most recently created FoxgloveClient.
const mockClientHandlers = new Map<string, ClientEventHandler>();
const mockGetParameters = jest.fn();
const mockAdvertise = jest.fn();
const mockSendServiceCallRequest = jest.fn();
const mockFetchAsset = jest.fn();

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
    public advertise(...args: unknown[]): number {
      mockAdvertise(...args);
      return 0;
    }
    public sendServiceCallRequest(...args: unknown[]): void {
      mockSendServiceCallRequest(...args);
    }
    public fetchAsset(...args: unknown[]): void {
      mockFetchAsset(...args);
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

const SERVICE_NAME = "/trigger";
const SERVICE_ID = 1;
const OBJECT_SCHEMA = JSON.stringify({ type: "object", properties: {} });

function connectWithService(capabilities: string[] = [ServerCapability.services]): void {
  emitClientEvent("open");
  emitClientEvent("serverInfo", buildServerInfo({ capabilities, supportedEncodings: ["json"] }));
  emitClientEvent("advertiseServices", [
    {
      id: SERVICE_ID,
      name: SERVICE_NAME,
      type: "std_srvs/Trigger",
      request: {
        encoding: "json",
        schemaName: "Request",
        schemaEncoding: "jsonschema",
        schema: OBJECT_SCHEMA,
      },
      response: {
        encoding: "json",
        schemaName: "Response",
        schemaEncoding: "jsonschema",
        schema: OBJECT_SCHEMA,
      },
    },
  ]);
}

function sentCallId(): number {
  return (mockSendServiceCallRequest.mock.calls[0]![0] as { callId: number }).callId;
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
    mockAdvertise.mockClear();
    mockSendServiceCallRequest.mockClear();
    mockFetchAsset.mockClear();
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

    it("should use the replacement definition when a channel is re-advertised with a changed schema in a new session", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const schemaName = BasicBuilder.string();
      const oldChannel = buildJsonChannel({
        id: 1,
        schemaName,
        schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
      });
      const newChannel = buildJsonChannel({
        id: 2,
        topic: oldChannel.topic,
        schemaName,
        schema: '{"type":"object","properties":{"other":{"type":"string"}}}',
      });
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [oldChannel]);
      emitClientEvent("unadvertise", [oldChannel.id]);

      // When
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [newChannel]);
      await flushPromises();

      // Then
      const lastState = getLastState();
      const fieldNames = lastState?.activeData?.datatypes
        .get(schemaName)
        ?.definitions.map((definition) => definition.name);
      expect(fieldNames).toContain("other");
      expect(fieldNames).not.toContain("value");
      expect(lastState?.alerts).not.toContainEqual(
        expect.objectContaining({
          message: `Definition of schema '${schemaName}' has changed during the server's runtime`,
        }),
      );
    });

    it("should accept a replacement schema when a channel restored from a previous session is withdrawn", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const schemaName = BasicBuilder.string();
      const oldChannel = buildJsonChannel({
        id: 1,
        schemaName,
        schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
      });
      const newChannel = buildJsonChannel({
        id: 2,
        topic: oldChannel.topic,
        schemaName,
        schema: '{"type":"object","properties":{"other":{"type":"string"}}}',
      });
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [oldChannel]);
      emitClientEvent("serverInfo", buildServerInfo());

      // When
      emitClientEvent("unadvertise", [oldChannel.id]);
      emitClientEvent("advertise", [newChannel]);
      await flushPromises();

      // Then
      const lastState = getLastState();
      const fieldNames = lastState?.activeData?.datatypes
        .get(schemaName)
        ?.definitions.map((definition) => definition.name);
      expect(fieldNames).toContain("other");
      expect(fieldNames).not.toContain("value");
      expect(lastState?.alerts).not.toContainEqual(
        expect.objectContaining({
          message: `Definition of schema '${schemaName}' has changed during the server's runtime`,
        }),
      );
    });

    it("should keep a carried-over datatype that is still used by a service request when its channel is withdrawn", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const serverInfoProps: Partial<ServerInfo> = {
        capabilities: [ServerCapability.services],
        supportedEncodings: ["json"],
      };
      const channel = buildJsonChannel({
        schemaName: BasicBuilder.string(),
        schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
      });
      const service: Service = {
        id: BasicBuilder.number(),
        name: `/${BasicBuilder.string()}`,
        type: BasicBuilder.string(),
        request: {
          encoding: channel.encoding,
          schemaName: channel.schemaName,
          schemaEncoding: "jsonschema",
          schema: channel.schema,
        },
        response: {
          encoding: "json",
          schemaName: BasicBuilder.string(),
          schemaEncoding: "jsonschema",
          schema: '{"type":"object","properties":{"ok":{"type":"boolean"}}}',
        },
      };
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));
      emitClientEvent("advertise", [channel]);
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));
      emitClientEvent("advertiseServices", [service]);

      // When
      emitClientEvent("unadvertise", [channel.id]);
      await flushPromises();

      // Then
      expect(getLastState()?.activeData?.datatypes.has(channel.schemaName)).toBe(true);
    });

    it("should keep the datatypes of advertised services when the server starts a new session", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const serverInfoProps: Partial<ServerInfo> = {
        capabilities: [ServerCapability.services],
        supportedEncodings: ["json"],
      };
      const requestSchemaName = BasicBuilder.string();
      const responseSchemaName = BasicBuilder.string();
      const service: Service = {
        id: BasicBuilder.number(),
        name: `/${BasicBuilder.string()}`,
        type: BasicBuilder.string(),
        request: {
          encoding: "json",
          schemaName: requestSchemaName,
          schemaEncoding: "jsonschema",
          schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
        },
        response: {
          encoding: "json",
          schemaName: responseSchemaName,
          schemaEncoding: "jsonschema",
          schema: '{"type":"object","properties":{"ok":{"type":"boolean"}}}',
        },
      };
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));
      // An (empty) channel advertisement is needed for the player to emit activeData.
      emitClientEvent("advertise", []);
      emitClientEvent("advertiseServices", [service]);

      // When
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));
      await flushPromises();

      // Then
      const datatypes = getLastState()?.activeData?.datatypes;
      expect(datatypes?.has(requestSchemaName)).toBe(true);
      expect(datatypes?.has(responseSchemaName)).toBe(true);
    });

    it("should accept a replacement schema once the channel and service using a carried-over datatype are withdrawn", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const serverInfoProps: Partial<ServerInfo> = {
        capabilities: [ServerCapability.services],
        supportedEncodings: ["json"],
      };
      const schemaName = BasicBuilder.string();
      const oldChannel = buildJsonChannel({
        id: 1,
        schemaName,
        schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
      });
      const newChannel = buildJsonChannel({
        id: 2,
        topic: oldChannel.topic,
        schemaName,
        schema: '{"type":"object","properties":{"other":{"type":"string"}}}',
      });
      const service: Service = {
        id: BasicBuilder.number(),
        name: `/${BasicBuilder.string()}`,
        type: BasicBuilder.string(),
        request: {
          encoding: oldChannel.encoding,
          schemaName,
          schemaEncoding: "jsonschema",
          schema: oldChannel.schema,
        },
        response: {
          encoding: "json",
          schemaName: BasicBuilder.string(),
          schemaEncoding: "jsonschema",
          schema: '{"type":"object","properties":{"ok":{"type":"boolean"}}}',
        },
      };
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));
      emitClientEvent("advertise", [oldChannel]);
      emitClientEvent("advertiseServices", [service]);
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));

      // When
      emitClientEvent("unadvertise", [oldChannel.id]);
      emitClientEvent("unadvertiseServices", [service.id]);
      emitClientEvent("advertise", [newChannel]);
      await flushPromises();

      // Then
      const lastState = getLastState();
      const fieldNames = lastState?.activeData?.datatypes
        .get(schemaName)
        ?.definitions.map((definition) => definition.name);
      expect(fieldNames).toContain("other");
      expect(fieldNames).not.toContain("value");
      expect(lastState?.alerts).not.toContainEqual(
        expect.objectContaining({
          message: `Definition of schema '${schemaName}' has changed during the server's runtime`,
        }),
      );
      await expect(player.callService(service.name, {})).rejects.toThrow(
        `Tried to call service '${service.name}' that has not been advertised before.`,
      );
    });

    it("should not treat a ROS alias as a reference when the server has no ROS profile", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      // Literal names are required: "demo/msg/Thing" is the ROS full-name alias of "demo/Thing".
      const shortSchemaName = "demo/Thing";
      const fullSchemaName = "demo/msg/Thing";
      const shortNameChannel = buildJsonChannel({
        id: 1,
        schemaName: shortSchemaName,
        schema: '{"type":"object","properties":{"value":{"type":"number"}}}',
      });
      const oldChannel = buildJsonChannel({
        id: 2,
        schemaName: fullSchemaName,
        schema: '{"type":"object","properties":{"old":{"type":"number"}}}',
      });
      const newChannel = buildJsonChannel({
        id: 3,
        topic: oldChannel.topic,
        schemaName: fullSchemaName,
        schema: '{"type":"object","properties":{"replacement":{"type":"string"}}}',
      });
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [shortNameChannel, oldChannel]);
      emitClientEvent("serverInfo", buildServerInfo());

      // When
      emitClientEvent("unadvertise", [oldChannel.id]);
      emitClientEvent("advertise", [newChannel]);
      await flushPromises();

      // Then
      const lastState = getLastState();
      const fieldNames = lastState?.activeData?.datatypes
        .get(fullSchemaName)
        ?.definitions.map((definition) => definition.name);
      expect(fieldNames).toContain("replacement");
      expect(fieldNames).not.toContain("old");
      expect(lastState?.alerts).not.toContainEqual(
        expect.objectContaining({
          message: `Definition of schema '${fullSchemaName}' has changed during the server's runtime`,
        }),
      );
    });

    it("should drop datatypes of withdrawn channels when the server starts a new session", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const channel = buildJsonChannel();
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo());
      emitClientEvent("advertise", [channel]);
      emitClientEvent("unadvertise", [channel.id]);

      // When
      emitClientEvent("serverInfo", buildServerInfo());
      await flushPromises();

      // Then
      expect(getLastState()?.activeData?.datatypes.has(channel.schemaName)).toBe(false);
    });

    it("should not advertise a ROS publication using the schema of a withdrawn channel", async () => {
      // Given
      const player = createPlayer();
      const getLastState = listenToStates(player);
      const serverInfoProps: Partial<ServerInfo> = {
        capabilities: [ServerCapability.clientPublish],
        supportedEncodings: ["ros1"],
      };
      const channel = buildJsonChannel({
        encoding: "ros1",
        schemaEncoding: "ros1msg",
        schemaName: `${BasicBuilder.string()}/${BasicBuilder.string()}`,
        schema: "float64 value",
      });
      const publicationTopic = `/${BasicBuilder.string()}`;
      emitClientEvent("open");
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));
      emitClientEvent("advertise", [channel]);
      emitClientEvent("unadvertise", [channel.id]);
      emitClientEvent("serverInfo", buildServerInfo(serverInfoProps));

      // When
      player.setPublishers([{ topic: publicationTopic, schemaName: channel.schemaName }]);
      await flushPromises();
      // The expected "Unknown message definition" alert is logged via console.warn.
      (console.warn as jest.Mock).mockClear();

      // Then
      expect(mockAdvertise).not.toHaveBeenCalled();
      expect(getLastState()?.alerts).toContainEqual(
        expect.objectContaining({
          message: `Unknown message definition for "${publicationTopic}"`,
        }),
      );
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

    it("should stop polling parameters when a new session does not advertise the parameters capability", () => {
      // Given
      createPlayer();
      emitClientEvent("open");
      emitClientEvent(
        "serverInfo",
        buildServerInfo({ capabilities: [ServerCapability.parameters] }),
      );
      mockGetParameters.mockClear();

      // When
      emitClientEvent("serverInfo", buildServerInfo({ capabilities: [] }));
      jest.advanceTimersByTime(GET_ALL_PARAMS_PERIOD_MS * 3);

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

  describe("callService", () => {
    it("should resolve with the response when the server answers the call", async () => {
      // Given
      const player = createPlayer();
      connectWithService();
      const result = player.callService(SERVICE_NAME, {});

      // When
      emitClientEvent("serviceCallResponse", {
        op: 3,
        serviceId: SERVICE_ID,
        callId: sentCallId(),
        encoding: "json",
        data: new DataView(new TextEncoder().encode('{"success":true}').buffer),
      });

      // Then
      await expect(result).resolves.toEqual({ success: true });
    });

    it("should reject with the server message when the server reports a service call failure", async () => {
      // Given
      const player = createPlayer();
      connectWithService();
      const result = player.callService(SERVICE_NAME, {});
      const message = BasicBuilder.string();

      // When
      emitClientEvent("serviceCallFailure", {
        op: "serviceCallFailure",
        serviceId: SERVICE_ID,
        callId: sentCallId(),
        message,
      });

      // Then
      await expect(result).rejects.toThrow(message);
    });

    it("should reject pending calls when the connection closes", async () => {
      // Given
      const player = createPlayer();
      connectWithService();
      const result = player.callService(SERVICE_NAME, {});

      // When
      emitClientEvent("close", {});
      // The expected "Connection failed" alert is logged via console.error.
      (console.error as jest.Mock).mockClear();

      // Then
      await expect(result).rejects.toThrow("connection closed");
    });

    it("should keep a pending call when an asset response with the same id arrives", async () => {
      // Given
      const player = createPlayer();
      connectWithService([ServerCapability.services, ServerCapability.assets]);
      const result = player.callService(SERVICE_NAME, {});
      const callId = sentCallId();
      const asset = player.fetchAsset(`package://${BasicBuilder.string()}`);
      const requestId = (mockFetchAsset.mock.calls[0]![1] as number | undefined) ?? callId;

      // When
      emitClientEvent("fetchAssetResponse", {
        op: 4,
        requestId,
        status: 0,
        data: new DataView(new Uint8Array([1]).buffer),
      });
      await asset;
      emitClientEvent("serviceCallResponse", {
        op: 3,
        serviceId: SERVICE_ID,
        callId,
        encoding: "json",
        data: new DataView(new TextEncoder().encode('{"success":true}').buffer),
      });

      // Then
      await expect(result).resolves.toEqual({ success: true });
    });
  });
});
