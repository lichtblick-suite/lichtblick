// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent, Subscription } from "@lichtblick/suite";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { channelCatalog, convertedChannelId } from "@lichtblick/suite-base/util/channels";

import { createMessageRangeIterator } from "./messageRangeIterator";
import { BuilderRenderStateInput, initRenderStateBuilder } from "./renderState";
import { resolveSubscriptions, subscriptionPayload } from "./subscriptionResolution";

const topics = ["first", "second"].map((channelId) => ({
  name: "/shared",
  schemaName: "Input",
  channelId,
}));
const converters: InstalledMessageConverter[] = ["A", "B"].map((converterId) => ({
  converterId,
  fromSchemaName: "Input",
  toSchemaName: "Output",
  converter: (message) => ({ converterId, message }),
}));
const messages: MessageEvent[] = topics.map((topic, index) => ({
  topic: topic.name,
  channelId: topic.channelId,
  schemaName: "Input",
  message: index,
  receiveTime: { sec: index, nsec: 0 },
  sizeInBytes: 1,
}));

const outputs: MessageEvent[] = messages.flatMap((message) =>
  converters.map((converter) => ({
    ...message,
    channelId: convertedChannelId(message.channelId!, converter.converterId!),
    schemaName: converter.toSchemaName,
    message: { converterId: converter.converterId, message: message.message },
    originalMessageEvent: message,
  })),
);
const delivered = [...messages, ...outputs];

function input(): BuilderRenderStateInput {
  return {
    appSettings: undefined,
    colorScheme: undefined,
    hoverValue: undefined,
    sharedPanelState: undefined,
    playerState: undefined,
    currentFrame: delivered,
    globalVariables: {},
    sortedTopics: topics,
    messageConverters: converters,
    watchedFields: new Set(["channels", "currentFrame"]),

    subscriptions: [],
  };
}

it("advertises native and virtual channels and selects exact producers sharing a schema", () => {
  const requested = convertedChannelId("second", "B");
  const state = initRenderStateBuilder()({
    ...input(),
    subscriptions: [{ topic: "/shared", channelId: requested }],
  });
  expect(state?.channels).toEqual(channelCatalog(topics, converters));
  expect(state?.channels).toHaveLength(6);
  expect(state?.currentFrame).toHaveLength(1);
  expect(state?.currentFrame?.[0]).toMatchObject({
    channelId: requested,
    message: { converterId: "B", message: 1 },
    originalMessageEvent: messages[1],
  });
});

it("selects native data and fails closed for missing channels", () => {
  expect(
    initRenderStateBuilder()({
      ...input(),
      subscriptions: [{ topic: "/shared", channelId: "first" }],
    })?.currentFrame,
  ).toEqual([messages[0]]);
  expect(
    initRenderStateBuilder()({
      ...input(),
      subscriptions: [{ topic: "/shared", channelId: "missing" }],
    })?.currentFrame,
  ).toEqual([]);
});

it("subscribes to output channels and resolves native passthrough per input", () => {
  const resolved = resolveSubscriptions(
    [{ topic: "/shared", convertTo: "Output" }],
    [...topics, { name: "/shared", schemaName: "Output", channelId: "already-output" }],
    converters,
  );
  expect(subscriptionPayload(resolved[0]!).channelIds).toEqual([
    convertedChannelId("first", "A"),
    convertedChannelId("second", "A"),
    "already-output",
  ]);
});

it("uses the same virtual channel identity and producer for range access", async () => {
  const requested = convertedChannelId("second", "A");
  const { iterable } = createMessageRangeIterator({
    topic: "/shared",
    channelId: requested,
    sortedTopics: topics,
    messageConverters: converters,
    rawBatchIterator: (async function* () {
      for (const msgEvent of delivered) {
        yield { type: "message-event" as const, msgEvent };
      }
    })(),
  });
  const result: MessageEvent[] = [];
  for await (const batch of iterable) {
    result.push(...batch);
  }
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    channelId: requested,
    message: { converterId: "A", message: 1 },
  });
});

it("never invokes a converter when selections or variables change", () => {
  const converter = { ...converters[0]!, converter: jest.fn() };
  const builder = initRenderStateBuilder();
  const stateInput = {
    ...input(),
    messageConverters: [converter],
    subscriptions: [{ topic: "/shared", channelId: convertedChannelId("first", "A") }],
  };
  expect(builder(stateInput)?.currentFrame).toEqual([outputs[0]]);
  builder({ ...stateInput, globalVariables: { changed: true } });
  builder({
    ...stateInput,
    subscriptions: [{ topic: "/shared", channelId: convertedChannelId("second", "A") }],
  });
  expect(converter.converter).not.toHaveBeenCalled();
});

it.each([false, true])("preloads only the selected channel when converted=%s", (converted) => {
  const select = (id: string) => (converted ? convertedChannelId(id, "A") : id);
  const result = initRenderStateBuilder()({
    ...input(),
    watchedFields: new Set(["allFrames"]),
    subscriptions: [
      { topic: "/shared", channelId: select("first"), preload: true },
      { topic: "/shared", channelId: select("second"), preload: false },
    ],
    playerState: {
      playerId: "test",
      presence: PlayerPresence.PRESENT,
      capabilities: [],
      profile: undefined,
      progress: {
        messageCache: {
          startTime: { sec: 0, nsec: 0 },
          blocks: [{ sizeInBytes: 2, messagesByTopic: { "/shared": delivered } }],
        },
      },
    },
  });
  expect(result?.allFrames?.map((event) => event.channelId)).toEqual([select("first")]);
});

it.each<{ name: string; selection: Subscription; expected: string[] }>([
  {
    name: "native A",
    selection: { topic: "/shared", channelId: "first" },
    expected: ["first"],
  },
  {
    name: "native B",
    selection: { topic: "/shared", channelId: "second" },
    expected: ["second"],
  },
  {
    name: "all native",
    selection: { topic: "/shared" },
    expected: ["first", "second"],
  },
  {
    name: "virtual B",
    selection: {
      topic: "/shared",
      channelId: convertedChannelId("second", "B"),
    },
    expected: [convertedChannelId("second", "B")],
  },
  {
    name: "unavailable",
    selection: { topic: "/shared", channelId: "missing" },
    expected: [],
  },
])(
  "keeps $name independent across live delivery, preload and range reads",
  async ({ selection, expected }) => {
    // Every consumer receives the merged native transport stream; each filters independently.
    const stateInput = input();
    const subscriptions = [{ ...selection, preload: true }];
    const state = initRenderStateBuilder()({
      ...stateInput,
      subscriptions,
      watchedFields: new Set(["currentFrame", "allFrames"]),
      playerState: {
        playerId: "test",
        presence: PlayerPresence.PRESENT,
        capabilities: [],
        profile: undefined,
        progress: {
          messageCache: {
            startTime: { sec: 0, nsec: 0 },
            blocks: [{ sizeInBytes: 2, messagesByTopic: { "/shared": delivered } }],
          },
        },
      },
    });
    const resolvedSubscriptions = resolveSubscriptions(subscriptions, topics, converters);
    const { iterable } = createMessageRangeIterator({
      ...selection,
      resolvedSubscriptions,
      sortedTopics: [],
      messageConverters: [],
      rawBatchIterator: (async function* () {
        for (const msgEvent of delivered) {
          yield { type: "message-event" as const, msgEvent };
        }
      })(),
    });
    const range: MessageEvent[] = [];
    for await (const batch of iterable) {
      range.push(...batch);
    }
    expect(state?.currentFrame?.map((event) => event.channelId)).toEqual(expected);
    expect(state?.allFrames?.map((event) => event.channelId)).toEqual(expected);
    expect(range.map((event) => event.channelId)).toEqual(expected);
  },
);
