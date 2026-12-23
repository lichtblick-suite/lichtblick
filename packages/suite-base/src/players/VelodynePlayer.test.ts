// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Sockets, UdpRemoteInfo } from "@lichtblick/electron-socket/renderer";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import VelodynePlayer from "@lichtblick/suite-base/players/VelodynePlayer";
import { PlayerState } from "@lichtblick/suite-base/players/types";

jest.mock("@lichtblick/electron-socket/renderer", () => ({
  Sockets: { Create: jest.fn() },
}));

type Handler = (...args: unknown[]) => void;

// A zero-filled packet is inferred as an HDL64E (2600 packets/sec), so one scan at 600 RPM has
// 2600 / 10 = 260 packets.
const PACKET_SIZE = 1206;
const PACKETS_PER_SCAN = 260;
const REMOTE_INFO: UdpRemoteInfo = {
  address: "192.168.1.201",
  family: "IPv4",
  port: 2368,
  size: PACKET_SIZE,
};

async function flushEmits(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("VelodynePlayer", () => {
  let player: VelodynePlayer;
  let socketHandlers: Map<string, Handler>;
  let states: PlayerState[];

  const sendPackets = (count: number) => {
    for (let i = 0; i < count; i++) {
      socketHandlers.get("message")?.(new Uint8Array(PACKET_SIZE), REMOTE_INFO);
    }
  };

  const emittedMessagesSince = (index: number) =>
    states.slice(index).flatMap((state) => state.activeData?.messages ?? []);

  beforeEach(async () => {
    socketHandlers = new Map();
    states = [];
    (Sockets.Create as jest.Mock).mockResolvedValue({
      createUdpSocket: async () => ({
        on: (event: string, handler: Handler) => socketHandlers.set(event, handler),
        bind: jest.fn().mockResolvedValue(undefined),
        dispose: jest.fn().mockResolvedValue(undefined),
      }),
    });
    player = new VelodynePlayer({ metricsCollector: new NoopMetricsCollector() });
    player.setListener(async (state) => {
      states.push(state);
    });
    await flushEmits();
  });

  afterEach(() => {
    player.close();
  });

  describe("pausePlayback", () => {
    it("should report that playback is paused", async () => {
      // Given
      const initialStateCount = states.length;

      // When
      player.pausePlayback();
      await flushEmits();

      // Then
      expect(states.slice(initialStateCount).at(-1)?.activeData?.isPlaying).toBe(false);
    });

    it("should discard packets received while paused", async () => {
      // Given
      player.pausePlayback();
      await flushEmits();
      const pausedStateIndex = states.length;

      // When
      sendPackets(PACKETS_PER_SCAN);
      player.startPlayback();
      await flushEmits();

      // Then
      expect(emittedMessagesSince(pausedStateIndex)).toEqual([]);
    });

    it("should count scans completed while paused in the topic stats", async () => {
      // Given
      player.pausePlayback();
      await flushEmits();

      // When
      sendPackets(PACKETS_PER_SCAN);
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.topicStats.get("/velodyne_points")?.numMessages).toBe(1);
    });

    it("should not complete a scan with packets received before the pause", async () => {
      // Given
      sendPackets(PACKETS_PER_SCAN - 1);
      player.pausePlayback();
      player.startPlayback();
      await flushEmits();
      const resumedStateIndex = states.length;

      // When
      sendPackets(1);
      await flushEmits();

      // Then
      expect(emittedMessagesSince(resumedStateIndex)).toEqual([]);
    });

    it("should emit the cleared socket error when packets arrive while paused", async () => {
      // Given
      player.pausePlayback();
      socketHandlers.get("error")?.(new Error("socket error"));
      await flushEmits();

      // When
      sendPackets(1);
      await flushEmits();

      // Then
      expect(states.at(-1)?.alerts).toEqual([]);
    });

    it("should not emit for packets discarded while paused without a socket error", async () => {
      // Given
      player.pausePlayback();
      await flushEmits();
      const pausedStateCount = states.length;

      // When
      sendPackets(1);
      await flushEmits();

      // Then
      expect(states).toHaveLength(pausedStateCount);
    });
  });

  describe("startPlayback", () => {
    it("should emit scans completed after resuming", async () => {
      // Given
      player.pausePlayback();
      player.startPlayback();
      await flushEmits();
      const resumedStateIndex = states.length;

      // When
      sendPackets(PACKETS_PER_SCAN);
      await flushEmits();

      // Then
      expect(emittedMessagesSince(resumedStateIndex)).toHaveLength(1);
    });

    it("should not complete a scan with packets received while paused", async () => {
      // Given
      player.pausePlayback();
      sendPackets(PACKETS_PER_SCAN - 1);
      player.startPlayback();
      await flushEmits();
      const resumedStateIndex = states.length;

      // When
      sendPackets(1);
      await flushEmits();

      // Then
      expect(emittedMessagesSince(resumedStateIndex)).toEqual([]);
    });
  });
});
