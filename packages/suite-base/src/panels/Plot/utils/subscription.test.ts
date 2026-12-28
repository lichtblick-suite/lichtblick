// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseMessagePathExpression } from "@lichtblick/message-path";

import { pathToSubscribePayload } from "./subscription";

describe("subscription", () => {
  describe("pathToPayload", () => {
    const toPayload = (path: string) => {
      const parsed = parseMessagePathExpression(path);
      if (parsed == undefined) {
        return undefined;
      }

      return pathToSubscribePayload(parsed, "full");
    };

    it("ignores path without a property", () => {
      expect(toPayload("/foo")).toEqual(undefined);
      expect(toPayload("/foo.")).toEqual(undefined);
    });

    it("subscribes to one field", () => {
      expect(toPayload("/foo.bar")).toEqual({
        topic: "/foo",
        preloadType: "full",
        fields: ["header", "bar"],
      });
    });

    it("subscribes to field and filter", () => {
      expect(toPayload("/foo{baz==2}.bar")).toEqual({
        topic: "/foo",
        preloadType: "full",
        fields: ["header", "bar", "baz"],
      });
    });

    it("subscribes to multiple filters", () => {
      expect(toPayload("/foo{baz==2}{fox==3}.bar")).toEqual({
        topic: "/foo",
        preloadType: "full",
        fields: ["header", "bar", "baz", "fox"],
      });
    });

    it("should ignore filters that come later", () => {
      expect(toPayload("/foo{fox==3}.bar{blah==2}")).toEqual({
        topic: "/foo",
        preloadType: "full",
        fields: ["header", "bar", "fox"],
      });
    });

    it("should subscribe to the union of fields and leading filters across multi-field expressions", () => {
      // Given / When
      const payload = toPayload("/foo{mode==1}.cmd.abs() - /foo{state==2}.meas * 2");

      // Then
      expect(payload).toEqual({
        topic: "/foo",
        preloadType: "full",
        fields: ["header", "cmd", "mode", "meas", "state"],
      });
    });

    it("should return undefined for constant-only or incomplete whole-topic expressions", () => {
      // Given / When / Then
      expect(toPayload("2 * 4")).toBeUndefined();
      expect(toPayload("/foo + 1")).toBeUndefined();
    });
  });
});
