// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  mergeSourceSubscriptions,
  mergeSubscriptions,
} from "@lichtblick/suite-base/components/MessagePipeline/subscriptions";
import { InternalSubscribePayload } from "@lichtblick/suite-base/players/types";

describe("mergeSubscriptions", () => {
  it("unions selected channels", () => {
    expect(
      mergeSubscriptions([
        { topic: "a", channelIds: ["first"] },
        { topic: "a", channelIds: ["second", "first"] },
      ])[0]?.channelIds,
    ).toEqual(["first", "second"]);
    expect(mergeSubscriptions([{ topic: "a", channelIds: [] }])[0]?.channelIds).toEqual([]);
  });

  it.each([
    false,
    true,
  ])("preserves topic-wide and explicit requirements, reversed=%s", (reversed) => {
    const subscriptions: InternalSubscribePayload[] = [
      { topic: "a", fields: ["native"] },
      { topic: "a", channelIds: ["output"], fields: ["converted"] },
    ];
    const result = mergeSubscriptions(reversed ? [...subscriptions].reverse() : subscriptions);
    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining(subscriptions));
  });

  it("preserves selection fields and full preload while keeping topic-wide sampling compatibility", () => {
    const result = mergeSubscriptions([
      { topic: "a", preloadType: "partial", fields: ["native"] },
      {
        topic: "a",
        channelIds: ["output"],
        preloadType: "full",
        fields: ["converted"],
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ]);
    expect(result).toHaveLength(3);
    expect(result).toEqual(
      expect.arrayContaining([
        { topic: "a", preloadType: "partial", fields: ["native"] },
        {
          topic: "a",
          channelIds: ["output"],
          preloadType: "full",
          fields: ["converted"],
          samplingRequest: { mode: "latest-per-render-tick" },
          samplingAuthorized: true,
        },
        {
          topic: "a",
          channelIds: ["output"],
          preloadType: "partial",
          fields: ["converted"],
        },
      ]),
    );
  });

  it.each([
    false,
    true,
  ])("keeps shared sampling authorization through source resolution, reversed=%s", (reversed) => {
    const subscriptions: InternalSubscribePayload[] = [
      { topic: "a", fields: ["native"], samplingRequest: { mode: "latest-per-render-tick" } },
      {
        topic: "a",
        channelIds: ["mcap:1"],
        fields: ["input"],
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ];
    const merged = mergeSubscriptions(reversed ? [...subscriptions].reverse() : subscriptions);
    expect(merged).toHaveLength(2);
    expect(merged.every((subscription) => subscription.samplingAuthorized === true)).toBe(true);
    const source = mergeSourceSubscriptions(merged);
    expect(source).toHaveLength(1);
    expect(source[0]?.samplingRequest).toEqual({ mode: "latest-per-render-tick" });
    expect(source[0]?.samplingAuthorized).toBe(true);
    expect(source[0]?.fields?.slice().sort()).toEqual(["input", "native"]);
  });

  it.each([
    false,
    true,
  ])("keeps full-preload sampling independent of an unsampled partial request, reversed=%s", (reversed) => {
    const subscriptions: InternalSubscribePayload[] = [
      { topic: "a", preloadType: "partial" },
      {
        topic: "a",
        channelIds: ["mcap:1"],
        preloadType: "full",
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ];
    const source = mergeSourceSubscriptions(
      mergeSubscriptions(reversed ? [...subscriptions].reverse() : subscriptions),
    );
    expect(source.find((subscription) => subscription.preloadType === "full")).toEqual({
      topic: "a",
      channelIds: ["mcap:1"],
      preloadType: "full",
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: true,
    });
    expect(source.find((subscription) => subscription.preloadType === "partial")).toEqual({
      topic: "a",
      preloadType: "partial",
    });
  });

  it.each([
    false,
    true,
  ])("does not leak unapproved requests across selector groups, reversed=%s", (reversed) => {
    const subscriptions: InternalSubscribePayload[] = [
      { topic: "a", samplingRequest: { mode: "latest-per-render-tick" } },
      { topic: "a", channelIds: ["mcap:1"], samplingRequest: { mode: "latest-per-render-tick" } },
    ];
    const merged = mergeSubscriptions(reversed ? [...subscriptions].reverse() : subscriptions);
    expect(merged).toHaveLength(2);
    expect(merged.every((subscription) => subscription.samplingRequest == undefined)).toBe(true);
    expect(mergeSourceSubscriptions(merged)[0]?.samplingRequest).toBeUndefined();
  });

  it("keeps preload channel selection separate from current-frame selection", () => {
    const subscriptions = mergeSubscriptions([
      { topic: "a", channelIds: ["first"], preloadType: "full" },
      { topic: "a", channelIds: ["second"], preloadType: "partial" },
    ]);
    expect(subscriptions.find((sub) => sub.preloadType === "full")?.channelIds).toEqual(["first"]);
    expect(subscriptions.find((sub) => sub.preloadType === "partial")?.channelIds).toEqual([
      "first",
      "second",
    ]);
  });
  it("combines full and partial subscriptions", () => {
    const subs: InternalSubscribePayload[] = [
      { topic: "a", preloadType: "full" },
      { topic: "a", preloadType: "partial" },
    ];

    const result = mergeSubscriptions(subs);

    expect(result).toEqual([
      { topic: "a", preloadType: "full" },
      { topic: "a", preloadType: "partial" },
    ]);
  });

  it("combines full and partial and sliced subscriptions", () => {
    const subs: InternalSubscribePayload[] = [
      { topic: "a", preloadType: "full" },
      { topic: "a", preloadType: "partial" },
      { topic: "a", preloadType: "partial", fields: ["one", "two"] },
    ];

    const result = mergeSubscriptions(subs);

    expect(result).toEqual([
      { topic: "a", preloadType: "full" },
      { topic: "a", preloadType: "partial" },
    ]);
  });

  it("excludes empty slices", () => {
    const subs: InternalSubscribePayload[] = [
      { topic: "b", preloadType: "full", fields: ["one", "two"] },
      { topic: "b", preloadType: "partial", fields: ["one", "two", "three"] },
      { topic: "c", preloadType: "partial", fields: [] },
    ];

    const result = mergeSubscriptions(subs);

    expect(result).toEqual([
      { topic: "b", preloadType: "full", fields: ["one", "two"] },
      { topic: "b", preloadType: "partial", fields: ["one", "two", "three"] },
    ]);
  });

  it("switches to subscribing to all fields", () => {
    const subs: InternalSubscribePayload[] = [
      { topic: "a", preloadType: "partial", fields: ["one", "two"] },
      { topic: "a", preloadType: "full", fields: ["one", "two"] },
      { topic: "a", preloadType: "partial" },
    ];

    const result = mergeSubscriptions(subs);

    expect(result).toEqual([
      { topic: "a", preloadType: "full", fields: ["one", "two"] },
      { topic: "a", preloadType: "partial" },
    ]);
  });

  it("switches to subscribing to all fields across preloadType", () => {
    const subs: InternalSubscribePayload[] = [
      { topic: "a", preloadType: "partial", fields: ["one", "two"] },
      { topic: "a", preloadType: "full" },
    ];

    const result = mergeSubscriptions(subs);

    expect(result).toEqual([
      { topic: "a", preloadType: "full" },
      { topic: "a", preloadType: "partial" },
    ]);
  });

  it("keeps sampling when all subscribers are compatible and at least one is sampling-authorized", () => {
    // Given
    const subs: InternalSubscribePayload[] = [
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
      },
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ];

    // When
    const result = mergeSubscriptions(subs);

    // Then
    expect(result).toEqual([
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ]);
  });

  it("keeps sampling regardless of subscription order when approval is present", () => {
    // Given
    const subs: InternalSubscribePayload[] = [
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
      },
    ];

    // When
    const result = mergeSubscriptions(subs);

    // Then
    expect(result).toEqual([
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ]);
  });

  it("drops sampling when no merged subscriber is sampling-authorized", () => {
    // Given
    const subs: InternalSubscribePayload[] = [
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
      },
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
      },
    ];

    // When
    const result = mergeSubscriptions(subs);

    // Then
    expect(result).toEqual([{ topic: "a", preloadType: "partial" }]);
  });

  it("drops sampling for a single unapproved sampling subscription", () => {
    // Given
    const subs: InternalSubscribePayload[] = [
      {
        topic: "a",
        preloadType: "partial",
        samplingRequest: { mode: "latest-per-render-tick" },
      },
    ];

    // When
    const result = mergeSubscriptions(subs);

    // Then
    expect(result).toEqual([{ topic: "a", preloadType: "partial" }]);
  });
});

describe("mergeSourceSubscriptions", () => {
  it.each([
    false,
    true,
  ])("combines native requirements without losing fields or sampling constraints, reversed=%s", (reversed) => {
    const subscriptions: InternalSubscribePayload[] = [
      { topic: "a", fields: ["native"] },
      {
        topic: "a",
        channelIds: ["mcap:2"],
        fields: ["input"],
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ];
    const result = mergeSourceSubscriptions(
      reversed ? [...subscriptions].reverse() : subscriptions,
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.channelIds).toBeUndefined();
    expect(result[0]?.fields?.slice().sort()).toEqual(["input", "native"]);
    expect(result[0]?.samplingRequest).toBeUndefined();
    expect(result[0]?.samplingAuthorized).toBeUndefined();
  });

  it("keeps preload requirements separate from current-frame requirements", () => {
    const result = mergeSourceSubscriptions([
      { topic: "a", channelIds: ["mcap:2"], preloadType: "full", fields: ["preloaded"] },
      { topic: "a", preloadType: "partial", fields: ["live"] },
    ]);
    expect(result).toEqual([
      { topic: "a", channelIds: ["mcap:2"], preloadType: "full", fields: ["preloaded"] },
      { topic: "a", preloadType: "partial", fields: ["preloaded", "live"] },
    ]);
  });

  it("preserves namespaced native IDs without a topic-wide request", () => {
    expect(
      mergeSourceSubscriptions([
        { topic: "a", channelIds: ["source:1/mcap:2"] },
        { topic: "a", channelIds: ["source:2/mcap:2"] },
      ]),
    ).toEqual([{ topic: "a", channelIds: ["source:1/mcap:2", "source:2/mcap:2"] }]);
    expect(mergeSourceSubscriptions([{ topic: "a", channelIds: [] }])).toEqual([
      { topic: "a", channelIds: [] },
    ]);
  });

  it("keeps authorized compatible sampling after native requirements are combined", () => {
    expect(
      mergeSourceSubscriptions([
        { topic: "a", samplingRequest: { mode: "latest-per-render-tick" } },
        {
          topic: "a",
          channelIds: ["mcap:2"],
          samplingRequest: { mode: "latest-per-render-tick" },
          samplingAuthorized: true,
        },
      ]),
    ).toEqual([
      {
        topic: "a",
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ]);
  });
});
