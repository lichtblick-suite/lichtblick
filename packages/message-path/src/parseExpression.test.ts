// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import ExpressionBuilder from "./builders/ExpressionBuilder";
import {
  forEachPathLeaf,
  mapPathLeaves,
  parseMessagePathExpression,
  tryParseMessagePathExpression,
} from "./parseExpression";
import { parseMessagePath, quoteTopicNameIfNeeded } from "./parseMessagePath";

describe("parseMessagePathExpression", () => {
  describe("single paths and topic conventions", () => {
    it("should parse a plain topic and nested field path when no operators are present", () => {
      // Given
      const input = "/some0/nice_topic.with[99].stuff[0]";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.pathLeaf("/some0/nice_topic", [
            { type: "name", name: "with", repr: "with" },
            { type: "slice", start: 99, end: 99 },
            { type: "name", name: "stuff", repr: "stuff" },
            { type: "slice", start: 0, end: 0 },
          ]),
          { topicName: "/some0/nice_topic", raw: input },
        ),
      );
    });

    it("should preserve slashes and hyphens inside topic and field names when unspaced", () => {
      // Given
      const input = "/my-robot/wheel-speed.cmd-value - /my-robot/wheel-speed.meas-value";

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.binary(
            "-",
            ExpressionBuilder.fieldLeaf("/my-robot/wheel-speed", "cmd-value"),
            ExpressionBuilder.fieldLeaf("/my-robot/wheel-speed", "meas-value"),
          ),
          { topicName: "/my-robot/wheel-speed", raw: input },
        ),
      );
    });

    it("should preserve digit-leading unquoted topic paths in standalone and arithmetic expressions", () => {
      // Given
      const single = "100.field";
      const alnum = "3d_points.x";
      const arithmetic = "100.field + 100.other";
      const crossTopic = "/a.x + 100.field";

      // When / Then
      expect(parseMessagePathExpression(single)).toEqual(
        ExpressionBuilder.expression(ExpressionBuilder.fieldLeaf("100", "field"), {
          topicName: "100",
          raw: single,
        }),
      );
      expect(parseMessagePathExpression(alnum)).toEqual(
        ExpressionBuilder.expression(ExpressionBuilder.fieldLeaf("3d_points", "x"), {
          topicName: "3d_points",
          raw: alnum,
        }),
      );
      expect(parseMessagePathExpression(arithmetic)).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.binary(
            "+",
            ExpressionBuilder.fieldLeaf("100", "field"),
            ExpressionBuilder.fieldLeaf("100", "other"),
          ),
          { topicName: "100", raw: arithmetic },
        ),
      );
      expect(tryParseMessagePathExpression(crossTopic)).toEqual({
        ok: false,
        error: 'Expression cannot combine multiple topics ("/a" and "100")',
        offset: 0,
      });
    });

    it("should preserve unescaped trailing backslashes inside filter strings", () => {
      // Given
      const input = String.raw`/t.items{label=="x\"}.val + 1`;

      // When
      const result = parseMessagePathExpression(input);

      // Then
      expect(result?.ast).toMatchObject({
        type: "binary",
        operator: "+",
        left: {
          type: "path",
          path: {
            topicName: "/t",
            messagePath: [
              { type: "name", name: "items" },
              { type: "filter", path: ["label"], operator: "==", value: "x\\" },
              { type: "name", name: "val" },
            ],
          },
        },
        right: ExpressionBuilder.literal(1n),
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
      expect(result?.ast).toEqual(
        ExpressionBuilder.call("abs", [ExpressionBuilder.fieldLeaf("/motor", "abs")], "suffix"),
      );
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
      expect(result).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.unary(
            "-",
            ExpressionBuilder.binary(
              "**",
              ExpressionBuilder.literal(2n),
              ExpressionBuilder.binary(
                "**",
                ExpressionBuilder.literal(3n),
                ExpressionBuilder.unary("-", ExpressionBuilder.literal(2n)),
              ),
            ),
          ),
          { topicName: undefined, raw: input },
        ),
      );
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
      "12.3abc",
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
      expect(Object.isFrozen(first)).toBe(true);
      expect(Object.isFrozen(first?.ast)).toBe(true);
      expect(afterEviction).toEqual(first);
      expect(afterEviction).not.toBe(first);
    });

    it("should return a parse failure instead of RangeError on deeply nested expressions and handle wide flat sums", () => {
      // Given
      const deeplyNested = `${"(".repeat(2000)}1${")".repeat(2000)}`;
      const wideFlatSum = Array.from({ length: 10_000 }, () => "1").join(" + ");

      // When
      const nestedResult = tryParseMessagePathExpression(deeplyNested);
      const flatResult = tryParseMessagePathExpression(wideFlatSum);

      // Then
      expect(nestedResult).toEqual({
        ok: false,
        error: "Expression exceeds maximum nesting depth",
        offset: expect.any(Number),
      });
      expect(parseMessagePathExpression(deeplyNested)).toBeUndefined();
      expect(flatResult.ok).toBe(true);
    });

    it("should preserve unspaced division before prefix calls while keeping digit-leading slash topics", () => {
      // Given / When
      const decimalDiv = parseMessagePathExpression("1/abs(2)");
      const hexDiv = parseMessagePathExpression("0xFF/abs(2)");
      const slashTopic = parseMessagePathExpression("100/topic.field");

      // Then
      expect(decimalDiv).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.binary(
            "/",
            ExpressionBuilder.literal(1n, "1"),
            ExpressionBuilder.call("abs", [ExpressionBuilder.literal(2n, "2")], "prefix"),
          ),
          { topicName: undefined, raw: "1/abs(2)" },
        ),
      );
      expect(hexDiv).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.binary(
            "/",
            ExpressionBuilder.literal(255n, "0xFF"),
            ExpressionBuilder.call("abs", [ExpressionBuilder.literal(2n, "2")], "prefix"),
          ),
          { topicName: undefined, raw: "0xFF/abs(2)" },
        ),
      );
      expect(slashTopic).toEqual(
        ExpressionBuilder.expression(ExpressionBuilder.fieldLeaf("100/topic", "field"), {
          topicName: "100/topic",
          raw: "100/topic.field",
        }),
      );
    });

    it("should parse bare digit-leading topics while keeping numeric literals intact", () => {
      // Given / When
      const bare = parseMessagePathExpression("3d_points");
      const inExpr = parseMessagePathExpression("3d_points + 1");

      // Then
      expect(bare).toEqual(
        ExpressionBuilder.expression(ExpressionBuilder.pathLeaf("3d_points", []), {
          topicName: "3d_points",
          raw: "3d_points",
        }),
      );
      expect(inExpr).toEqual(
        ExpressionBuilder.expression(
          ExpressionBuilder.binary(
            "+",
            ExpressionBuilder.pathLeaf("3d_points", []),
            ExpressionBuilder.literal(1n, "1"),
          ),
          { topicName: "3d_points", raw: "3d_points + 1" },
        ),
      );
    });
  });

  describe("grammar parity and AST leaf helpers", () => {
    it.each([
      "/some0/nice_topic.with[99].stuff[0]",
      "some0/nice_topic.with[99].stuff[0]",
      "some_nice_topic",
      String.raw`"/foo/bar".baz`,
      String.raw`"\"/foo/bar\"".baz`,
      String.raw`"\"".baz`,
      String.raw`"\\".baz`,
      String.raw`"\\a".baz`,
      String.raw`/foo."/foo/bar".baz`,
      String.raw`/foo."\"/foo/bar\"".baz`,
      String.raw`/foo."\"".baz`,
      String.raw`/foo."\\".baz`,
      String.raw`/foo."\\a".baz`,
      "/topic.foo[0].bar",
      "/topic.foo[1:3].bar",
      "/topic.foo[1:].bar",
      "/topic.foo[:10].bar",
      "/topic.foo[:].bar",
      "/topic.foo[$a].bar",
      "/topic.foo[$a:$b].bar",
      "/topic.foo[$a:].bar",
      "/topic.foo[$a:5].bar",
      "/topic.foo[:$b].bar",
      "/topic.foo[2:$b].bar",
      `/topic{foo=='bar'}{baz!=2}.a[3].b{x>'y'}`,
      `/topic.foo{bar==$}.a{bar!=$my_var_1}`,
      "/",
      "blah",
      "blah.blah",
      "100.field",
      "3d_points",
    ])("should match parseMessagePath output for well-formed path %s", (pathInput) => {
      // Given / When
      const legacy = parseMessagePath(pathInput);
      const expr = parseMessagePathExpression(pathInput);

      // Then
      expect(legacy).toBeDefined();
      expect(expr?.ast).toEqual({ type: "path", path: legacy });
    });

    it("should visit leaves left-to-right with early stop in forEachPathLeaf and preserve identity in mapPathLeaves", () => {
      // Given
      const expr = parseMessagePathExpression("abs(-/t.a + /t.b * 2)")!;
      const visited: string[] = [];

      // When
      const completedAll = forEachPathLeaf(expr.ast, (leaf) => {
        const first = leaf.messagePath[0];
        visited.push(first?.type === "name" ? first.name : "");
      });
      const stoppedEarly = forEachPathLeaf(expr.ast, () => false);
      const identityAst = mapPathLeaves(expr.ast, (leaf) => leaf);
      const mappedAst = mapPathLeaves(expr.ast, (leaf) => ({
        ...leaf,
        topicName: "/renamed",
      }));

      // Then
      expect(completedAll).toBe(true);
      expect(visited).toEqual(["a", "b"]);
      expect(stoppedEarly).toBe(false);
      expect(identityAst).toBe(expr.ast);
      expect(mappedAst).not.toBe(expr.ast);
      const mappedTopics: string[] = [];
      forEachPathLeaf(mappedAst, (leaf) => {
        mappedTopics.push(leaf.topicName);
      });
      expect(mappedTopics).toEqual(["/renamed", "/renamed"]);
      expect(quoteTopicNameIfNeeded("-camera")).toBe('"-camera"');
    });
  });
});
