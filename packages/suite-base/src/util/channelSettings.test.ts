// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent, MessageStreamDescriptor } from "@lichtblick/suite";
import {
  convertedChannelId,
  nativeChannelId,
  messageOutputChannelId,
} from "@lichtblick/suite-base/util/channels";
import { renderStreams } from "@lichtblick/suite-base/util/renderStreams";

import { getConverterId, resolveOutputConfig } from "./channelSettings";

const stream: MessageStreamDescriptor = {
  channelId: "converted-A",
  topic: "/objects",
  schemaName: "SceneUpdate",
  origin: { kind: "converted", sourceSchemaName: "Objects", converterId: "A" },
};

describe("message stream identity and saved settings", () => {
  it("retains unavailable overrides without attaching them to replacement channel IDs", () => {
    const input = {
      name: "/objects",
      schemaName: "Objects",
      conversionOutputs: [{ converterId: "A", schemaName: "SceneUpdate" }],
    };
    const before = renderStreams([{ ...input, channelId: "mcap:7" }])[1]!;
    const after = renderStreams([{ ...input, channelId: "mcap:20" }])[1]!;
    const config = {
      channelSettings: { "/objects": { [before.channelId]: { visible: true, size: 7 } } },
    };
    const snapshot = JSON.stringify(config);
    expect(after.channelId).not.toBe(before.channelId);
    expect(before.settingsPath).toEqual(["topics", "/objects", before.channelId]);
    expect(after.settingsPath).toEqual(["topics", "/objects", after.channelId]);
    expect(resolveOutputConfig(config, before)).toEqual({ visible: true, size: 7 });
    expect(resolveOutputConfig(config, after)).toEqual({});
    expect(JSON.stringify(config)).toBe(snapshot);
  });

  it("labels native schemas directly and keeps converter names secondary unless needed", () => {
    const outputs = renderStreams([
      {
        name: "/mixed",
        schemaName: "foxglove.SceneUpdate",
        conversionOutputs: [
          { converterId: "A", schemaName: "foxglove.PointCloud", displayName: "Cloud converter" },
        ],
      },
      { name: "/mixed", schemaName: "foxglove.PointCloud" },
    ]);
    expect(outputs.map((entry) => entry.label)).toEqual([
      "foxglove.SceneUpdate",
      "foxglove.PointCloud",
      "foxglove.PointCloud",
    ]);
    expect(outputs[1]?.converterLabel).toBe("Cloud converter");
    expect(outputs[0]?.converterLabel).toBeUndefined();
  });

  it("distinguishes repeated native schemas and conversions by their input channels", () => {
    const outputs = renderStreams(
      ["2", "5"].map((channelId) => ({
        name: "/cloud",
        schemaName: "foxglove.PointCloud",
        channelId,
        conversionOutputs: [{ converterId: "A", schemaName: "foxglove.SceneUpdate" }],
      })),
    );
    expect(outputs).toHaveLength(4);
    expect(new Set(outputs.map((entry) => entry.channelId)).size).toBe(4);
    expect(outputs.map((entry) => entry.label)).toEqual([
      "foxglove.PointCloud · channel 2",
      "foxglove.SceneUpdate · channel 2",
      "foxglove.PointCloud · channel 5",
      "foxglove.SceneUpdate · channel 5",
    ]);
    expect(
      messageOutputChannelId({
        topic: "/cloud",
        schemaName: "foxglove.PointCloud",
        channelId: "5",
      }),
    ).toBe(outputs[2]!.channelId);
  });

  it("names converters when they produce the same schema", () => {
    const outputs = renderStreams([
      {
        name: "/input",
        schemaName: "Input",
        conversionOutputs: [
          { converterId: "A", schemaName: "Output", displayName: "First" },
          { converterId: "B", schemaName: "Output", displayName: "Second" },
        ],
      },
    ]);
    expect(outputs.slice(1).map((entry) => entry.label)).toEqual([
      "Output · First",
      "Output · Second",
    ]);
  });

  it("ignores intermediate overrides and inherits only main's real-topic settings", () => {
    const config = {
      topics: { [stream.topic]: { size: 3 } },
      channelSettings: {
        [stream.topic]: {
          '["/objects","Objects","converted","A"]': { size: 7 },
          '["/objects","Objects","converted","A","2"]': { size: 9 },
        },
      },
    };
    const snapshot = JSON.stringify(config);
    expect(resolveOutputConfig(config, stream)).toEqual({ size: 3 });
    expect(JSON.stringify(config)).toBe(snapshot);
  });
  it("retains stable registration identity across reloads and distinguishes same-schema registrations", () => {
    const registration = {
      extensionId: "extension",
      id: "a",
      fromSchemaName: "Objects",
      toSchemaName: "SceneUpdate",
      converter: () => ({}),
    };
    expect(getConverterId(registration)).toBe(
      getConverterId({ ...registration, converter: () => ({}) }),
    );
    expect(getConverterId(registration)).not.toBe(getConverterId({ ...registration, id: "b" }));
  });

  it("groups by explicit IDs and uses logical channel identity when IDs are absent", () => {
    const event = { topic: "/objects", schemaName: "SceneUpdate", origin: stream.origin };
    expect(messageOutputChannelId({ ...event, channelId: "opaque-A" })).toBe("opaque-A");
    expect(messageOutputChannelId(event)).toBe(
      convertedChannelId(nativeChannelId("/objects", "Objects"), "A"),
    );
    expect(messageOutputChannelId(event)).not.toBe(
      messageOutputChannelId({
        ...event,
        origin: { ...stream.origin, kind: "converted", converterId: "B" },
      }),
    );
    expect(messageOutputChannelId(event)).not.toBe(
      messageOutputChannelId({
        topic: "/objects",
        schemaName: "SceneUpdate",
      }),
    );
  });

  it("inherits legacy settings on read, clones nested values, and isolates a saved output snapshot", () => {
    const config = {
      topics: { "/objects": { visible: true, nested: { color: "red" } } },
      channelSettings: {} as Record<string, Record<string, unknown>>,
    };
    const settings = resolveOutputConfig(config, stream, { nested: { size: 3 } });
    expect(settings).toEqual({ visible: true, nested: { color: "red", size: 3 } });
    expect(config.channelSettings).toEqual({});
    config.channelSettings[stream.topic] = { [stream.channelId!]: settings };
    config.topics["/objects"].nested.color = "blue";
    config.topics["/objects"].visible = false;
    expect(resolveOutputConfig(config, stream)).toEqual({
      visible: true,
      nested: { color: "red", size: 3 },
    });
    expect(
      resolveOutputConfig(config, {
        ...stream,
        channelId: "converted-B",
        origin: { ...stream.origin, kind: "converted", converterId: "B" },
      }),
    ).toEqual({ visible: false, nested: { color: "blue" } });
  });

  it("enumerates same-schema converters and distinct original source schemas before messages arrive", () => {
    const topics = renderStreams([
      {
        name: "/objects",
        schemaName: "Objects",
        conversionOutputs: [
          { converterId: "A", schemaName: "SceneUpdate" },
          { converterId: "B", schemaName: "SceneUpdate" },
        ],
      },
      { name: "/objects", schemaName: "OtherObjects" },
    ]);
    expect(topics).toHaveLength(4);
    expect(new Set(topics.map((topic) => topic.channelId)).size).toBe(4);
    expect(topics.map((topic) => topic.topic)).toEqual(Array(4).fill("/objects"));
    const event: MessageEvent = {
      topic: "/objects",
      schemaName: "OtherObjects",
      message: {},
      receiveTime: { sec: 0, nsec: 0 },
      sizeInBytes: 0,
    };
    expect(messageOutputChannelId(event)).toBe(nativeChannelId(event.topic, event.schemaName));
  });
});
