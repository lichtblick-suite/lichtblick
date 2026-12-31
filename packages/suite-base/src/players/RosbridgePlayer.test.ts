// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2020-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { signal } from "@lichtblick/den/async";
import { fromMillis, Time } from "@lichtblick/rostime";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import RosbridgePlayer from "@lichtblick/suite-base/players/RosbridgePlayer";
import { PlayerState } from "@lichtblick/suite-base/players/types";

const headerMessage = ({
  seq,
  stamp: { sec, nsec },
  frame_id,
}: {
  seq: number;
  stamp: Time;
  frame_id: string;
}) => {
  const bytes = Buffer.alloc(16 + frame_id.length);
  bytes.writeUInt32LE(seq, 0);
  bytes.writeUInt32LE(sec, 4);
  bytes.writeUInt32LE(nsec, 8);
  bytes.writeUInt32LE(frame_id.length, 12);
  bytes.write(frame_id, 16);
  return { bytes };
};

const textMessage = ({ text }: { text: string }) => {
  const bytes = Buffer.alloc(4 + text.length);
  bytes.writeUInt32LE(text.length, 0);
  bytes.write(text, 4);
  return { bytes };
};

const clockMessage = ({ clock }: { clock: Time }) => {
  const bytes = Buffer.alloc(8);
  bytes.writeUInt32LE(clock.sec, 0);
  bytes.writeUInt32LE(clock.nsec, 4);
  return { bytes };
};

let workerInstance: MockRosClient;
class MockRosClient {
  public constructor() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    workerInstance = this;
  }

  #topics: string[] = [];
  #types: string[] = [];
  #typedefs_full_text: string[] = [];
  #connectCallback?: () => void;
  #messages: any[] = [];

  public setup({
    topics = [],
    types = [],
    typedefs = [],
    messages = [],
  }: {
    topics?: string[];
    types?: string[];
    typedefs?: string[];
    messages?: any[];
  }) {
    this.#topics = topics;
    this.#types = types;
    this.#typedefs_full_text = typedefs;
    this.#messages = messages;

    this.#connectCallback?.();
  }

  public on(op: string, callback: () => void) {
    if (op === "connection") {
      this.#connectCallback = callback;
    }
  }

  public close() {
    // no-op
  }

  public getTopicsAndRawTypes(callback: (...args: unknown[]) => void) {
    callback({
      topics: this.#topics,
      types: this.#types,
      typedefs_full_text: this.#typedefs_full_text,
    });
  }

  public getMessagesByTopicName(topicName: string): { message: unknown }[] {
    return this.#messages.filter(({ topic }) => topic === topicName);
  }

  public getNodes(callback: (nodes: string[]) => void, _errCb: (error: Error) => void) {
    callback([]);
  }

  public getNodeDetails(
    _node: string,
    callback: (subscriptions: string[], publications: string[], services: string[]) => void,
    _errCb: (error: Error) => void,
  ) {
    callback([], [], []);
  }
}

const topicSubscribers = new Map<string, (message: unknown) => void>();

class MockRosTopic {
  #name: string = "";

  public constructor({ name }: { name: string }) {
    this.#name = name;
  }

  public subscribe(callback: (arg: unknown) => void) {
    topicSubscribers.set(this.#name, callback);
    workerInstance.getMessagesByTopicName(this.#name).forEach(({ message }) => {
      callback(message);
    });
  }
}

jest.mock("@lichtblick/roslibjs", () => {
  return {
    __esModule: true,
    default: {
      Ros: function Ros() {
        return new MockRosClient();
      },
      Topic: function Topic(arg: { name: string }) {
        return new MockRosTopic(arg);
      },
    },
  };
});

describe("RosbridgePlayer", () => {
  let player: RosbridgePlayer;

  beforeEach(() => {
    player = new RosbridgePlayer({
      url: "ws://some-url",
      metricsCollector: new NoopMetricsCollector(),
      sourceId: "rosbridge-websocket",
    });
  });

  afterEach(() => {
    player.close();
  });

  it("subscribes to topics without errors", async () => {
    workerInstance.setup({
      topics: ["/topic/A"],
      types: ["/std_msgs/Header", "rosgraph_msgs/Log"],
      typedefs: [
        `std_msgs/Header header

      ================================================================================
      MSG: std_msgs/Header
      uint32 seq
      time stamp
      string frame_id`,
      ],
    });

    const sig = signal();
    player.setSubscriptions([{ topic: "/topic/A" }]);
    player.setListener(async ({ activeData }) => {
      const { topics } = activeData ?? {};
      if (!topics) {
        return;
      }

      expect(topics).toStrictEqual<typeof topics>([
        { name: "/topic/A", schemaName: "/std_msgs/Header" },
      ]);
      sig.resolve();
    });

    await sig;
  });

  describe("parsedMessages", () => {
    beforeEach(() => {
      workerInstance.setup({
        topics: ["/topic/A", "/topic/B"],
        types: ["/std_msgs/Header", "text", "rosgraph_msgs/Log"],
        typedefs: [
          `std_msgs/Header header

            ================================================================================
            MSG: std_msgs/Header
            uint32 seq
            time stamp
            string frame_id`,
          `string text`,
        ],
        messages: [
          {
            topic: "/topic/A",
            receiveTime: { sec: 100, nsec: 0 },
            message: headerMessage({
              seq: 7643,
              stamp: { sec: 1234, nsec: 5678 },
              frame_id: "someFrameId",
            }),
          },
          {
            topic: "/topic/B",
            receiveTime: { sec: 100, nsec: 0 },
            message: textMessage({ text: "some text" }),
          },
        ],
      });
    });

    it("returns parsedMessages with complex type", async () => {
      player.setSubscriptions([{ topic: "/topic/A" }]);

      const sig = signal();
      player.setListener(async ({ activeData }) => {
        const { messages } = activeData ?? {};
        if (!messages) {
          return;
        }

        expect(messages.length).toBe(1);
        expect(messages[0]?.message).toMatchObject({
          header: {
            seq: 7643,
            stamp: { sec: 1234, nsec: 5678 },
            frame_id: "someFrameId",
          },
        });

        sig.resolve();
      });
      await sig;
    });

    it("returns parsedMessages with basic types", async () => {
      player.setSubscriptions([{ topic: "/topic/B" }]);

      const sig = signal();
      player.setListener(async ({ activeData }) => {
        const { messages } = activeData ?? {};
        if (!messages) {
          return;
        }

        expect(messages.length).toBe(1);
        expect(messages[0]?.message).toMatchObject({
          text: "some text",
        });

        sig.resolve();
      });
      await sig;
    });
  });

  describe("pause", () => {
    const clock: Time = { sec: 1234, nsec: 5678 };

    beforeEach(() => {
      workerInstance.setup({
        topics: ["/topic/B", "/clock"],
        types: ["text", "rosgraph_msgs/Clock", "rosgraph_msgs/Log"],
        typedefs: [`string text`, `time clock`],
        messages: [
          {
            topic: "/topic/B",
            receiveTime: { sec: 100, nsec: 0 },
            message: textMessage({ text: "some text" }),
          },
        ],
      });
    });

    const listenUntilActive = async (): Promise<PlayerState[]> => {
      const states: PlayerState[] = [];
      const sig = signal();
      player.setListener(async (state) => {
        states.push(state);
        if (state.activeData) {
          sig.resolve();
        }
      });
      await sig;
      return states;
    };

    const flushEmits = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    it("should report that playback is paused", async () => {
      // Given
      const states = await listenUntilActive();

      // When
      player.pausePlayback();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.isPlaying).toBe(false);
    });

    it("should discard messages received while paused", async () => {
      // Given
      const states = await listenUntilActive();
      player.pausePlayback();
      const pausedStateIndex = states.length;

      // When
      player.setSubscriptions([{ topic: "/topic/B" }]);
      player.startPlayback();
      await flushEmits();

      // Then
      expect(
        states.slice(pausedStateIndex).flatMap((state) => state.activeData?.messages ?? []),
      ).toEqual([]);
    });

    it("should count messages received while paused in the topic stats", async () => {
      // Given
      const states = await listenUntilActive();
      player.setSubscriptions([{ topic: "/topic/B" }]);
      player.pausePlayback();
      await flushEmits();

      // When
      topicSubscribers.get("/topic/B")?.(textMessage({ text: "some text" }));
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.topicStats.get("/topic/B")?.numMessages).toBe(1);
    });

    it("should keep tracking the /clock time while paused", async () => {
      // Given
      const states = await listenUntilActive();
      player.pausePlayback();

      // When
      topicSubscribers.get("/clock")?.(clockMessage({ clock }));
      player.startPlayback();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData?.currentTime).toEqual(clock);
    });

    it("should freeze the time when pausing while the listener is busy", async () => {
      // Given
      const states = await listenUntilActive();
      const pauseTimeMs = Date.now();
      const now = jest.spyOn(Date, "now").mockReturnValue(pauseTimeMs);
      let releaseListener: (() => void) | undefined;
      // Holds each emit until released, like a listener still rendering the previous frame.
      player.setListener(async (state) => {
        states.push(state);
        await new Promise<void>((resolve) => {
          releaseListener = resolve;
        });
      });
      await flushEmits();
      player.pausePlayback();
      now.mockReturnValue(pauseTimeMs + 1000);

      // When
      releaseListener?.();
      await flushEmits();

      // Then
      expect(states.at(-1)?.activeData).toMatchObject({
        isPlaying: false,
        currentTime: fromMillis(pauseTimeMs),
      });
    });
  });
});
