// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Subscription } from "@lichtblick/suite";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { convertedChannelId, nativeChannelId } from "@lichtblick/suite-base/util/channels";

import { resolveSubscriptions, subscriptionPayload } from "./subscriptionResolution";

const topics = ["A", "B"].map((channelId) => ({ name: "/shared", schemaName: "Input", channelId }));
const converters: InstalledMessageConverter[] = ["first", "second"].map((converterId) => ({
  converterId,
  fromSchemaName: "Input",
  toSchemaName: "Output",
  converter: (message) => message,
  supportsLatestPerRenderTick: true,
}));

it("keeps topic-wide inputs distinct from exact inputs and retains virtual output identity", () => {
  const virtualId = convertedChannelId("B", "second");
  const resolved = resolveSubscriptions(
    [
      { topic: "/shared" },
      { topic: "/shared", channelId: "A", convertTo: "Output" },
      { topic: "/shared", channelId: virtualId, convertTo: "wrong", converterId: "wrong" },
    ],
    topics,
    converters,
  );
  expect(resolved.map((entry) => entry.input)).toEqual([
    { kind: "topic" },
    { kind: "channel", channelId: "A" },
    { kind: "channel", channelId: "B" },
  ]);
  expect(resolved[1]!.output).toEqual({ kind: "native" });
  expect(resolved[2]!.output).toEqual({
    kind: "converted",
    channelId: virtualId,
    converterId: "second",
    schemaName: "Output",
  });
  expect(resolved[2]!.converters.map((entry) => entry.converter)).toEqual([converters[1]]);
  expect(resolved.map(subscriptionPayload).map((entry) => entry.channelIds)).toEqual([
    ["A", "B"],
    ["A"],
    [virtualId],
  ]);
});

it("shares discovery resolution and invalidates it when channels or registrations change", () => {
  const subscriptions: Subscription[] = [
    { topic: "/shared", channelId: convertedChannelId("B", "first") },
  ];
  const resolved = resolveSubscriptions(subscriptions, topics, converters);
  expect(resolveSubscriptions(subscriptions, topics, converters)).toBe(resolved);
  expect(resolveSubscriptions(subscriptions, topics.slice(0, 1), converters)).toEqual([]);
  expect(resolveSubscriptions(subscriptions, topics, [])).toEqual([]);
  const replacement = { ...converters[0]!, converter: () => "replacement" };
  expect(
    resolveSubscriptions(subscriptions, topics, [replacement])[0]!.converters[0]!.converter,
  ).toBe(replacement);
  expect(resolveSubscriptions(subscriptions, topics, converters)).toBe(resolved);
});

it("resolves ID-free providers using their logical channel identity", () => {
  const id = nativeChannelId("/shared", "Input");
  const resolved = resolveSubscriptions(
    [{ topic: "/shared", channelId: convertedChannelId(id, "first") }],
    [{ name: "/shared", schemaName: "Input" }],
    converters,
  );
  expect(resolved[0]!.input).toEqual({ kind: "channel", channelId: id });
});

it.each([true, false])(
  "preserves same-schema native delivery unless converterId is explicit=%s",
  (explicit) => {
    const converter = { ...converters[0]!, toSchemaName: "Input" };
    const resolved = resolveSubscriptions(
      [{ topic: "/shared", convertTo: "Input", converterId: explicit ? "first" : undefined }],
      topics,
      [converter],
    );
    expect(resolved[0]!.output.kind).toBe(explicit ? "converted" : "native");
  },
);

it("authorizes sampling only for eligible conversions and keeps preload unsampled", () => {
  const subscription: Subscription = {
    topic: "/shared",
    convertTo: "Output",
    converterId: "first",
    sampling: { mode: "latest-per-render-tick" },
  };
  const selected = resolveSubscriptions([subscription], topics.slice(0, 1), converters)[0]!;
  expect(subscriptionPayload(selected)).toMatchObject({
    samplingAuthorized: true,
    samplingRequest: subscription.sampling,
  });
  const preload = resolveSubscriptions(
    [{ ...subscription, preload: true }],
    topics.slice(0, 1),
    converters,
  )[0]!;
  expect(subscriptionPayload(preload)).toEqual({
    topic: "/shared",
    channelIds: [convertedChannelId("A", "first")],
    preloadType: "full",
  });
  expect(resolveSubscriptions([subscription], topics, converters)[0]!.samplingAllowed).toBe(false);
  expect(
    resolveSubscriptions([{ topic: "/shared" }], topics.slice(0, 1), converters)[0]!
      .samplingAllowed,
  ).toBe(false);
  expect(
    resolveSubscriptions([subscription], topics.slice(0, 1), [
      { ...converters[0]!, supportsLatestPerRenderTick: false },
    ])[0]!.samplingAllowed,
  ).toBe(false);
});

it("preserves namespace preference for legacy requests and exact registration selection", () => {
  const registrations: InstalledMessageConverter[] = [
    { ...converters[0]!, extensionNamespace: "org" },
    { ...converters[1]!, extensionNamespace: "local" },
  ];
  const legacy = resolveSubscriptions(
    [{ topic: "/shared", convertTo: "Output" }],
    topics.slice(0, 1),
    registrations,
  );
  expect(legacy[0]!.converters[0]!.converter).toBe(registrations[1]);
  const exact = resolveSubscriptions(
    [{ topic: "/shared", convertTo: "Output", converterId: "first" }],
    topics.slice(0, 1),
    registrations,
  );
  expect(exact[0]!.converters[0]!.converter).toBe(registrations[0]);
});
