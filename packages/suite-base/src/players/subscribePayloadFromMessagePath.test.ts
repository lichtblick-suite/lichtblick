// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { subscribePayloadFromMessagePath } from "@lichtblick/suite-base/players/subscribePayloadFromMessagePath";

describe("subscribePayloadFromMessagePath", () => {
  it("handles whole topic paths", () => {
    const result = subscribePayloadFromMessagePath("topic", "partial");
    expect(result).toEqual({ topic: "topic", preloadType: "partial" });
  });

  it("handles specific field paths", () => {
    const result = subscribePayloadFromMessagePath("topic.field");
    expect(result).toEqual({ topic: "topic", fields: ["field"], preloadType: "partial" });
  });

  it("handles nested field paths", () => {
    const result = subscribePayloadFromMessagePath("topic.field.subfield");
    expect(result).toEqual({ topic: "topic", fields: ["field"], preloadType: "partial" });
  });

  it("handles complex paths", () => {
    const result = subscribePayloadFromMessagePath("topic{x==1}.field[:].subfield");
    expect(result).toEqual({ topic: "topic", fields: ["field"], preloadType: "partial" });
  });

  it("should collect the union of top-level fields across multi-field math expressions", () => {
    // Given
    const expression = "/motor.commanded_speed.abs() - /motor.measured_speed * /motor.scale.factor";

    // When
    const result = subscribePayloadFromMessagePath(expression, "full");

    // Then
    expect(result).toEqual({
      topic: "/motor",
      fields: ["commanded_speed", "measured_speed", "scale"],
      preloadType: "full",
    });
  });

  it("should return undefined for constant-only or incomplete whole-topic math expressions", () => {
    // Given / When / Then
    expect(subscribePayloadFromMessagePath("2 * 4")).toBeUndefined();
    expect(subscribePayloadFromMessagePath("/heavy_pointcloud + 1")).toBeUndefined();
    expect(subscribePayloadFromMessagePath("/topicA.x + /topicB.y")).toBeUndefined();
  });

  it("should include root-filter fields in compound expressions and preserve legacy whole-topic modifiers and numeric topics", () => {
    // Given / When / Then
    expect(subscribePayloadFromMessagePath("/motor{enabled==1}.cmd + 1")).toEqual({
      topic: "/motor",
      fields: ["cmd", "enabled"],
      preloadType: "partial",
    });
    expect(subscribePayloadFromMessagePath("/temperature.@derivative")).toEqual({
      topic: "/temperature",
      preloadType: "partial",
    });
    expect(subscribePayloadFromMessagePath("/temperature.@abs")).toEqual({
      topic: "/temperature",
      preloadType: "partial",
    });
    expect(subscribePayloadFromMessagePath("123.value")).toEqual({
      topic: "123",
      fields: ["value"],
      preloadType: "partial",
    });
    expect(subscribePayloadFromMessagePath("123")).toEqual({
      topic: "123",
      preloadType: "partial",
    });
  });
});
