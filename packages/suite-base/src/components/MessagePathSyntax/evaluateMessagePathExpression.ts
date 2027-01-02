// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ArithmeticOperator,
  ExpressionNode,
  MESSAGE_PATH_FUNCTION_ARITY,
  MessagePath,
  MessagePathExpression,
  MessagePathPart,
  OperandMathFunctionName,
  ScalarMathFunctionName,
} from "@lichtblick/message-path";
import { isTime, toSec } from "@lichtblick/rostime";
import { Immutable } from "@lichtblick/suite";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import { isTypedArray } from "@lichtblick/suite-base/types/isTypedArray";

import { filterMatches } from "./filterMatches";
import {
  BINARY_OPERATORS,
  negateNumeric,
  NumericValue,
  OPERAND_MATH_FUNCTIONS,
  SCALAR_MATH_FUNCTIONS,
} from "./messagePathFunctions";

type CompiledEvaluator = (rootMessage: unknown) => NumericValue | undefined;

const compiledExpressionCache = new WeakMap<Immutable<ExpressionNode>, CompiledEvaluator>();
const legacyModifierCache = new WeakMap<
  Immutable<ExpressionNode>,
  LegacyScalarModifier | undefined
>();
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

function toSafeIntNumber(value: NumericValue): number | undefined {
  if (typeof value === "bigint" && value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT) {
    return Number(value);
  }
  return undefined;
}

function evalNumberBinary(op: ArithmeticOperator, left: number, right: number): number {
  switch (op) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    case "**":
      return left ** right;
    case "%": {
      if (right === 0 || Number.isNaN(left) || Number.isNaN(right) || !Number.isFinite(left)) {
        return Number.NaN;
      }
      const rem = left % right;
      const mod = rem !== 0 && rem < 0 !== right < 0 ? rem + right : rem;
      return mod === 0 ? 0 : mod;
    }
  }
}

function compileBinaryNode(
  operator: ArithmeticOperator,
  leftNode: Immutable<ExpressionNode>,
  rightNode: Immutable<ExpressionNode>,
): CompiledEvaluator {
  const opFn = BINARY_OPERATORS[operator];
  if (rightNode.type === "literal") {
    const rightNum = toSafeIntNumber(rightNode.value);
    if (rightNum != undefined) {
      const evalLeft = compileNode(leftNode);
      const rightVal = rightNode.value;
      return (rootMsg) => {
        const left = evalLeft(rootMsg);
        if (left == undefined) {
          return undefined;
        }
        return typeof left === "number"
          ? evalNumberBinary(operator, left, rightNum)
          : opFn(left, rightVal);
      };
    }
  }
  if (leftNode.type === "literal") {
    const leftNum = toSafeIntNumber(leftNode.value);
    if (leftNum != undefined) {
      const evalRight = compileNode(rightNode);
      const leftVal = leftNode.value;
      return (rootMsg) => {
        const right = evalRight(rootMsg);
        if (right == undefined) {
          return undefined;
        }
        return typeof right === "number"
          ? evalNumberBinary(operator, leftNum, right)
          : opFn(leftVal, right);
      };
    }
  }
  const evalLeft = compileNode(leftNode);
  const evalRight = compileNode(rightNode);
  return (rootMsg) => {
    const left = evalLeft(rootMsg);
    if (left == undefined) {
      return undefined;
    }
    const right = evalRight(rootMsg);
    if (right == undefined) {
      return undefined;
    }
    return opFn(left, right);
  };
}

// Module-level scratch state for zero-allocation unique-match extraction on filtered slices.
let sliceMatchCount = 0;
let sliceMatchedValue: unknown;

function toNumericScalar(value: unknown): NumericValue | undefined {
  if (typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  if (typeof value === "object" && value != undefined && isTime(value)) {
    return toSec(value);
  }
  return undefined;
}

function isIndexableArray(value: unknown): value is ArrayLike<unknown> {
  return Array.isArray(value) || isTypedArray(value);
}

function hasRangeSlice(parts: Immutable<MessagePathPart[]>): boolean {
  for (const part of parts) {
    if (part.type === "slice" && part.start !== part.end) {
      return true;
    }
  }
  return false;
}

type SlicePart = Extract<MessagePathPart, { type: "slice" }>;

function assertResolvedSlice(
  part: Immutable<SlicePart>,
): asserts part is Immutable<SlicePart & { start: number; end: number }> {
  if (typeof part.start === "object" || typeof part.end === "object") {
    throw new TypeError("Variables in slices are not supported");
  }
}

function extractDirectSliceElement(current: unknown, part: Immutable<SlicePart>): unknown {
  if (!isIndexableArray(current)) {
    return undefined;
  }
  assertResolvedSlice(part);
  const len = current.length;
  const index = part.start >= 0 ? part.start : len + part.start;
  if (index < 0 || index >= len) {
    return undefined;
  }
  return current[index];
}

function extractDirectScalar(
  rootMessage: unknown,
  parts: Immutable<MessagePathPart[]>,
): NumericValue | undefined {
  let current: unknown = rootMessage;
  for (const part of parts) {
    if (current == undefined) {
      return undefined;
    }
    switch (part.type) {
      case "name":
        if (typeof current !== "object") {
          return undefined;
        }
        current = (current as Record<string, unknown>)[part.name];
        break;
      case "filter":
        if (!filterMatches(part, current)) {
          return undefined;
        }
        break;
      case "slice":
        current = extractDirectSliceElement(current, part);
        break;
    }
  }
  return toNumericScalar(current);
}

function visitSlicePart(
  value: unknown,
  part: Immutable<SlicePart>,
  parts: Immutable<MessagePathPart[]>,
  partIndex: number,
): void {
  if (!isIndexableArray(value)) {
    return;
  }
  assertResolvedSlice(part);
  const len = value.length;
  const start = Math.max(part.start, -len);
  const end = Math.min(part.end, len - 1);
  for (let i = start; i <= end; i += 1) {
    const index = i >= 0 ? i : len + i;
    if (index < 0 || index >= len) {
      continue;
    }
    const elem = value[index];
    if (elem == undefined) {
      continue;
    }
    visitSlicedPath(elem, parts, partIndex + 1);
    if (sliceMatchCount > 1) {
      return;
    }
  }
}

function visitSlicedPath(
  value: unknown,
  parts: Immutable<MessagePathPart[]>,
  partIndex: number,
): void {
  if (sliceMatchCount > 1) {
    return;
  }
  const part = parts[partIndex];
  if (part == undefined) {
    sliceMatchCount += 1;
    if (sliceMatchCount === 1) {
      sliceMatchedValue = value;
    }
    return;
  }
  if (value == undefined) {
    return;
  }

  switch (part.type) {
    case "name":
      if (typeof value !== "object") {
        return;
      }
      visitSlicedPath((value as Record<string, unknown>)[part.name], parts, partIndex + 1);
      return;
    case "filter":
      if (filterMatches(part, value)) {
        visitSlicedPath(value, parts, partIndex + 1);
      }
      return;
    case "slice":
      visitSlicePart(value, part, parts, partIndex);
      return;
  }
}

function extractUniqueSlicedScalar(
  rootMessage: unknown,
  parts: Immutable<MessagePathPart[]>,
): NumericValue | undefined {
  sliceMatchCount = 0;
  sliceMatchedValue = undefined;
  try {
    visitSlicedPath(rootMessage, parts, 0);
    return sliceMatchCount === 1 ? toNumericScalar(sliceMatchedValue) : undefined;
  } finally {
    sliceMatchedValue = undefined;
  }
}

function compileNode(node: Immutable<ExpressionNode>): CompiledEvaluator {
  switch (node.type) {
    case "literal": {
      const literalValue = node.value;
      return () => literalValue;
    }
    case "path": {
      const parts = node.path.messagePath;
      return hasRangeSlice(parts)
        ? (rootMsg) => extractUniqueSlicedScalar(rootMsg, parts)
        : (rootMsg) => extractDirectScalar(rootMsg, parts);
    }
    case "unary": {
      const evalOperand = compileNode(node.operand);
      if (node.operator === "+") {
        return evalOperand;
      }
      return (rootMsg) => {
        const val = evalOperand(rootMsg);
        if (val == undefined) {
          return undefined;
        }
        return negateNumeric(val);
      };
    }
    case "binary":
      return compileBinaryNode(node.operator, node.left, node.right);
    case "call": {
      const arity = MESSAGE_PATH_FUNCTION_ARITY[node.functionName];
      if (arity === 1) {
        const evalArg0 = compileNode(node.args[0]!);
        const fn1 = SCALAR_MATH_FUNCTIONS[node.functionName as ScalarMathFunctionName];
        return (rootMsg) => {
          const arg0 = evalArg0(rootMsg);
          return arg0 == undefined ? undefined : fn1(arg0);
        };
      }
      const evalArg0 = compileNode(node.args[0]!);
      const evalArg1 = compileNode(node.args[1]!);
      const fn2 = OPERAND_MATH_FUNCTIONS[node.functionName as OperandMathFunctionName];
      return (rootMsg) => {
        const arg0 = evalArg0(rootMsg);
        if (arg0 == undefined) {
          return undefined;
        }
        const arg1 = evalArg1(rootMsg);
        if (arg1 == undefined) {
          return undefined;
        }
        return fn2(arg0, arg1);
      };
    }
  }
}

function getCompiledEvaluator(ast: Immutable<ExpressionNode>): CompiledEvaluator {
  let compiled = compiledExpressionCache.get(ast);
  if (compiled == undefined) {
    compiled = compileNode(ast);
    compiledExpressionCache.set(ast, compiled);
  }
  return compiled;
}

export type LegacyScalarModifier = {
  readonly path: Immutable<MessagePath>;
  readonly fn: (value: NumericValue) => NumericValue;
};

/**
 * Extracts the underlying `MessagePath` and scalar math function when an expression is a legacy
 * `.@modifier` applied directly to a single message path (e.g. `/t.val[:].@abs`).
 */
export function extractLegacyScalarModifier(
  expression: Immutable<MessagePathExpression> | undefined,
): LegacyScalarModifier | undefined {
  const ast = expression?.ast;
  if (ast == undefined) {
    return undefined;
  }
  if (legacyModifierCache.has(ast)) {
    return legacyModifierCache.get(ast);
  }
  let result: LegacyScalarModifier | undefined;
  if (
    ast.type === "call" &&
    ast.syntax === "legacyModifier" &&
    ast.args.length === 1 &&
    ast.args[0]?.type === "path" &&
    Object.hasOwn(SCALAR_MATH_FUNCTIONS, ast.functionName)
  ) {
    result = {
      path: ast.args[0].path,
      fn: SCALAR_MATH_FUNCTIONS[ast.functionName as ScalarMathFunctionName],
    };
  }
  legacyModifierCache.set(ast, result);
  return result;
}

/**
 * Applies a legacy `.@modifier` function to a single extracted item while preserving `null` gaps,
 * legacy string/boolean/`Time` coercions, and non-scalar objects.
 */
export function applyLegacyScalarModifier(
  item: unknown,
  fn: (value: NumericValue) => NumericValue,
): unknown {
  if (item == undefined) {
    return item;
  }
  switch (typeof item) {
    case "number":
      return Number.isFinite(item) ? Number(fn(item)) : Number.NaN;
    case "bigint":
      return fn(item);
    case "boolean":
      return Number(fn(Number(item)));
    case "string": {
      const num = +item;
      return Number.isFinite(num) ? Number(fn(num)) : Number.NaN;
    }
    case "object":
      if (isTime(item)) {
        const sec = toSec(item);
        return Number.isFinite(sec) ? Number(fn(sec)) : Number.NaN;
      }
      return item;
    default:
      return item;
  }
}

/**
 * Evaluates a `MessagePathExpression` to a single numeric scalar (`number | bigint`) without
 * allocating intermediate arrays or strings on the hot path.
 */
export function evaluateMessagePathScalar(
  message: Immutable<MessageEvent>,
  expression: Immutable<MessagePathExpression>,
): NumericValue | undefined {
  if (expression.topicName != undefined && message.topic !== expression.topicName) {
    return undefined;
  }
  return getCompiledEvaluator(expression.ast)(message.message);
}
