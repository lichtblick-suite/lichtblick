// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent, SettingsTree } from "@lichtblick/suite";
import { buildSettingsTree } from "@lichtblick/suite-base/components/PanelSettings/settingsTree";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { convertedChannelId, nativeChannelId } from "@lichtblick/suite-base/util/channels";

import { createMessageRangeIterator } from "./messageRangeIterator";
import { resolveSubscriptions } from "./subscriptionResolution";
import { latestMessagePerStream } from "../../panels/ThreeDeeRender/SceneExtension";

const original: MessageEvent = {
  topic: "/objects",
  schemaName: "Objects",
  message: {},
  receiveTime: { sec: 0, nsec: 0 },
  sizeInBytes: 1,
  topicConfig: { legacy: true },
};
const sortedTopics = [{ name: original.topic, schemaName: original.schemaName }];
function converter(id: string): InstalledMessageConverter {
  return {
    converterId: id,
    fromSchemaName: "Objects",
    toSchemaName: "SceneUpdate",
    converter: jest.fn((_message, event) => event.topicConfig),
    panelSettings: {
      "3D": {
        defaultConfig: { size: 1 },
        settings: jest.fn((config) => ({
          fields: {
            size: {
              input: "number",
              label: id,
              value: (config as { size: number }).size,
            },
          },
        })),
        handler: jest.fn(),
      },
    },
  };
}

describe("independent converter outputs", () => {
  it("samples each advertised native and converted channel independently", () => {
    const messages = ["native-A", "native-B", "converted-A", "converted-B"].map((channelId) => ({
      ...original,
      channelId,
    }));
    const latest = messages.map((message) => ({
      ...message,
      receiveTime: { sec: 2, nsec: 0 },
    }));
    expect(latestMessagePerStream([...messages, ...latest])).toEqual(latest);
  });

  it("does not substitute an unavailable explicit converter, including same-schema conversions", () => {
    const entry = { ...converter("A"), toSchemaName: "Objects" };
    const unavailable = resolveSubscriptions(
      [{ topic: original.topic, convertTo: "Objects", converterId: "missing" }],
      sortedTopics,
      [entry],
    );
    expect(unavailable[0]?.outputChannelIds).toEqual([]);
    expect(
      resolveSubscriptions(
        [{ topic: original.topic, convertTo: "Objects", converterId: "A" }],
        sortedTopics,
        [entry],
      )[0]?.outputChannelIds.length,
    ).toBe(1);
  });

  it("matches all source schemas exposed on one topic", () => {
    const a = converter("A");
    const b = { ...converter("B"), fromSchemaName: "OtherObjects" };
    const result = resolveSubscriptions(
      [{ topic: original.topic, convertTo: "SceneUpdate" }],
      [...sortedTopics, { name: original.topic, schemaName: "OtherObjects" }],
      [a, b],
    );
    expect(result[0]?.outputChannelIds).toHaveLength(2);
  });

  it("preserves identity and configuration during range iteration", async () => {
    const entry = converter("A");
    async function* raw() {
      yield {
        type: "message-event" as const,
        msgEvent: {
          ...original,
          channelId: convertedChannelId(nativeChannelId(original.topic, "Objects"), "A"),
          schemaName: "SceneUpdate",
          origin: {
            kind: "converted" as const,
            sourceSchemaName: "Objects",
            converterId: "A",
          },
          topicConfig: { size: 5 },
        },
      };
    }
    const { iterable } = createMessageRangeIterator({
      topic: original.topic,
      convertTo: "SceneUpdate",
      converterId: "A",
      rawBatchIterator: raw(),
      sortedTopics,
      messageConverters: [entry],
    });
    const messages: MessageEvent[] = [];
    for await (const batch of iterable) {
      messages.push(...batch);
    }
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      origin: { converterId: "A" },
      topicConfig: { size: 5 },
    });
  });

  it("builds settings only from the corresponding converter registration", () => {
    const converters = [converter("A"), converter("B")];
    const descriptors = converters.map((entry) => ({
      channelId: convertedChannelId(nativeChannelId(original.topic, "Objects"), entry.converterId!),
      topic: original.topic,
      schemaName: entry.toSchemaName,
      origin: {
        kind: "converted" as const,
        sourceSchemaName: entry.fromSchemaName,
        converterId: entry.converterId!,
      },
    }));
    const tree: SettingsTree = {
      actionHandler: jest.fn(),
      messageStreams: descriptors,
      nodes: {
        topics: {
          children: {
            [original.topic]: {
              children: Object.fromEntries(
                descriptors.map((entry) => [entry.channelId, { fields: {} }]),
              ),
            },
          },
        },
      },
    };
    const result = buildSettingsTree({
      settingsTree: tree,
      panelType: "3D",
      config: { topics: { [original.topic]: { size: 6 } } },
      extensionSettings: {},
      messageConverters: converters,
      messagePipelineState: jest.fn(),
    });
    const outputs = result?.nodes.topics?.children?.[original.topic]?.children;
    expect(outputs?.[descriptors[0]!.channelId]?.fields?.size).toMatchObject({
      label: "A",
      value: 1,
    });
    expect(outputs?.[descriptors[1]!.channelId]?.fields?.size).toMatchObject({
      label: "B",
      value: 1,
    });
    expect(
      tree.nodes.topics?.children?.[original.topic]?.children?.[descriptors[0]!.channelId]?.fields,
    ).toEqual({});
  });
});
