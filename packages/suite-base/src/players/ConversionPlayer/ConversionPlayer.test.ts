/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";
import FakePlayer from "@lichtblick/suite-base/components/MessagePipeline/FakePlayer";
import { createMessagePipelineStore } from "@lichtblick/suite-base/components/MessagePipeline/store";
import { IteratorResult } from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";
import {
  mockMessage,
  mockPlayerState,
} from "@lichtblick/suite-base/players/TopicAliasingPlayer/mocks";
import {
  InternalSubscribePayload,
  Player,
  PlayerState,
  Topic,
} from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { convertedChannelId } from "@lichtblick/suite-base/util/channels";

import { ConversionPlayer } from "./ConversionPlayer";

const topics: Topic[] = [{ name: "/objects", channelId: "input", schemaName: "Objects" }];
const outputId = convertedChannelId("input", "scene");
const subscription = { topic: "/objects", channelIds: [outputId] };
const event = (ids: string[], sec: number): MessageEvent =>
  mockMessage(ids, {
    topic: "/objects",
    channelId: "input",
    schemaName: "Objects",
    receiveTime: { sec, nsec: 0 },
  });

it.each([false, true])(
  "forwards sampling only when the converter opts in (%s)",
  async (enabled) => {
    const { player, source, converter, emit } = setup();
    player.setConverters([{ ...converter, supportsLatestPerRenderTick: enabled }]);
    const requested: InternalSubscribePayload = {
      ...subscription,
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: true,
    };
    player.setSubscriptions([requested]);
    await emit([]);
    expect(source.subscriptions[0]?.samplingRequest).toEqual(
      enabled ? requested.samplingRequest : undefined,
    );
  },
);

it("keeps sampling disabled when another subscriber requires all inputs", async () => {
  const { player, source, converter, emit } = setup();
  player.setConverters([{ ...converter, supportsLatestPerRenderTick: true }]);
  const requested: InternalSubscribePayload = {
    ...subscription,
    samplingRequest: { mode: "latest-per-render-tick" },
    samplingAuthorized: true,
  };
  player.setSubscriptions([requested, { topic: "/objects", channelIds: ["input"] }]);
  await emit([]);
  expect(source.subscriptions[0]?.samplingRequest).toBeUndefined();
});

function setup() {
  const source = new FakePlayer();
  const player = new ConversionPlayer(source);
  let previous: string[] = [];
  const calls = jest.fn((message: unknown) => {
    if (!Array.isArray(message) || !message.every((id) => typeof id === "string")) {
      throw new Error("Expected object IDs");
    }
    const output = {
      entities: message,
      deletions: previous.filter((id) => !message.includes(id)),
    };
    previous = message;
    return output;
  });
  const converter: InstalledMessageConverter = {
    converterId: "scene",
    fromSchemaName: "Objects",
    toSchemaName: "foxglove.SceneUpdate",
    converter: calls,
  };
  const states: PlayerState[] = [];
  player.setConverters([converter]);
  player.setListener(async (state) => {
    states.push(state);
  });
  player.setSubscriptions([subscription]);
  const emit = async (
    messages: MessageEvent[],
    extra: Partial<NonNullable<PlayerState["activeData"]>> = {},
  ) => {
    await source.emit(
      mockPlayerState(undefined, {
        topics,
        messages,
        currentTime: messages.at(-1)?.receiveTime ?? { sec: 0, nsec: 0 },
        ...extra,
      }),
    );
  };
  const outputs = () =>
    states.at(-1)?.activeData?.messages.filter((message) => message.channelId === outputId) ?? [];
  return {
    source,
    player,
    converter,
    calls,
    states,
    emit,
    outputs,
  };
}

it("converts once and preserves SceneUpdate deletions when a second consumer attaches", async () => {
  const { player, source, calls, emit, outputs } = setup();
  const first = event(["vehicle"], 1);
  await emit([first]);
  expect(outputs()[0]?.message).toEqual({
    entities: ["vehicle"],
    deletions: [],
  });
  player.setSubscriptions([subscription, subscription]);
  await emit([first]);
  expect(calls).toHaveBeenCalledTimes(1);
  expect(source.subscriptions).toEqual([
    {
      topic: "/objects",
      channelIds: ["input"],
      fields: undefined,
      preloadType: "partial",
      samplingRequest: undefined,
    },
  ]);
  await emit([event([], 2)]);
  expect(outputs()[0]?.message).toEqual({
    entities: [],
    deletions: ["vehicle"],
  });
  expect(calls).toHaveBeenCalledTimes(2);
  expect(player.getSubscriptionSnapshot(subscription)?.map((message) => message.message)).toEqual([
    { entities: [], deletions: ["vehicle"] },
  ]);
});

it("keeps output identities and settings separate for different input channels", async () => {
  const { player, emit, converter, states } = setup();
  const secondId = convertedChannelId("other", "scene");
  player.setConverters([
    {
      ...converter,
      converter: (message, metadata) => ({ message, config: metadata.topicConfig }),
    },
  ]);
  player.setLayout({
    configById: {},
    globalVariables: {},
    playbackConfig: { speed: 1 },
    conversionSettings: { [outputId]: { scale: 2 }, [secondId]: { scale: 3 } },
  });
  player.setSubscriptions([subscription, { topic: "/objects", channelIds: [secondId] }]);
  await emit([event(["first"], 1), { ...event(["second"], 1), channelId: "other" }], {
    topics: [...topics, { ...topics[0]!, channelId: "other" }],
  });
  const converted = states
    .at(-1)
    ?.activeData?.messages.filter((message) => message.origin?.kind === "converted");
  expect(converted?.map(({ channelId, message }) => ({ channelId, message }))).toEqual([
    { channelId: outputId, message: { message: ["first"], config: { scale: 2 } } },
    { channelId: secondId, message: { message: ["second"], config: { scale: 3 } } },
  ]);
});

it("shares historical results without publishing them to active subscribers", async () => {
  const { source, player, emit, outputs, calls } = setup();
  await emit([event(["live"], 10)]);
  const underlying: Player = source;
  jest.spyOn(underlying, "getBatchIterator").mockImplementation(() =>
    (async function* () {
      yield {
        type: "message-event" as const,
        msgEvent: event(["historical"], 1),
      };
      yield { type: "message-event" as const, msgEvent: event([], 2) };
    })(),
  );
  const read = async () => {
    const results: Readonly<IteratorResult>[] = [];
    for await (const result of player.getBatchIterator("/objects", {
      channelId: outputId,
    })!) {
      results.push(result);
    }
    return results;
  };
  const [first, second] = await Promise.all([read(), read()]);
  expect(first).toEqual(second);
  expect(first[0]).toBe(second[0]);
  expect(calls).toHaveBeenCalledTimes(3);
  expect(outputs()[0]?.message).toEqual({ entities: ["live"], deletions: [] });
});

it("reconstructs from preceding input for bounded historical queries", async () => {
  const { source, player, emit } = setup();
  await emit([]);
  const underlying: Player = source;
  const spy = jest.spyOn(underlying, "getBatchIterator").mockImplementation(() =>
    (async function* () {
      yield {
        type: "message-event" as const,
        msgEvent: event(["vehicle"], 1),
      };
      yield { type: "message-event" as const, msgEvent: event([], 2) };
    })(),
  );
  const results: Readonly<IteratorResult>[] = [];
  for await (const result of player.getBatchIterator("/objects", {
    channelId: outputId,
    start: { sec: 2, nsec: 0 },
  })!) {
    results.push(result);
  }
  expect(spy).toHaveBeenCalledWith("/objects", {
    channelId: "input",
    end: undefined,
  });
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    msgEvent: { message: { entities: [], deletions: ["vehicle"] } },
  });
});

it("releases cached outputs when unsubscribed and converts when subscribed again", async () => {
  const { player, emit, calls, outputs } = setup();
  const input = event(["old"], 1);
  await emit([input]);
  player.setSubscriptions([]);
  await emit([input]);
  expect(calls).toHaveBeenCalledTimes(1);
  expect(player.getSubscriptionSnapshot(subscription)).toBeUndefined();
  player.setSubscriptions([subscription]);
  await emit([input]);
  expect(calls).toHaveBeenCalledTimes(2);
  expect(outputs()[0]?.message).toEqual({ entities: ["old"], deletions: [] });
});

it("updates shared configuration without accepting presentation state as conversion input", async () => {
  const { player, emit, converter } = setup();
  const convert = jest.fn<unknown, Parameters<InstalledMessageConverter["converter"]>>(() => ({
    entities: [],
    deletions: [],
  }));
  player.setConverters([{ ...converter, converter: convert }]);
  player.setLayout({
    configById: {},
    globalVariables: {},
    playbackConfig: { speed: 1 },
    conversionSettings: { [outputId]: { scale: 2 } },
  });
  await emit([event([], 1)]);
  expect(convert.mock.calls[0]?.[1]).toMatchObject({
    topicConfig: { scale: 2 },
  });
});

it("applies separate settings to conversion outputs that share an input and callback", async () => {
  const { player, emit, converter, states } = setup();
  const otherId = convertedChannelId("input", "other-converter");
  const convert = jest.fn<unknown, Parameters<InstalledMessageConverter["converter"]>>(
    (message, metadata) => ({ message, config: metadata.topicConfig }),
  );
  player.setConverters([
    { ...converter, converter: convert },
    { ...converter, converterId: "other-converter", converter: convert },
  ]);
  player.setLayout({
    configById: {},
    globalVariables: {},
    playbackConfig: { speed: 1 },
    conversionSettings: { [outputId]: { scale: 2 }, [otherId]: { scale: 3 } },
  });
  player.setSubscriptions([subscription, { topic: "/objects", channelIds: [otherId] }]);
  const input = event(["vehicle"], 1);
  await emit([input]);
  expect(convert).toHaveBeenCalledTimes(2);
  const converted = states
    .at(-1)
    ?.activeData?.messages.filter((message) => message.origin?.kind === "converted");
  expect(converted?.map(({ channelId, message }) => ({ channelId, message }))).toEqual([
    { channelId: outputId, message: { message: ["vehicle"], config: { scale: 2 } } },
    { channelId: otherId, message: { message: ["vehicle"], config: { scale: 3 } } },
  ]);
});

it("keeps using the registered callback across seeks", async () => {
  const { emit, outputs, calls } = setup();
  await emit([event(["before-seek"], 10)]);
  await emit([event(["after-seek"], 1)], { lastSeekTime: 2 });
  expect(outputs()[0]?.message).toEqual({
    entities: ["after-seek"],
    deletions: ["before-seek"],
  });
  expect(calls).toHaveBeenCalledTimes(2);
});

it("converts only delivered seek frames without reading historical inputs", async () => {
  const { player, source, emit, calls, outputs } = setup();
  const underlying: Player = source;
  const read = jest.spyOn(underlying, "getBatchIterator").mockImplementation(() =>
    (async function* () {
      yield {
        type: "message-event" as const,
        msgEvent: event(["historical"], 1),
      };
    })(),
  );
  await emit([event(["first"], 100)], { lastSeekTime: 1 });
  await emit([event(["second"], 80)], { lastSeekTime: 2 });
  await emit([event(["third"], 100)], { lastSeekTime: 3 });
  expect(read).not.toHaveBeenCalled();
  expect(calls).toHaveBeenCalledTimes(3);
  expect(outputs()[0]?.message).toEqual({
    entities: ["third"],
    deletions: ["second"],
  });
  expect(player.getSubscriptionSnapshot(subscription)).toEqual(outputs());
});

it("retains only the latest delivered batch for late subscribers", async () => {
  const { player, emit, outputs } = setup();
  await emit([event(["old"], 1)]);
  await emit([event(["second"], 2), event(["third"], 3)]);
  expect(player.getSubscriptionSnapshot(subscription)).toEqual(outputs());
  expect(player.getSubscriptionSnapshot(subscription)).toHaveLength(2);
});

it("clears stale subscriber snapshots on an empty seek frame without resetting conversion", async () => {
  const { player, emit, states, calls } = setup();
  await emit([event(["old"], 10)], { lastSeekTime: 1 });
  const previousSeekTime = states.at(-1)?.activeData?.lastSeekTime;
  await emit([], { currentTime: { sec: 1, nsec: 0 }, lastSeekTime: 2 });
  expect(player.getSubscriptionSnapshot(subscription)).toBeUndefined();
  expect(states.at(-1)?.activeData?.lastSeekTime).not.toBe(previousSeekTime);
  expect(calls).toHaveBeenCalledTimes(1);
});

it("rebuilds preload outputs when a converted subscription is added", async () => {
  const { source, player, converter, states } = setup();
  const otherId = convertedChannelId("input", "other-converter");
  player.setConverters([converter, { ...converter, converterId: "other-converter" }]);
  const block = {
    messagesByTopic: { "/objects": [event(["cached"], 1)] },
    sizeInBytes: 1,
  };
  const state = mockPlayerState(
    {
      progress: {
        messageCache: { startTime: { sec: 0, nsec: 0 }, blocks: [block] },
      },
    },
    { topics, messages: [] },
  );
  await source.emit(state);
  player.setSubscriptions([subscription, { topic: "/objects", channelIds: [otherId] }]);
  await source.emit(state);
  const cached = states.at(-1)?.progress.messageCache?.blocks[0]?.messagesByTopic["/objects"];
  expect(cached?.map((message) => message.channelId)).toEqual(["input", outputId, otherId]);
});

it("includes requested native channels alongside converted historical channels", async () => {
  const { source, player, emit } = setup();
  await emit([], {
    topics: [...topics, { ...topics[0]!, channelId: "other" }],
  });
  const underlying: Player = source;
  jest.spyOn(underlying, "getBatchIterator").mockImplementation((_topic, options) =>
    (async function* () {
      yield {
        type: "message-event" as const,
        msgEvent: {
          ...event([options?.channelId ?? ""], 1),
          channelId: options?.channelId,
        },
      };
    })(),
  );
  const results: Readonly<IteratorResult>[] = [];
  for await (const result of player.getBatchIterator("/objects", {
    channelIds: [outputId, "other"],
  })!) {
    results.push(result);
  }
  expect(results).toHaveLength(2);
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        msgEvent: expect.objectContaining({ channelId: outputId }),
      }),
      expect.objectContaining({
        msgEvent: expect.objectContaining({ channelId: "other" }),
      }),
    ]),
  );
});

it("converts an original and its alias once and publishes both views", async () => {
  const { emit, player, calls, states } = setup();
  player.setSubscriptions([subscription, { topic: "/alias", channelIds: [outputId] }]);
  const original = event(["vehicle"], 1);
  await emit([original, { ...original, topic: "/alias" }], {
    topics: [...topics, { ...topics[0]!, name: "/alias", aliasedFromName: "/objects" }],
  });
  expect(calls).toHaveBeenCalledTimes(1);
  const converted = states
    .at(-1)
    ?.activeData?.messages.filter((message) => message.channelId === outputId);
  expect(converted?.map((message) => message.topic)).toEqual(["/objects", "/alias"]);
  expect(converted?.[0]?.message).toBe(converted?.[1]?.message);
});

it("distributes the same converted deletion event to 3D and Raw Messages through the real pipeline", async () => {
  const { player, emit, calls } = setup();
  const store = createMessagePipelineStore({
    initialPlayer: player,
    promisesToWaitForRef: { current: [] },
  });
  player.setListener(async (playerState) => {
    store.getState().dispatch({ type: "update-player-state", playerState });
  });
  store.getState().public.setSubscriptions("3D", [subscription]);
  await emit([event(["vehicle"], 1)]);
  store.getState().public.setSubscriptions("Raw Messages", [subscription]);
  await emit([event([], 2)]);
  const delivered = store.getState().public.messageEventsBySubscriberId;
  expect(delivered.get("3D")?.at(-1)?.message).toEqual({
    entities: [],
    deletions: ["vehicle"],
  });
  expect(delivered.get("Raw Messages")?.at(-1)).toBe(delivered.get("3D")?.at(-1));
  expect(calls).toHaveBeenCalledTimes(2);
});
