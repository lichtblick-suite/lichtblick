// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseMessagePathExpression, tryParseMessagePathExpression } from "./parseExpression";

describe("parseMessagePathExpression", () => {
  describe("single paths and topic conventions", () => {
    it("should parse a plain topic and nested field path when no operators are present", () => {
      // Given
      const input = "/some0/nice_topic.with[99].stuff[0]";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result).toEqual({
        topicName: "/some0/nice_topic",
        raw: input,
        ast: {
          type: "path",
          path: expect.objectContaining({
            topicName: "/some0/nice_topic",
            topicNameRepr: "/some0/nice_topic",
            messagePath: [
              { type: "name", name: "with", repr: "with" },
              { type: "slice", start: 99, end: 99 },
              { type: "name", name: "stuff", repr: "stuff" },
              { type: "slice", start: 0, end: 0 },
            ],
          }),
        },
      });
    });

    it("should preserve slashes and hyphens inside topic and field names when unspaced", () => {
      // Given
      const input = "/my-robot/wheel-speed.cmd-value - /my-robot/wheel-speed.meas-value";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result).toEqual({
        topicName: "/my-robot/wheel-speed",
        raw: input,
        ast: {
          type: "binary",
          operator: "-",
          left: {
            type: "path",
            path: expect.objectContaining({
              topicName: "/my-robot/wheel-speed",
              messagePath: [{ type: "name", name: "cmd-value", repr: "cmd-value" }],
            }),
          },
          right: {
            type: "path",
            path: expect.objectContaining({
              topicName: "/my-robot/wheel-speed",
              messagePath: [{ type: "name", name: "meas-value", repr: "meas-value" }],
            }),
          },
        },
      });
    });

    it("should distinguish leading-hyphen topic after slash from unary negation before slash", () => {
      // Given
      const input = "/-camera.x + -/camera_b";

      // When
      const result = tryParseMessagePathExpression(input);

      // Then
      expect(result).toEqual({
        ok: false,
        error: 'Expression cannot combine multiple topics ("/-camera" and "/camera_b")',
        offset: 0,
      });
    });

    it("should keep operators and spaces inside quoted topics, slices, and filters intact", () => {
      // Given
      const input = String.raw`"/my + topic".items[-2:-1]{label=="a - b"}.val[$idx] * 2`;

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toEqual({
        type: "binary",
        operator: "*",
        left: {
          type: "path",
          path: expect.objectContaining({
            topicName: "/my + topic",
            messagePath: [
              { type: "name", name: "items", repr: "items" },
              { type: "slice", start: -2, end: -1 },
              expect.objectContaining({
                type: "filter",
                path: ["label"],
                operator: "==",
                value: "a - b",
              }),
              { type: "name", name: "val", repr: "val" },
              {
                type: "slice",
                start: expect.objectContaining({ variableName: "idx" }),
                end: expect.objectContaining({ variableName: "idx" }),
              },
            ],
          }),
        },
        right: { type: "literal", value: 2n, repr: "2" },
      });
    });

    it("should treat a field named after a math function as a field when not followed by parentheses", () => {
      // Given
      const input = "/motor.abs.abs()";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toEqual({
        type: "call",
        functionName: "abs",
        syntax: "suffix",
        args: [
          {
            type: "path",
            path: expect.objectContaining({
              topicName: "/motor",
              messagePath: [{ type: "name", name: "abs", repr: "abs" }],
            }),
          },
        ],
      });
    });
    it("should safely parse topic names matching Object.prototype keys", () => {
      // Given
      const input = "constructor.value + toString";

      // When
      const result = tryParseMessagePathExpression(input);

      // Then
      expect(result).toEqual({
        ok: false,
        error: 'Expression cannot combine multiple topics ("constructor" and "toString")',
        offset: 0,
      });
    });
  });

  describe("operator precedence and associativity", () => {
    it("should bind multiplication, division, and modulo tighter than addition and subtraction", () => {
      // Given
      const input = "/t.a + /t.b * 3.6 - /t.c / 2 + /t.d % 360";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toMatchObject({
        type: "binary",
        operator: "+",
        left: {
          type: "binary",
          operator: "-",
          left: {
            type: "binary",
            operator: "+",
            left: { type: "path" },
            right: { type: "binary", operator: "*" },
          },
          right: { type: "binary", operator: "/" },
        },
        right: { type: "binary", operator: "%" },
      });
    });

    it("should parse exponentiation as right-associative and tighter than unary negation", () => {
      // Given
      const input = "-2 ** 3 ** -2";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result).toEqual({
        topicName: undefined,
        raw: input,
        ast: {
          type: "unary",
          operator: "-",
          operand: {
            type: "binary",
            operator: "**",
            left: { type: "literal", value: 2n, repr: "2" },
            right: {
              type: "binary",
              operator: "**",
              left: { type: "literal", value: 3n, repr: "3" },
              right: {
                type: "unary",
                operator: "-",
                operand: { type: "literal", value: 2n, repr: "2" },
              },
            },
          },
        },
      });
    });

    it("should override operator precedence when parentheses are used", () => {
      // Given
      const input = "((/imu.ranges[0]-1) + /imu.ranges[1])/2";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toMatchObject({
        type: "binary",
        operator: "/",
        left: {
          type: "binary",
          operator: "+",
          left: {
            type: "binary",
            operator: "-",
            left: { type: "path" },
            right: { type: "literal", value: 1n },
          },
          right: { type: "path" },
        },
        right: { type: "literal", value: 2n },
      });
    });
  });

  describe("numeric literals", () => {
    it.each([
      ["0", 0n],
      ["255", 255n],
      ["1_000_000", 1_000_000n],
      ["0xFF", 255n],
      ["0xFFFF_0000", 0xffff_0000n],
      ["0b1111_1111", 255n],
      ["0o377", 255n],
      ["18446744073709551615", 18446744073709551615n],
    ])("should parse integer literal %s as exact bigint", (literal, expected) => {
      // Given / When
      const result = parseMessagePathExpression(literal);

      // Then
      expect(result).toEqual({
        topicName: undefined,
        raw: literal,
        ast: { type: "literal", value: expected, repr: literal },
      });
    });

    it.each([
      ["3.6", 3.6],
      [".5", 0.5],
      ["1.0", 1],
      ["1e-9", 1e-9],
      ["2.5E+3", 2500],
      ["1_000.2_5e1_0", 1000.25e10],
    ])("should parse floating-point literal %s as IEEE-754 number", (literal, expected) => {
      // Given / When
      const result = parseMessagePathExpression(literal);

      // Then
      expect(result?.ast).toEqual({
        type: "literal",
        value: expected,
        repr: literal,
      });
    });

    it.each([
      "012",
      "0_1",
      "1.",
      "1__0",
      "100_",
      "0x_FF",
      "0b102",
      "0o8",
      "1e+",
      "12abc",
    ])("should reject malformed numeric literal %s", (literal) => {
      // Given / When
      const result = tryParseMessagePathExpression(literal);

      // Then
      expect(result.ok).toBe(false);
    });
  });

  describe("math functions and legacy modifiers", () => {
    it("should parse chained suffix and prefix function calls", () => {
      // Given
      const input = "abs(/motor.cmd - /motor.meas).mul(3.6).radians()";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toMatchObject({
        type: "call",
        functionName: "radians",
        syntax: "suffix",
        args: [
          {
            type: "call",
            functionName: "mul",
            syntax: "suffix",
            args: [
              {
                type: "call",
                functionName: "abs",
                syntax: "prefix",
                args: [{ type: "binary", operator: "-" }],
              },
              { type: "literal", value: 3.6 },
            ],
          },
        ],
      });
    });

    it("should parse prefix operand functions with two arguments", () => {
      // Given
      const input = "div(add(/wheel.speed, 10), 2)";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toMatchObject({
        type: "call",
        functionName: "div",
        syntax: "prefix",
        args: [
          {
            type: "call",
            functionName: "add",
            syntax: "prefix",
          },
          { type: "literal", value: 2n },
        ],
      });
    });

    it("should desugar legacy .@ math modifiers into CallNodes", () => {
      // Given
      const input = "/imu.angle.@deg2rad.@abs";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toMatchObject({
        type: "call",
        functionName: "abs",
        syntax: "legacyModifier",
        args: [
          {
            type: "call",
            functionName: "deg2rad",
            syntax: "legacyModifier",
            args: [{ type: "path" }],
          },
        ],
      });
    });

    it("should extract derivative as root timeSeriesModifier for both .derivative() and .@derivative", () => {
      // Given
      const modern = "(/odom.pose.x * 100).derivative()";
      const legacy = "/odom.pose.x.@derivative";

      // When
      const modernResult = parseMessagePathExpression(modern);
      const legacyResult = parseMessagePathExpression(legacy);

      // Then
      expect(modernResult).toMatchObject({
        topicName: "/odom",
        timeSeriesModifier: "derivative",
        ast: { type: "binary", operator: "*" },
      });
      expect(legacyResult).toMatchObject({
        topicName: "/odom",
        timeSeriesModifier: "derivative",
        ast: { type: "path" },
      });
    });
  });

  describe("validation errors and bounded cache", () => {
    it.each([
      ["", "Empty expression"],
      ["   ", "Empty expression"],
      ["/imu.x + $offset", "Variables ($...) are only supported inside slices and filters"],
      ["/imu.x.mul($scale)", "Variables ($...) are only supported inside slices and filters"],
      ["/topicA.x + /topicB.y", "Expression cannot combine multiple topics"],
      ["/imu.x.unknown()", 'Unknown function "unknown"'],
      ["/imu.x.abs(1)", 'Function "abs" expects 0 argument(s), got 1'],
      ["/imu.x.mul()", 'Function "mul" expects 1 argument(s), got 0'],
      ["mul(/imu.x)", 'Function "mul" expects 2 argument(s), got 1'],
      ["/imu.x.@mul", 'Function "mul" expects 1 argument(s), got 0'],
      [
        "/imu.x.derivative() * 2",
        'Time-series function "derivative" can only be applied at the end',
      ],
      ["5.derivative()", 'Time-series function "derivative" requires a message path'],
      ["(/imu.x + 1).field", 'Expected "(" after ".field"'],
      ["/imu.", "Expected field name after '.'"],
      ["/imu.arr[0][1] + 1", "Invalid message path"],
      ["/imu.x.@", "Expected function name after '.@'"],
      ["/imu.arr{}", "Incomplete filter in message path"],
      ["(/imu.x + 1", 'Expected ")"'],
      ["()", "Empty parentheses are not allowed"],
      ["mul(/imu.x, 2,)", "Trailing comma in function arguments is not allowed"],
      ["1--2", 'Unexpected "--"'],
      ["/imu.x//2", 'Unexpected "//"'],
    ])("should fail on invalid input %s with diagnostic matching %s", (input, expectedMessage) => {
      // Given / When
      const result = tryParseMessagePathExpression(input);

      // Then
      expect(result).toEqual({
        ok: false,
        error: expect.stringContaining(expectedMessage),
        offset: expect.any(Number),
      });
    });

    it("should return cached AST reference on repeated parses and evict oldest entries past 512", () => {
      // Given
      const first = parseMessagePathExpression("/cache_test.field_0 + 1");

      // When
      const repeated = parseMessagePathExpression("/cache_test.field_0 + 1");
      for (let i = 1; i <= 520; i += 1) {
        parseMessagePathExpression(`/cache_test.field_${i} + ${i}`);
      }
      const afterEviction = parseMessagePathExpression("/cache_test.field_0 + 1");

      // Then
      expect(repeated).toBe(first);
      expect(afterEviction).toEqual(first);
      expect(afterEviction).not.toBe(first);
    });
  });
});
