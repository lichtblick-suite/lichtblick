// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseMessagePath } from "./parseMessagePath";
import {
  ExpressionNode,
  MathFunctionName,
  MessagePathExpression,
  ParseExpressionResult,
  TimeSeriesModifierName,
} from "./types";

export const MESSAGE_PATH_FUNCTION_ARITY: Readonly<Record<MathFunctionName, 1 | 2>> = Object.freeze(
  {
    abs: 1,
    acos: 1,
    asin: 1,
    atan: 1,
    ceil: 1,
    cos: 1,
    log: 1,
    log1p: 1,
    log2: 1,
    log10: 1,
    round: 1,
    sign: 1,
    sin: 1,
    sqrt: 1,
    tan: 1,
    trunc: 1,
    negative: 1,
    degrees: 1,
    rad2deg: 1,
    radians: 1,
    deg2rad: 1,
    add: 2,
    sub: 2,
    mul: 2,
    div: 2,
  },
);

const MAX_EXPRESSION_CACHE_SIZE = 512;
const expressionCache = new Map<string, MessagePathExpression>();

type ParserState = {
  readonly input: string;
  pos: number;
};

type InternalNode =
  | ExpressionNode
  | {
      type: "timeSeries";
      modifier: TimeSeriesModifierName;
      arg: ExpressionNode;
      offset: number;
    };

class ParseFailure extends Error {
  public readonly offset: number;

  public constructor(message: string, offset: number) {
    super(message);
    this.offset = offset;
  }
}

function getCachedExpression(input: string): MessagePathExpression | undefined {
  const cached = expressionCache.get(input);
  if (cached != undefined) {
    expressionCache.delete(input);
    expressionCache.set(input, cached);
  }
  return cached;
}

function setCachedExpression(input: string, expr: MessagePathExpression): void {
  if (expressionCache.size >= MAX_EXPRESSION_CACHE_SIZE) {
    const oldestKey = expressionCache.keys().next().value;
    if (oldestKey != undefined) {
      expressionCache.delete(oldestKey);
    }
  }
  expressionCache.set(input, expr);
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isDigit(ch: string | undefined): boolean {
  return ch != undefined && ch >= "0" && ch <= "9";
}

function isIdentStart(ch: string | undefined): boolean {
  return ch != undefined && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_");
}

function isIdentPart(ch: string | undefined): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isPathIdentPart(ch: string | undefined): boolean {
  return isIdentPart(ch) || ch === "-";
}

function skipWhitespace(s: ParserState): void {
  while (isWhitespace(s.input[s.pos])) {
    s.pos += 1;
  }
}

function scanIdentifier(s: ParserState): string {
  const start = s.pos;
  if (!isIdentStart(s.input[s.pos])) {
    return "";
  }
  s.pos += 1;
  while (isIdentPart(s.input[s.pos])) {
    s.pos += 1;
  }
  return s.input.slice(start, s.pos);
}

function ensureExpressionNode(node: InternalNode): ExpressionNode {
  if (node.type === "timeSeries") {
    throw new ParseFailure(
      `Time-series function "${node.modifier}" can only be applied at the end of an expression`,
      node.offset,
    );
  }
  return node;
}

function isMathFunctionName(name: string): name is MathFunctionName {
  return Object.prototype.hasOwnProperty.call(MESSAGE_PATH_FUNCTION_ARITY, name);
}

function buildFunctionCall(
  fnName: string,
  rawArgs: InternalNode[],
  syntax: "suffix" | "prefix" | "legacyModifier",
  offset: number,
): InternalNode {
  const args = rawArgs.map(ensureExpressionNode);

  if (fnName === "derivative") {
    if (args.length !== 1) {
      const expected = syntax === "prefix" ? 1 : 0;
      const actual = syntax === "prefix" ? args.length : args.length - 1;
      throw new ParseFailure(
        `Function "derivative" expects ${expected} argument(s), got ${actual}`,
        offset,
      );
    }
    return {
      type: "timeSeries",
      modifier: "derivative",
      arg: args[0]!,
      offset,
    };
  }

  if (!isMathFunctionName(fnName)) {
    throw new ParseFailure(`Unknown function "${fnName}"`, offset);
  }

  const expectedArity = MESSAGE_PATH_FUNCTION_ARITY[fnName];
  if (args.length !== expectedArity) {
    const expected = syntax === "prefix" ? expectedArity : expectedArity - 1;
    const actual = syntax === "prefix" ? args.length : args.length - 1;
    throw new ParseFailure(
      `Function "${fnName}" expects ${expected} argument(s), got ${actual}`,
      offset,
    );
  }

  return {
    type: "call",
    functionName: fnName,
    args,
    syntax,
  };
}

function scanDigitsWithUnderscores(
  s: ParserState,
  isValidDigit: (ch: string | undefined) => boolean,
): void {
  if (!isValidDigit(s.input[s.pos])) {
    throw new ParseFailure("Invalid numeric literal", s.pos);
  }
  s.pos += 1;
  while (s.pos < s.input.length) {
    const ch = s.input[s.pos];
    if (isValidDigit(ch)) {
      s.pos += 1;
      continue;
    }
    if (ch === "_") {
      if (!isValidDigit(s.input[s.pos + 1])) {
        throw new ParseFailure("Invalid underscore in numeric literal", s.pos);
      }
      s.pos += 2;
      continue;
    }
    break;
  }
}

function isHexDigit(ch: string | undefined): boolean {
  return isDigit(ch) || (ch != undefined && ((ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F")));
}

function isOctDigit(ch: string | undefined): boolean {
  return ch != undefined && ch >= "0" && ch <= "7";
}

function isBinDigit(ch: string | undefined): boolean {
  return ch === "0" || ch === "1";
}

function scanNumber(s: ParserState): ExpressionNode {
  const start = s.pos;
  const first = s.input[start];
  const second = s.input[start + 1];

  if (first === "0" && (second === "x" || second === "X")) {
    s.pos += 2;
    scanDigitsWithUnderscores(s, isHexDigit);
    if (isIdentPart(s.input[s.pos])) {
      throw new ParseFailure("Invalid hexadecimal literal", start);
    }
    const repr = s.input.slice(start, s.pos);
    return { type: "literal", value: BigInt(repr.replaceAll("_", "")), repr };
  }

  if (first === "0" && (second === "b" || second === "B")) {
    s.pos += 2;
    scanDigitsWithUnderscores(s, isBinDigit);
    if (isIdentPart(s.input[s.pos])) {
      throw new ParseFailure("Invalid binary literal", start);
    }
    const repr = s.input.slice(start, s.pos);
    return { type: "literal", value: BigInt(repr.replaceAll("_", "")), repr };
  }

  if (first === "0" && (second === "o" || second === "O")) {
    s.pos += 2;
    scanDigitsWithUnderscores(s, isOctDigit);
    if (isIdentPart(s.input[s.pos])) {
      throw new ParseFailure("Invalid octal literal", start);
    }
    const repr = s.input.slice(start, s.pos);
    return { type: "literal", value: BigInt(repr.replaceAll("_", "")), repr };
  }

  if (first === "0" && (isDigit(second) || second === "_")) {
    throw new ParseFailure("Decimal integers cannot have leading zeros", start);
  }

  let isFloat = false;
  if (first === ".") {
    isFloat = true;
    s.pos += 1;
    scanDigitsWithUnderscores(s, isDigit);
  } else {
    scanDigitsWithUnderscores(s, isDigit);
    if (s.input[s.pos] === ".") {
      const afterDot = s.input[s.pos + 1];
      if (isDigit(afterDot)) {
        isFloat = true;
        s.pos += 1;
        scanDigitsWithUnderscores(s, isDigit);
      } else if (!isIdentStart(afterDot) && afterDot !== "@") {
        throw new ParseFailure("Decimal point must be followed by a digit", s.pos);
      }
    }
  }

  const expChar = s.input[s.pos];
  if (expChar === "e" || expChar === "E") {
    isFloat = true;
    s.pos += 1;
    if (s.input[s.pos] === "+" || s.input[s.pos] === "-") {
      s.pos += 1;
    }
    scanDigitsWithUnderscores(s, isDigit);
  }

  if (isIdentPart(s.input[s.pos])) {
    throw new ParseFailure("Invalid numeric literal", start);
  }

  const repr = s.input.slice(start, s.pos);
  const cleaned = repr.replaceAll("_", "");
  return {
    type: "literal",
    value: isFloat ? Number(cleaned) : BigInt(cleaned),
    repr,
  };
}

function hasSuffixCallAtDot(input: string, dotIndex: number): boolean {
  let idx = dotIndex + 1;
  if (!isIdentStart(input[idx])) {
    return false;
  }
  idx += 1;
  while (isIdentPart(input[idx])) {
    idx += 1;
  }
  return input[idx] === "(";
}

function scanPath(s: ParserState): ExpressionNode {
  const start = s.pos;
  let inTopic = true;
  let inDouble = false;
  let inSingle = false;
  let brackets = 0;
  let braces = 0;
  let afterClosingDelim = false;

  while (s.pos < s.input.length) {
    const ch = s.input[s.pos]!;

    if (inDouble) {
      if (ch === "\\") {
        s.pos += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        if (brackets === 0 && braces === 0) {
          afterClosingDelim = true;
        }
      }
      s.pos += 1;
      continue;
    }

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      s.pos += 1;
      continue;
    }

    if (brackets > 0) {
      if (ch === "[") {
        brackets += 1;
      } else if (ch === "]") {
        brackets -= 1;
        if (brackets === 0) {
          afterClosingDelim = true;
        }
      }
      s.pos += 1;
      continue;
    }

    if (braces > 0) {
      if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === "{") {
        braces += 1;
      } else if (ch === "}") {
        braces -= 1;
        if (braces === 0) {
          afterClosingDelim = true;
        }
      }
      s.pos += 1;
      continue;
    }

    if (ch === '"') {
      if (s.pos > start) {
        inTopic = false;
      }
      inDouble = true;
      afterClosingDelim = false;
      s.pos += 1;
      continue;
    }

    if (ch === "[") {
      inTopic = false;
      brackets = 1;
      afterClosingDelim = false;
      s.pos += 1;
      continue;
    }

    if (ch === "{") {
      inTopic = false;
      braces = 1;
      afterClosingDelim = false;
      s.pos += 1;
      continue;
    }

    if (ch === ".") {
      if (s.input[s.pos + 1] === "@" || hasSuffixCallAtDot(s.input, s.pos)) {
        break;
      }
      inTopic = false;
      afterClosingDelim = false;
      s.pos += 1;
      continue;
    }

    if (ch === "/") {
      if (inTopic && !afterClosingDelim) {
        s.pos += 1;
        continue;
      }
      break;
    }

    if (isPathIdentPart(ch) && !afterClosingDelim) {
      s.pos += 1;
      continue;
    }

    break;
  }

  if (inDouble || inSingle) {
    throw new ParseFailure("Unterminated string literal in message path", start);
  }
  if (brackets > 0) {
    throw new ParseFailure('Unterminated "[" in message path', start);
  }
  if (braces > 0) {
    throw new ParseFailure('Unterminated "{" in message path', start);
  }

  const rawPath = s.input.slice(start, s.pos);
  const parsed = parseMessagePath(rawPath);
  if (!parsed) {
    throw new ParseFailure(`Invalid message path "${rawPath}"`, start);
  }

  for (const part of parsed.messagePath) {
    if (part.type === "name" && part.repr === "") {
      throw new ParseFailure("Expected field name after '.'", s.pos - 1);
    }
    if (part.type === "filter" && part.value == undefined) {
      throw new ParseFailure("Incomplete filter in message path", start + part.nameLoc);
    }
  }

  return { type: "path", path: parsed };
}

function parseArgList(s: ParserState): InternalNode[] {
  const openOffset = s.pos;
  s.pos += 1;
  skipWhitespace(s);
  const args: InternalNode[] = [];
  if (s.input[s.pos] === ")") {
    s.pos += 1;
    return args;
  }

  for (;;) {
    args.push(parseAddSub(s));
    skipWhitespace(s);
    const sep = s.input[s.pos];
    if (sep === ",") {
      s.pos += 1;
      skipWhitespace(s);
      if (s.input[s.pos] === ")") {
        throw new ParseFailure("Trailing comma in function arguments is not allowed", s.pos);
      }
      continue;
    }
    if (sep === ")") {
      s.pos += 1;
      return args;
    }
    throw new ParseFailure(
      sep == undefined ? 'Unclosed "(" in function call' : 'Expected "," or ")"',
      sep == undefined ? openOffset : s.pos,
    );
  }
}

function parsePrimary(s: ParserState): InternalNode {
  skipWhitespace(s);
  const start = s.pos;
  const ch = s.input[start];
  if (ch == undefined) {
    throw new ParseFailure("Unexpected end of expression", start);
  }

  if (ch === "(") {
    s.pos += 1;
    skipWhitespace(s);
    if (s.input[s.pos] === ")") {
      throw new ParseFailure("Empty parentheses are not allowed", start);
    }
    const inner = parseAddSub(s);
    skipWhitespace(s);
    if (s.input[s.pos] !== ")") {
      throw new ParseFailure('Expected ")"', s.pos);
    }
    s.pos += 1;
    return inner;
  }

  if (ch === "$") {
    throw new ParseFailure("Variables ($...) are only supported inside slices and filters", start);
  }

  if (isDigit(ch) || (ch === "." && isDigit(s.input[start + 1]))) {
    return scanNumber(s);
  }

  if (isIdentStart(ch)) {
    let endIdent = start + 1;
    while (isIdentPart(s.input[endIdent])) {
      endIdent += 1;
    }
    if (s.input[endIdent] === "(") {
      const fnName = s.input.slice(start, endIdent);
      s.pos = endIdent;
      const args = parseArgList(s);
      return buildFunctionCall(fnName, args, "prefix", start);
    }
    return scanPath(s);
  }

  if (ch === "/" || ch === '"') {
    return scanPath(s);
  }

  throw new ParseFailure(`Unexpected token "${ch}"`, start);
}

function parsePostfix(s: ParserState, expr: InternalNode): InternalNode {
  let current = expr;
  while (s.input[s.pos] === ".") {
    const dotOffset = s.pos;
    if (s.input[s.pos + 1] === "@") {
      s.pos += 2;
      const fnOffset = s.pos;
      const fnName = scanIdentifier(s);
      if (fnName.length === 0) {
        throw new ParseFailure("Expected function name after '.@'", fnOffset);
      }
      const extraArgs = s.input[s.pos] === "(" ? parseArgList(s) : [];
      current = buildFunctionCall(fnName, [current, ...extraArgs], "legacyModifier", fnOffset);
      continue;
    }

    s.pos += 1;
    const fnOffset = s.pos;
    const fnName = scanIdentifier(s);
    if (fnName.length === 0) {
      throw new ParseFailure("Expected function name after '.'", dotOffset);
    }
    if (s.input[s.pos] !== "(") {
      throw new ParseFailure(`Expected "(" after ".${fnName}"`, s.pos);
    }
    const extraArgs = parseArgList(s);
    current = buildFunctionCall(fnName, [current, ...extraArgs], "suffix", fnOffset);
  }
  return current;
}

function parsePower(s: ParserState): InternalNode {
  const base = parsePostfix(s, parsePrimary(s));
  const savedPos = s.pos;
  skipWhitespace(s);
  if (s.input[s.pos] === "*" && s.input[s.pos + 1] === "*") {
    s.pos += 2;
    skipWhitespace(s);
    const exponent = parseUnary(s);
    return {
      type: "binary",
      operator: "**",
      left: ensureExpressionNode(base),
      right: ensureExpressionNode(exponent),
    };
  }
  s.pos = savedPos;
  return base;
}

function parseUnary(s: ParserState): InternalNode {
  skipWhitespace(s);
  const ch = s.input[s.pos];
  if (ch === "+" || ch === "-") {
    if (s.input[s.pos + 1] === ch) {
      throw new ParseFailure(`Unexpected "${ch}${ch}"`, s.pos);
    }
    s.pos += 1;
    const operand = parseUnary(s);
    return {
      type: "unary",
      operator: ch,
      operand: ensureExpressionNode(operand),
    };
  }
  return parsePower(s);
}

function parseMulDivMod(s: ParserState): InternalNode {
  let left = parseUnary(s);
  for (;;) {
    const savedPos = s.pos;
    skipWhitespace(s);
    const ch = s.input[s.pos];
    if ((ch === "*" && s.input[s.pos + 1] === "*") || (ch !== "*" && ch !== "/" && ch !== "%")) {
      s.pos = savedPos;
      break;
    }
    if (ch === "/" && s.input[s.pos + 1] === "/") {
      throw new ParseFailure('Unexpected "//"', s.pos);
    }
    s.pos += 1;
    skipWhitespace(s);
    const right = parseUnary(s);
    left = {
      type: "binary",
      operator: ch,
      left: ensureExpressionNode(left),
      right: ensureExpressionNode(right),
    };
  }
  return left;
}

function parseAddSub(s: ParserState): InternalNode {
  let left = parseMulDivMod(s);
  for (;;) {
    const savedPos = s.pos;
    skipWhitespace(s);
    const op = s.input[s.pos];
    if (op !== "+" && op !== "-") {
      s.pos = savedPos;
      break;
    }
    if (s.input[s.pos + 1] === op) {
      throw new ParseFailure(`Unexpected "${op}${op}"`, s.pos);
    }
    s.pos += 1;
    skipWhitespace(s);
    const right = parseMulDivMod(s);
    left = {
      type: "binary",
      operator: op,
      left: ensureExpressionNode(left),
      right: ensureExpressionNode(right),
    };
  }
  return left;
}

function collectTopicName(ast: ExpressionNode): string | undefined {
  let foundTopic: string | undefined;

  function visit(node: ExpressionNode): void {
    switch (node.type) {
      case "path":
        if (foundTopic == undefined) {
          foundTopic = node.path.topicName;
        } else if (foundTopic !== node.path.topicName) {
          throw new ParseFailure(
            `Expression cannot combine multiple topics ("${foundTopic}" and "${node.path.topicName}")`,
            0,
          );
        }
        return;
      case "literal":
        return;
      case "unary":
        visit(node.operand);
        return;
      case "binary":
        visit(node.left);
        visit(node.right);
        return;
      case "call":
        for (const arg of node.args) {
          visit(arg);
        }
        return;
    }
  }

  visit(ast);
  return foundTopic;
}

export function tryParseMessagePathExpression(input: string): ParseExpressionResult {
  const cached = getCachedExpression(input);
  if (cached != undefined) {
    return { ok: true, value: cached };
  }

  const state: ParserState = { input, pos: 0 };
  skipWhitespace(state);
  if (state.pos >= input.length) {
    return { ok: false, error: "Empty expression", offset: 0 };
  }

  try {
    const root = parseAddSub(state);
    skipWhitespace(state);
    if (state.pos < input.length) {
      throw new ParseFailure(`Unexpected token "${input[state.pos]}"`, state.pos);
    }

    let ast: ExpressionNode;
    let timeSeriesModifier: TimeSeriesModifierName | undefined;
    if (root.type === "timeSeries") {
      ast = root.arg;
      timeSeriesModifier = root.modifier;
    } else {
      ast = root;
    }

    const topicName = collectTopicName(ast);
    if (timeSeriesModifier != undefined && topicName == undefined) {
      throw new ParseFailure(
        `Time-series function "${timeSeriesModifier}" requires a message path`,
        root.type === "timeSeries" ? root.offset : 0,
      );
    }

    const value: MessagePathExpression =
      timeSeriesModifier != undefined
        ? { topicName, raw: input, ast, timeSeriesModifier }
        : { topicName, raw: input, ast };

    setCachedExpression(input, value);
    return { ok: true, value };
  } catch (err: unknown) {
    if (err instanceof ParseFailure) {
      return { ok: false, error: err.message, offset: err.offset };
    }
    throw err;
  }
}

export function parseMessagePathExpression(input: string): MessagePathExpression | undefined {
  const result = tryParseMessagePathExpression(input);
  return result.ok ? result.value : undefined;
}
