// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseMessagePathExpression } from "@lichtblick/message-path";
import { MessageEvent } from "@lichtblick/suite";

import {
  evaluateMessagePathScalar,
  extractLegacyScalarModifier,
} from "./evaluateMessagePathExpression";

function buildMessage(message: unknown, topic = "/robot"): MessageEvent {
  return {
    topic,
    receiveTime: { sec: 10, nsec: 0 },
    schemaName: "test_msgs/Robot",
    sizeInBytes: 0,
    message,
  };
}

describe("evaluateMessagePathScalar", () => {
  describe("arithmetic precedence and operators", () => {
    it("should evaluate compound arithmetic with parentheses and unary negation", () => {
      // Given
      const msg = buildMessage({ cmd: -12, meas: 8, scale: 2 });
      const expr = parseMessagePathExpression("(/robot.cmd.abs() - /robot.meas) * -/robot.scale")!;

      // When
      const result = evaluateMessagePathScalar(msg, expr);

      // Then
      expect(result).toBe(-8);
    });

    it("should follow divisor sign for modulo on negative dividends and divisors", () => {
      // Given
      const msg = buildMessage({ heading: -30, posHeading: 30, bigHeading: -30n });

      // When / Then
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.heading % 360")!),
      ).toBe(330);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.posHeading % -360")!),
      ).toBe(-330);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.bigHeading % 360")!),
      ).toBe(330n);
    });

    it("should return NaN and signed Infinity for division or modulo by zero", () => {
      // Given
      const msg = buildMessage({ pos: 5, neg: -5, zero: 0, bigPos: 5n, bigZero: 0n });

      // When / Then
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.pos / /robot.zero")!),
      ).toBe(Number.POSITIVE_INFINITY);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.neg / /robot.zero")!),
      ).toBe(Number.NEGATIVE_INFINITY);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.zero / /robot.zero")!),
      ).toBeNaN();
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.pos % 0")!),
      ).toBeNaN();
      expect(
        evaluateMessagePathScalar(
          msg,
          parseMessagePathExpression("/robot.bigPos / /robot.bigZero")!,
        ),
      ).toBe(Number.POSITIVE_INFINITY);
    });
  });

  describe("bigint exactness, DoS guard, and timestamp scaling", () => {
    it("should preserve exact bigint precision for integer addition, subtraction, multiplication, and small powers", () => {
      // Given
      const msg = buildMessage({ counter: 9_007_199_254_740_992n });
      const expr = parseMessagePathExpression("/robot.counter + 2 ** 3 - 1")!;

      // When
      const result = evaluateMessagePathScalar(msg, expr);

      // Then
      expect(result).toBe(9_007_199_254_740_999n);
    });

    it("should fall back to floating-point Infinity when bigint exponent exceeds safe bounds", () => {
      // Given
      const msg = buildMessage({});
      const expr = parseMessagePathExpression("2 ** 1_000_000")!;

      // When
      const result = evaluateMessagePathScalar(msg, expr);

      // Then
      expect(result).toBe(Number.POSITIVE_INFINITY);
    });

    it("should preserve sub-nanosecond float64 precision when scaling 64-bit nanosecond bigints to seconds", () => {
      // Given: 90,071,992.547409999s — naive Number(stampNs) * 1e-9 rounds stampNs to ...410000 first!
      const stampNs = 90_071_992_547_409_999n;
      const expectedSeconds = 90_071_992 + 547_409_999 / 1e9;
      const msg = buildMessage({ stamp_ns: stampNs });

      // When
      const viaMul = evaluateMessagePathScalar(
        msg,
        parseMessagePathExpression("/robot.stamp_ns.mul(1e-9)")!,
      );
      const viaDivFloat = evaluateMessagePathScalar(
        msg,
        parseMessagePathExpression("/robot.stamp_ns / 1e9")!,
      );
      const viaDivBigInt = evaluateMessagePathScalar(
        msg,
        parseMessagePathExpression("/robot.stamp_ns.div(1_000_000_000)")!,
      );

      // Then
      expect(viaMul).toBe(expectedSeconds);
      expect(viaDivFloat).toBe(expectedSeconds);
      expect(viaDivBigInt).toBe(expectedSeconds);
      expect(Number(stampNs) * 1e-9).not.toBe(expectedSeconds);
    });
  });

  describe("scalar and operand math functions", () => {
    it("should evaluate trigonometric, logarithmic, rounding, angle, and operand functions", () => {
      // Given
      const msg = buildMessage({ deg: 180, rad: Math.PI / 2, val: -3.7, bigVal: -42n });

      // When / Then
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.deg.radians().cos()")!),
      ).toBeCloseTo(-1, 10);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("degrees(/robot.rad)")!),
      ).toBeCloseTo(90, 10);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.deg.@deg2rad")!),
      ).toBeCloseTo(Math.PI, 10);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.rad.@rad2deg")!),
      ).toBeCloseTo(90, 10);
      expect(
        evaluateMessagePathScalar(msg, parseMessagePathExpression("/robot.val.trunc()")!),
      ).toBe(-3);
      expect(
        evaluateMessagePathScalar(
          msg,
          parseMessagePathExpression("/robot.bigVal.abs().negative()")!,
        ),
      ).toBe(-42n);
      expect(
        evaluateMessagePathScalar(
          msg,
          parseMessagePathExpression("/robot.val.add(5.7).mul(4).sub(2).div(3)")!,
        ),
      ).toBeCloseTo(2, 10);
    });
  });

  describe("indexing, filtered slices, and missing/invalid fields", () => {
    it("should extract negative array indices and uniquely filtered slice elements", () => {
      // Given
      const msg = buildMessage({
        ranges: new Float32Array([1.5, 2.5, 4.0]),
        sensors: [
          { id: "front", temp: 20 },
          { id: "rear", temp: 35 },
        ],
        stamp: { sec: 12, nsec: 500_000_000 },
      });

      // When
      const result = evaluateMessagePathScalar(
        msg,
        parseMessagePathExpression(
          '/robot.ranges[-1] + /robot.sensors[:]{id=="rear"}.temp + /robot.stamp',
        )!,
      );

      // Then
      expect(result).toBe(51.5);
    });

    it.each([
      ["missing field", "/robot.present + /robot.missing"],
      ["null field", "/robot.present + /robot.explicitNull"],
      ["string field", "/robot.text * 2"],
      ["boolean field", "/robot.flag + 1"],
      ["multi-valued slice", "/robot.arr[:] * 2"],
      ["mismatched topic", "/other_topic.present * 2"],
    ])("should return undefined for %s (%s)", (_label, expression) => {
      // Given
      const msg = buildMessage({
        present: 10,
        explicitNull: null,
        text: "42",
        flag: true,
        arr: [1, 2, 3],
      });

      // When
      const result = evaluateMessagePathScalar(msg, parseMessagePathExpression(expression)!);

      // Then
      expect(result).toBeUndefined();
    });

    it.each([
      ["excessive negative slice bound", "/robot.single[-10000000000000000:-1] * 2", 6],
      ["slice containing null element", "/robot.arr[0:1] * 2", 14],
    ])("should handle %s (%s)", (_label, expression, expected) => {
      // Given
      const msg = buildMessage({ arr: [7, null], single: [3] });

      // When
      const result = evaluateMessagePathScalar(msg, parseMessagePathExpression(expression)!);

      // Then
      expect(result).toBe(expected);
    });

    it.each([
      ["equal huge bigint division", "((2 ** 32) ** 32) / ((2 ** 32) ** 32)", 1],
      ["half-ratio huge bigint division", "((2 ** 32) ** 32) / (2 * ((2 ** 32) ** 32))", 0.5],
      ["negative odd bigint exponent on -1", "(-1) ** -9007199254740993", -1n],
      ["positive odd bigint exponent on -2", "(-2) ** 9007199254740993", Number.NEGATIVE_INFINITY],
      ["huge bigint multiplied by 0.0", "((2 ** 32) ** 32) * 0.0", 0],
    ])("should preserve %s", (_label, expression, expected) => {
      // Given
      const msg = buildMessage({});

      // When
      const result = evaluateMessagePathScalar(msg, parseMessagePathExpression(expression)!);

      // Then
      expect(result).toBe(expected);
    });

    it("should preserve number fast-path and exact bigint semantics for integer literals and cache legacy modifiers", () => {
      // Given
      const msg = buildMessage({ num: 3.5, big: 9_007_199_254_740_993n });
      const mulExpr = parseMessagePathExpression("/robot.num * 2")!;
      const bigMulExpr = parseMessagePathExpression("2 * /robot.big")!;
      const legacyExpr = parseMessagePathExpression("/robot.num.@abs")!;

      // When
      const numResult = evaluateMessagePathScalar(msg, mulExpr);
      const bigResult = evaluateMessagePathScalar(msg, bigMulExpr);
      const firstLegacy = extractLegacyScalarModifier(legacyExpr);
      const secondLegacy = extractLegacyScalarModifier(legacyExpr);

      // Then
      expect(numResult).toBe(7);
      expect(bigResult).toBe(18_014_398_509_481_986n);
      expect(firstLegacy).toBeDefined();
      expect(secondLegacy).toBe(firstLegacy);
    });
  });
});
