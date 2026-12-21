// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import FakePlayer from "@lichtblick/suite-base/components/MessagePipeline/FakePlayer";
import { PlayerAlert, PlayerState, Topic } from "@lichtblick/suite-base/players/types";
import { nativeChannelId } from "@lichtblick/suite-base/util/channels";
import { BasicBuilder } from "@lichtblick/test-builders";


import { TopicAliasFunctions } from "./StateProcessorFactory";
import { TopicAliasingPlayer } from "./TopicAliasingPlayer";
import { mockMessage, mockPlayerState } from "./mocks";

describe("TopicAliasingPlayer", () => {
  it("maps subscriptions", async () => {
    const fakePlayer = new FakePlayer();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "anh",
        aliasFunction: () => [{ sourceTopicName: "/original_topic_1", name: "/renamed_topic_1" }],
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    player.setListener(async () => {});
    player.setSubscriptions([{ topic: "/renamed_topic_1" }, { topic: "/topic_2" }]);

    // Until topics are set we can't run alias functions so "setSubscriptions" passes the original
    // topics through.
    expect(fakePlayer.subscriptions).toEqual([
      { topic: "/renamed_topic_1" },
      { topic: "/topic_2" },
    ]);

    await fakePlayer.emit(
      mockPlayerState(undefined, {
        topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
      }),
    );

    // After the state emit we have a set of topics and have re-calculated the aliases
    expect(fakePlayer.subscriptions).toEqual([
      { topic: "/original_topic_1" },
      { topic: "/topic_2" },
    ]);
  });

  it("preserves sliced subscriptions", async () => {
    const fakePlayer = new FakePlayer();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "anh",
        aliasFunction: () => [{ sourceTopicName: "/original_topic_1", name: "/renamed_topic_1" }],
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    player.setListener(async () => {});
    player.setSubscriptions([
      { topic: "/renamed_topic_1", fields: ["a", "b"] },
      { topic: "/topic_2", fields: ["c", "d"] },
    ]);
    await fakePlayer.emit(
      mockPlayerState(undefined, {
        topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
      }),
    );
    expect(fakePlayer.subscriptions).toEqual([
      { topic: "/original_topic_1", fields: ["a", "b"] },
      { topic: "/topic_2", fields: ["c", "d"] },
    ]);
  });

  it("maps messages", async () => {
    const fakePlayer = new FakePlayer();
    const message = BasicBuilder.string();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "any",
        aliasFunction: () => [{ sourceTopicName: "/original_topic_1", name: "/renamed_topic_1" }],
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    const listener = jest.fn();
    player.setListener(listener);
    await fakePlayer.emit(
      mockPlayerState(undefined, {
        messages: [
          mockMessage(message, { topic: "/original_topic_1" }),
          mockMessage(message, { topic: "/topic_2" }),
        ],
        topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
      }),
    );

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        activeData: expect.objectContaining({
          messages: [
            mockMessage(message, { topic: "/original_topic_1" }),
            mockMessage(message, { topic: "/renamed_topic_1", channelId: nativeChannelId("/original_topic_1", "schema") }),
            mockMessage(message, { topic: "/topic_2" }),
          ],
          topics: [
            { name: "/original_topic_1", schemaName: "any.schema" },
            {
              name: "/renamed_topic_1",
              aliasedFromName: "/original_topic_1",
              schemaName: "any.schema",
              channelId: nativeChannelId("/original_topic_1", "any.schema"),
            },
          ],
        }),
      }),
    );
  });

  it("marks disallowed mappings as player alerts", async () => {
    const fakePlayer = new FakePlayer();
    const message = BasicBuilder.string();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "ext1",
        aliasFunction: () => [
          { sourceTopicName: "/original_topic_1", name: "/renamed_topic_1" },
          { sourceTopicName: "/original_topic_2", name: "/original_topic_1" },
        ],
      },
      {
        extensionId: "ext2",
        aliasFunction: () => [{ sourceTopicName: "/original_topic_2", name: "/renamed_topic_1" }],
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    let alerts: undefined | PlayerAlert[] = [];
    const listener = async (state: PlayerState) => {
      alerts = state.alerts;
    };
    player.setListener(listener);
    await fakePlayer.emit(
      mockPlayerState(undefined, {
        messages: [mockMessage(message, { topic: "/original_topic_1" })],
        topics: [
          { name: "/original_topic_1", schemaName: "schema1" },
          { name: "/original_topic_2", schemaName: "schema2" },
        ],
      }),
    );

    expect(alerts).toEqual([
      {
        message: "Disallowed topic alias",
        tip: "Extension ext1 aliased topic /original_topic_1 is already present in the data source.",
        severity: "error",
      },
      {
        message: "Disallowed topic alias",
        tip: "Extension ext2 requested duplicate alias from topic /original_topic_2 to topic /renamed_topic_1.",
        severity: "error",
      },
    ]);
  });

  it("maps blocks", async () => {
    const fakePlayer = new FakePlayer();
    const message = BasicBuilder.string();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "any",
        aliasFunction: () => [{ sourceTopicName: "/topic_1", name: "/renamed_topic_1" }],
      },
    ];

    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    const listener = jest.fn();
    player.setListener(listener);

    const topics: Topic[] = [
      { name: "/topic_1", schemaName: "whatever" },
      { name: "/topic_2", schemaName: "whatever" },
    ];

    const state = mockPlayerState(
      {
        progress: {
          fullyLoadedFractionRanges: [],
          messageCache: {
            startTime: { sec: 0, nsec: 1 },
            blocks: [
              {
                messagesByTopic: {
                  "/topic_1": [mockMessage(message, { topic: "/topic_1" })],
                  "/topic_2": [mockMessage(message, { topic: "/topic_2" })],
                },
                sizeInBytes: 0,
              },
            ],
          },
        },
      },
      { topics },
    );
    await fakePlayer.emit(state);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        progress: {
          fullyLoadedFractionRanges: [],
          messageCache: {
            startTime: { sec: 0, nsec: 1 },
            blocks: [
              {
                messagesByTopic: {
                  "/topic_1": [expect.objectContaining({ topic: "/topic_1" })],
                  "/renamed_topic_1": [expect.objectContaining({ topic: "/renamed_topic_1" })],
                  "/topic_2": [expect.objectContaining({ topic: "/topic_2" })],
                },
                sizeInBytes: 0,
              },
            ],
          },
        },
      }),
    );
  });

  it("should pass through backfill lookups without alias translation when requested", async () => {
    // GIVEN - a player whose underlying source can answer backfill lookups directly
    const fakePlayer = new FakePlayer() as FakePlayer & {
      getBackfillMessages: jest.Mock;
    };
    const backfillMessage = mockMessage(BasicBuilder.string(), { topic: "/original_topic_1" });
    const getBackfillMessagesSpy = jest.fn().mockResolvedValue([backfillMessage]);
    fakePlayer.getBackfillMessages = getBackfillMessagesSpy;
    const player = new TopicAliasingPlayer(fakePlayer);
    const topic = BasicBuilder.string();

    // WHEN - looking up a backfill message for a topic alias
    const result = await player.getBackfillMessages({
      topics: new Map([[topic, { topic }]]),
      time: { sec: 0, nsec: 1 },
    });

    // THEN - the request is forwarded unchanged to the underlying player
    expect(getBackfillMessagesSpy).toHaveBeenCalledWith({
      topics: new Map([[topic, { topic }]]),
      time: { sec: 0, nsec: 1 },
    });
    expect(result).toEqual([backfillMessage]);
  });

  it("should return no backfill messages when the wrapped player does not support lookups", async () => {
    // GIVEN - a wrapped player without the optional backfill API
    const player = new TopicAliasingPlayer(new FakePlayer());
    const topic = BasicBuilder.string();

    // WHEN - requesting a point-in-time backfill lookup
    const result = await player.getBackfillMessages({
      topics: new Map([[topic, { topic }]]),
      time: { sec: 0, nsec: 1 },
    });

    // THEN - the wrapper reports that no messages are available
    expect(result).toEqual([]);
  });

  it("should forward batch iterator requests with a range to the wrapped player", () => {
    // GIVEN
    const fakePlayer = new FakePlayer();
    const batchIterator = (async function* () {})();
    const getBatchIteratorSpy = jest
      .spyOn(fakePlayer, "getBatchIterator")
      .mockReturnValue(batchIterator);
    const player = new TopicAliasingPlayer(fakePlayer);
    const topic = BasicBuilder.string();
    const range = { start: { sec: 1, nsec: 0 }, end: { sec: 2, nsec: 0 } };

    // WHEN
    const result = player.getBatchIterator(topic, range);

    // THEN
    expect(getBatchIteratorSpy).toHaveBeenCalledWith(topic, range);
    expect(result).toBe(batchIterator);
  });

  it("provides global variables on startup", async () => {
    const fakePlayer = new FakePlayer();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "any",
        aliasFunction: (args) => [
          { sourceTopicName: "/original_topic_1", name: args.globalVariables["foo"] as string },
        ],
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    player.setGlobalVariables({
      foo: "/bar",
    });
    const listener = jest.fn();
    player.setListener(listener);
    await fakePlayer.emit(
      mockPlayerState(undefined, {
        topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
      }),
    );

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        activeData: expect.objectContaining({
          topics: [
            { name: "/original_topic_1", schemaName: "any.schema" },
            {
              name: "/bar",
              aliasedFromName: "/original_topic_1",
              schemaName: "any.schema",
              channelId: nativeChannelId("/original_topic_1", "any.schema"),
            },
          ],
        }),
      }),
    );
  });

  it("updates when global variables change", async () => {
    const fakePlayer = new FakePlayer();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "any",
        aliasFunction: (args) => {
          if (!("foo" in args.globalVariables)) {
            return [];
          }

          return [
            { sourceTopicName: "/original_topic_1", name: args.globalVariables["foo"] as string },
          ];
        },
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    const listener = jest.fn();
    player.setListener(listener);
    await fakePlayer.emit(
      mockPlayerState(undefined, {
        isPlaying: false,
        topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
      }),
    );

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        activeData: expect.objectContaining({
          topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
        }),
      }),
    );

    listener.mockClear();

    // Setting should re-process the alias functions
    player.setGlobalVariables({
      foo: "/bar",
    });

    await Promise.resolve();

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        activeData: expect.objectContaining({
          topics: [
            { name: "/original_topic_1", schemaName: "any.schema" },
            {
              name: "/bar",
              aliasedFromName: "/original_topic_1",
              schemaName: "any.schema",
              channelId: nativeChannelId("/original_topic_1", "any.schema"),
            },
          ],
        }),
      }),
    );
  });

  it("updates subscriptions when global variable changes update aliases", async () => {
    const fakePlayer = new FakePlayer();
    const mappers: TopicAliasFunctions = [
      {
        extensionId: "some-id",
        aliasFunction: (opt) => {
          // This function skips returning aliases until doMap is set
          if (opt.globalVariables["doMap"] !== true) {
            return [];
          }

          return [{ sourceTopicName: "/original_topic_1", name: "/renamed_topic_1" }];
        },
      },
    ];
    const player = new TopicAliasingPlayer(fakePlayer);
    player.setAliasFunctions(mappers);
    player.setListener(async () => {});
    player.setSubscriptions([{ topic: "/renamed_topic_1" }, { topic: "/topic_2" }]);

    await fakePlayer.emit(
      mockPlayerState(undefined, {
        topics: [{ name: "/original_topic_1", schemaName: "any.schema" }],
      }),
    );

    // After an emit the set of subscriptions is updated since we have a list of topics
    expect(fakePlayer.subscriptions).toEqual([
      { topic: "/renamed_topic_1" },
      { topic: "/topic_2" },
    ]);

    // update the global variables to create an alias
    player.setGlobalVariables({ doMap: true });

    // The set of subscriptions should be updated to remove the aliased-out subscription and
    // include the original topic subscription
    expect(fakePlayer.subscriptions).toEqual([
      { topic: "/original_topic_1" },
      { topic: "/topic_2" },
    ]);
  });

  it("returs the correct metadata", () => {
    const fakePlayer = new FakePlayer();
    const player = new TopicAliasingPlayer(fakePlayer);

    expect(player.getMetadata()).toEqual([
      {
        name: "metadataFake",
        metadata: { key: "value" },
      },
    ]);
  });
});
