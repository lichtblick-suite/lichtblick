// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { ScatterDataPoint } from "chart.js";

import type {
  MessagePath,
  MessagePathExpression,
  ScalarMathFunctionName,
} from "@lichtblick/message-path";
import { isTime, toSec } from "@lichtblick/rostime";
import { Immutable, Time } from "@lichtblick/suite";
import {
  NumericValue,
  SCALAR_MATH_FUNCTIONS,
} from "@lichtblick/suite-base/components/MessagePathSyntax/messagePathFunctions";
import { stringifyMessagePathExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/stringifyRosPath";

// In addition to the base datum, we also add receiveTime and optionally header stamp to our datums
// These are used in the csv export.
export type Datum = ScatterDataPoint & {
  value: OriginalValue;
  receiveTime: Time;
  headerStamp?: Time;
};

export type OriginalValue = string | bigint | number | boolean | Time | null;

export function isChartValue(value: unknown): value is OriginalValue {
  // eslint-disable-next-line @lichtblick/strict-equality
  if (value === null) {
    return true;
  }
  switch (typeof value) {
    case "bigint":
    case "boolean":
    case "number":
    case "string":
      return true;
    case "object":
      if (isTime(value)) {
        return true;
      }
      return false;
    default:
      return false;
  }
}

export function getChartValue(value: unknown): number | undefined {
  // eslint-disable-next-line @lichtblick/strict-equality
  if (value === null) {
    return Number.NaN;
  }
  switch (typeof value) {
    case "bigint":
      return Number(value);
    case "boolean":
      return Number(value);
    case "number":
      return value;
    case "object":
      if (isTime(value)) {
        return toSec(value);
      }
      return undefined;
    case "string":
      return +value;
    default:
      return undefined;
  }
}

export type ChartDatum = { y: number; value: OriginalValue };

export type LegacyModifierPath = {
  path: Immutable<MessagePath>;
  fn: (value: NumericValue) => NumericValue;
};

/**
 * Extracts the underlying `MessagePath` and scalar math function when an expression is a legacy
 * `.@modifier` applied directly to a single message path (e.g. `/t.val[:].@abs`), so Plot builders
 * can preserve elementwise array evaluation, `null` gap handling, and legacy chart-value conversion.
 */
export function extractLegacyModifierPath(
  expression: Immutable<MessagePathExpression> | undefined,
): LegacyModifierPath | undefined {
  const ast = expression?.ast;
  if (
    ast?.type === "call" &&
    ast.syntax === "legacyModifier" &&
    ast.args.length === 1 &&
    ast.args[0]?.type === "path" &&
    ast.functionName in SCALAR_MATH_FUNCTIONS
  ) {
    return {
      path: ast.args[0].path,
      fn: SCALAR_MATH_FUNCTIONS[ast.functionName as ScalarMathFunctionName],
    };
  }
  return undefined;
}

/**
 * Returns a canonical identity key for a Plot expression that distinguishes legacy `.@modifier`
 * syntax (elementwise array evaluation) from new scalar call syntax (e.g. `abs(/x.val[:])`).
 */
export function getPlotExpressionKey(expression: Immutable<MessagePathExpression>): string {
  const canonical = stringifyMessagePathExpression(expression);
  return extractLegacyModifierPath(expression) != undefined ? `legacy:${canonical}` : canonical;
}

/**
 * Resolves a raw message-path item into a chart-safe {y, value} pair, applying an optional scalar
 * math modifier. Returns undefined when the item cannot be plotted at all.
 *
 * A `null` or non-finite (`NaN`, `±Infinity`) item represents a gap: `y` is NaN (breaks the
 * line/segment) and `value` stays `null` so CSV export and tooltips render blank.
 */
export function resolveChartDatum(
  item: unknown,
  mathFn?: (value: NumericValue) => NumericValue,
): ChartDatum | undefined {
  if (!isChartValue(item)) {
    return undefined;
  }
  // eslint-disable-next-line @lichtblick/strict-equality
  if (item === null) {
    return { y: Number.NaN, value: null };
  }
  const chartValue = getChartValue(item);
  if (chartValue == undefined) {
    return undefined;
  }
  if (!Number.isFinite(chartValue)) {
    return { y: Number.NaN, value: null };
  }
  const y = mathFn ? Number(mathFn(chartValue)) : chartValue;
  if (!Number.isFinite(y)) {
    return { y: Number.NaN, value: null };
  }
  return { y, value: mathFn ? y : item };
}
