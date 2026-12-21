/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Immutable, MessageEvent } from "@lichtblick/suite";
import FakePlayer from "@lichtblick/suite-base/components/MessagePipeline/FakePlayer";
import { PlayerState, SubscribePayload } from "@lichtblick/suite-base/players/types";

import { createMessagePipelineStore, defaultPlayerState } from "./store";

describe("createMessagePipelineStore", () => {
  it.each([false, true])(
    "reconstructs only the new converted subscriber (snapshot delayed: %s)",
    (delayed) => {
      let snapshot: readonly MessageEvent[] | undefined;
      const player = Object.assign(new FakePlayer(), {
        getSubscriptionSnapshot: jest.fn((subscription: Immutable<SubscribePayload>) =>
          subscription.channelIds?.includes("converted") === true ? snapshot : undefined,
        ),
      });
      const store = createMessagePipelineStore({
        promisesToWaitForRef: { current: [] },
        initialPlayer: player,
      });
      const subscription = { topic: "/scene", channelIds: ["converted"] };
      const makeMessage = (sec: number): MessageEvent => ({
        topic: "/scene",
        channelId: "converted",
        schemaName: "SceneUpdate",
        message: { sec },
        receiveTime: { sec, nsec: 0 },
        sizeInBytes: 1,
        origin: { kind: "converted", converterId: "converter", sourceSchemaName: "Input" },
      });
      const past = makeMessage(0);
      const current = makeMessage(20);
      const native: MessageEvent = {
        ...current,
        channelId: "native",
        origin: undefined,
        receiveTime: { sec: 20, nsec: 1 },
      };
      const playerState: PlayerState = {
        ...defaultPlayerState(),
        activeData: {
          messages: [current, native],
          topics: [],
          topicStats: new Map(),
          datatypes: new Map(),
          currentTime: current.receiveTime,
          startTime: past.receiveTime,
          endTime: { sec: 30, nsec: 0 },
          isPlaying: false,
          speed: 1,
          totalBytesReceived: 0,
          lastSeekTime: 1,
        },
      };
      store.getState().public.setSubscriptions("existing", [subscription]);
      snapshot = [current];
      store.getState().dispatch({ type: "update-player-state", playerState });

      snapshot = delayed ? undefined : [past, current];
      store.getState().public.setSubscriptions("new", [
        { ...subscription, channelIds: ["converted", "native"] },
      ]);
      snapshot = [past, current];
      if (delayed) {
        store.getState().dispatch({
          type: "update-player-state",
          playerState: { ...playerState, activeData: { ...playerState.activeData!, messages: [current, native] } },
        });
      }
      expect(store.getState().public.messageEventsBySubscriberId.get("new")).toEqual([past, current, native]);
      expect(store.getState().public.messageEventsBySubscriberId.get("existing")).toEqual([current]);
      expect(store.getState().public.playerState.activeData?.messages).toEqual([current, native]);

      const next = makeMessage(21);
      store.getState().dispatch({
        type: "update-player-state",
        playerState: { ...playerState, activeData: { ...playerState.activeData!, messages: [next] } },
      });
      expect(store.getState().public.messageEventsBySubscriberId.get("new")).toEqual([next]);
      expect(store.getState().public.messageEventsBySubscriberId.get("existing")).toEqual([next]);

      snapshot = [past, next];
      store.getState().dispatch({
        type: "update-player-state",
        playerState: {
          ...playerState,
          activeData: { ...playerState.activeData!, lastSeekTime: 2, messages: [] },
        },
      });
      expect(store.getState().public.messageEventsBySubscriberId.get("existing")).toEqual([past, next]);
      expect(store.getState().public.messageEventsBySubscriberId.get("new")).toEqual([past, next]);
      expect(store.getState().pendingSnapshotsBySubscriberId.has("existing")).toBe(false);
      expect(store.getState().public.playerState.activeData?.messages).toEqual([]);
    },
  );

  it("routes channels independently and replays a channel switch within one topic", () => {
    const store = createMessagePipelineStore({
      promisesToWaitForRef: { current: [] },
      initialPlayer: undefined,
    });
    const state = store.getState();
    state.public.setSubscriptions("all", [{ topic: "/shared" }]);
    state.public.setSubscriptions("one", [{ topic: "/shared", channelIds: ["first"] }]);
    const messages = ["first", "second"].map((channelId) => ({
      topic: "/shared",
      channelId,
      schemaName: "schema",
      message: channelId,
      receiveTime: { sec: 1, nsec: 0 },
      sizeInBytes: 1,
    }));
    const playerState: PlayerState = {
      ...defaultPlayerState(),
      activeData: {
        messages,
        topics: [],
        topicStats: new Map(),
        datatypes: new Map(),
        currentTime: { sec: 1, nsec: 0 },
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 2, nsec: 0 },
        isPlaying: false,
        speed: 1,
        totalBytesReceived: 0,
        lastSeekTime: 1,
      },
    };
    state.dispatch({ type: "update-player-state", playerState });
    expect(store.getState().public.messageEventsBySubscriberId.get("one")).toEqual([messages[0]]);
    expect(store.getState().public.messageEventsBySubscriberId.get("all")).toEqual(messages);
    state.public.setSubscriptions("one", [{ topic: "/shared", channelIds: ["second"] }]);
    expect(store.getState().public.messageEventsBySubscriberId.get("one")).toEqual([messages[1]]);
    state.public.setSubscriptions("both", [{ topic: "/shared" }]);
    expect(store.getState().public.messageEventsBySubscriberId.get("both")).toEqual(messages);

    // A seek invalidates every cached channel, including channels absent from the next frame.
    state.dispatch({
      type: "update-player-state",
      playerState: {
        ...playerState,
        activeData: { ...playerState.activeData!, lastSeekTime: 2, messages: [] },
      },
    });
    state.public.setSubscriptions("after-seek", [{ topic: "/shared" }]);
    expect(store.getState().public.messageEventsBySubscriberId.get("after-seek")).toBeUndefined();
  });

  it("passes channel selection to point-in-time reads and rejects another channel", async () => {
    const player = new FakePlayer() as FakePlayer & { getBackfillMessages: jest.Mock };
    player.getBackfillMessages = jest.fn().mockResolvedValue([
      {
        topic: "/shared",
        channelId: "other",
        schemaName: "schema",
        message: {},
        receiveTime: { sec: 1, nsec: 0 },
        sizeInBytes: 1,
      },
    ]);
    const store = createMessagePipelineStore({
      promisesToWaitForRef: { current: [] },
      initialPlayer: player,
    });
    expect(
      await store.getState().public.getMessageAtTime("/shared", { sec: 1, nsec: 0 }, "selected"),
    ).toBeUndefined();
    expect(player.getBackfillMessages).toHaveBeenCalledWith({
      topics: new Map([["/shared", { topic: "/shared", channelIds: ["selected"] }]]),
      time: { sec: 1, nsec: 0 },
    });
  });
  it("should return undefined when the player does not support backfill lookups", async () => {
    // GIVEN - a store backed by a player that cannot answer backfill lookups
    const store = createMessagePipelineStore({
      promisesToWaitForRef: { current: [] },
      initialPlayer: new FakePlayer(),
    });

    // WHEN - requesting a point-in-time message
    const result = await store.getState().public.getMessageAtTime("/topic", {
      sec: 1,
      nsec: 0,
    });

    // THEN - the store reports that the lookup is unsupported
    expect(result).toBeUndefined();
  });

  it("should return the matching backfill message when the player can resolve messages", async () => {
    // GIVEN - a player that can return multiple backfill messages
    const player = new FakePlayer() as FakePlayer & {
      getBackfillMessages: jest.Mock;
    };
    const matchingMessage = {
      topic: "/topic",
      receiveTime: { sec: 1, nsec: 0 },
      message: { value: 2 },
      schemaName: "schema",
      sizeInBytes: 0,
    };
    const otherMessage = {
      topic: "/other",
      receiveTime: { sec: 1, nsec: 0 },
      message: { value: 1 },
      schemaName: "schema",
      sizeInBytes: 0,
    };
    player.getBackfillMessages = jest.fn().mockResolvedValue([otherMessage, matchingMessage]);
    const store = createMessagePipelineStore({
      promisesToWaitForRef: { current: [] },
      initialPlayer: player,
    });

    // WHEN - requesting the message at a specific time for one topic
    const result = await store.getState().public.getMessageAtTime("/topic", {
      sec: 1,
      nsec: 0,
    });

    // THEN - the store asks for that topic and returns the matching message
    expect(player.getBackfillMessages).toHaveBeenCalledWith({
      topics: new Map([["/topic", { topic: "/topic" }]]),
      time: {
        sec: 1,
        nsec: 0,
      },
    });
    expect(result).toEqual(matchingMessage);
  });
});
