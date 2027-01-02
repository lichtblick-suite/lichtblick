// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseMessagePath } from "./parseMessagePath";
import {
  ExpressionNode,
  MathFunctionName,
  MessagePath,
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
const MAX_EXPRESSION_DEPTH = 128;
const expressionCache = new Map<string, MessagePathExpression>();

type ParserState = {
  readonly input: string;
  pos: number;
  depth: number;
};

type PathScanState = {
  readonly start: number;
  inTopic: boolean;
  afterClosingDelim: boolean;
};

type InternalNode =
  | ExpressionNode
  | {
      readonly type: "timeSeries";
      readonly modifier: TimeSeriesModifierName;
      readonly arg: ExpressionNode;
      readonly offset: number;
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

function enterNested(s: ParserState): void {
  s.depth += 1;
  if (s.depth > MAX_EXPRESSION_DEPTH) {
    throw new ParseFailure("Expression exceeds maximum nesting depth", s.pos);
  }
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
  return Object.hasOwn(MESSAGE_PATH_FUNCTION_ARITY, name);
}

function assertExpectedArity(
  fnName: string,
  actualTotalArgs: number,
  expectedTotalArity: number,
  syntax: "suffix" | "prefix" | "legacyModifier",
  offset: number,
): void {
  if (actualTotalArgs === expectedTotalArity) {
    return;
  }
  const offsetDelta = syntax === "prefix" ? 0 : 1;
  throw new ParseFailure(
    `Function "${fnName}" expects ${expectedTotalArity - offsetDelta} argument(s), got ${actualTotalArgs - offsetDelta}`,
    offset,
  );
}

function buildFunctionCall(
  fnName: string,
  rawArgs: InternalNode[],
  syntax: "suffix" | "prefix" | "legacyModifier",
  offset: number,
): InternalNode {
  const args = Object.freeze(rawArgs.map(ensureExpressionNode));

  if (fnName === "derivative") {
    assertExpectedArity(fnName, args.length, 1, syntax, offset);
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

  assertExpectedArity(fnName, args.length, MESSAGE_PATH_FUNCTION_ARITY[fnName], syntax, offset);
  return Object.freeze({
    type: "call",
    functionName: fnName,
    args,
    syntax,
  });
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

const PREFIXED_RADIX_SPECS: Readonly<
  Record<
    string,
    { readonly isValidDigit: (ch: string | undefined) => boolean; readonly label: string }
  >
> = Object.freeze({
  x: { isValidDigit: isHexDigit, label: "hexadecimal" },
  b: { isValidDigit: isBinDigit, label: "binary" },
  o: { isValidDigit: isOctDigit, label: "octal" },
});

function consumeUnderscoreDigit(
  s: ParserState,
  isValidDigit: (ch: string | undefined) => boolean,
): void {
  if (!isValidDigit(s.input[s.pos + 1])) {
    throw new ParseFailure("Invalid underscore in numeric literal", s.pos);
  }
  s.pos += 2;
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
    } else if (ch === "_") {
      consumeUnderscoreDigit(s, isValidDigit);
    } else {
      break;
    }
  }
}

function scanPrefixedInteger(s: ParserState, start: number, prefixChar: string): ExpressionNode {
  const spec = PREFIXED_RADIX_SPECS[prefixChar.toLowerCase()];
  if (!spec) {
    throw new ParseFailure("Invalid numeric literal", start);
  }
  s.pos += 2;
  scanDigitsWithUnderscores(s, spec.isValidDigit);
  if (isIdentPart(s.input[s.pos])) {
    throw new ParseFailure(`Invalid ${spec.label} literal`, start);
  }
  const repr = s.input.slice(start, s.pos);
  return Object.freeze({ type: "literal", value: BigInt(repr.replaceAll("_", "")), repr });
}

function scanDecimalMantissa(s: ParserState): boolean {
  if (s.input[s.pos] === ".") {
    s.pos += 1;
    scanDigitsWithUnderscores(s, isDigit);
    return true;
  }
  scanDigitsWithUnderscores(s, isDigit);
  if (s.input[s.pos] !== ".") {
    return false;
  }
  const afterDot = s.input[s.pos + 1];
  if (isDigit(afterDot)) {
    s.pos += 1;
    scanDigitsWithUnderscores(s, isDigit);
    return true;
  }
  if (!isIdentStart(afterDot) && afterDot !== "@") {
    throw new ParseFailure("Decimal point must be followed by a digit", s.pos);
  }
  return false;
}

function scanOptionalExponent(s: ParserState): boolean {
  const expChar = s.input[s.pos];
  if (expChar !== "e" && expChar !== "E") {
    return false;
  }
  s.pos += 1;
  if (s.input[s.pos] === "+" || s.input[s.pos] === "-") {
    s.pos += 1;
  }
  scanDigitsWithUnderscores(s, isDigit);
  return true;
}

function scanNumber(s: ParserState): ExpressionNode {
  const start = s.pos;
  const first = s.input[start];
  const second = s.input[start + 1];

  if (first === "0" && second != undefined && "xXbBoO".includes(second)) {
    return scanPrefixedInteger(s, start, second);
  }
  if (first === "0" && (isDigit(second) || second === "_")) {
    throw new ParseFailure("Decimal integers cannot have leading zeros", start);
  }

  const hasFraction = scanDecimalMantissa(s);
  const hasExponent = scanOptionalExponent(s);
  if (isIdentPart(s.input[s.pos])) {
    throw new ParseFailure("Invalid numeric literal", start);
  }

  const repr = s.input.slice(start, s.pos);
  const cleaned = repr.replaceAll("_", "");
  return Object.freeze({
    type: "literal",
    value: hasFraction || hasExponent ? Number(cleaned) : BigInt(cleaned),
    repr,
  });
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

function isStopDot(input: string, dotIndex: number): boolean {
  return input[dotIndex + 1] === "@" || hasSuffixCallAtDot(input, dotIndex);
}

function isFieldAccessAfterDot(input: string, dotIndex: number): boolean {
  const afterDot = input[dotIndex + 1];
  if (afterDot === '"') {
    return true;
  }
  return isIdentStart(afterDot) && !hasSuffixCallAtDot(input, dotIndex);
}

function isPrefixCallAt(input: string, start: number): boolean {
  if (!isIdentStart(input[start])) {
    return false;
  }
  let idx = start + 1;
  while (isIdentPart(input[idx])) {
    idx += 1;
  }
  return input[idx] === "(";
}

function startsDigitLeadingPath(input: string, start: number): boolean {
  let idx = start + 1;
  while (isPathIdentPart(input[idx])) {
    idx += 1;
  }
  const next = input[idx];
  if (next === "[" || next === "{") {
    return true;
  }
  if (next === "/") {
    const afterSlash = input[idx + 1];
    if (afterSlash === '"') {
      return true;
    }
    return isIdentStart(afterSlash) && !isPrefixCallAt(input, idx + 1);
  }
  return next === "." && isFieldAccessAfterDot(input, idx);
}

function isBareDigitLeadingTopic(input: string, start: number): boolean {
  const first = input[start];
  const second = input[start + 1];
  if (first === "0" && second != undefined && "xXbBoO".includes(second)) {
    return false;
  }
  let idx = start + 1;
  let hasLetter = false;
  while (isPathIdentPart(input[idx])) {
    const ch = input[idx]!;
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      hasLetter = true;
    }
    idx += 1;
  }
  const next = input[idx];
  return hasLetter && next !== "." && next !== "+" && next !== "-";
}

function scanDigitLeadingPrimary(s: ParserState, start: number): InternalNode {
  if (startsDigitLeadingPath(s.input, start)) {
    return scanPath(s);
  }
  try {
    return scanNumber(s);
  } catch (err) {
    if (err instanceof ParseFailure && isBareDigitLeadingTopic(s.input, start)) {
      s.pos = start;
      return scanPath(s);
    }
    throw err;
  }
}

function consumeQuotedIdentifier(s: ParserState, start: number): void {
  s.pos += 1;
  while (s.pos < s.input.length) {
    const ch = s.input[s.pos];
    if (ch === "\\") {
      s.pos += 2;
    } else if (ch === '"') {
      s.pos += 1;
      return;
    } else {
      s.pos += 1;
    }
  }
  throw new ParseFailure("Unterminated string literal in message path", start);
}

function consumeUnescapedFilterString(s: ParserState, quote: '"' | "'", filterStart: number): void {
  s.pos += 1;
  while (s.pos < s.input.length) {
    if (s.input[s.pos] === quote) {
      s.pos += 1;
      return;
    }
    s.pos += 1;
  }
  throw new ParseFailure("Unterminated string literal in message path", filterStart);
}

function consumeBracketSection(s: ParserState, start: number): void {
  let depth = 1;
  s.pos += 1;
  while (s.pos < s.input.length && depth > 0) {
    const ch = s.input[s.pos];
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
    }
    s.pos += 1;
  }
  if (depth > 0) {
    throw new ParseFailure('Unterminated "[" in message path', start);
  }
}

function consumeBraceFilter(s: ParserState, start: number): void {
  let depth = 1;
  s.pos += 1;
  while (s.pos < s.input.length && depth > 0) {
    const ch = s.input[s.pos];
    if (ch === '"' || ch === "'") {
      consumeUnescapedFilterString(s, ch, start);
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
    }
    s.pos += 1;
  }
  if (depth > 0) {
    throw new ParseFailure('Unterminated "{" in message path', start);
  }
}

function validatePathParts(parsed: MessagePath, start: number, endPos: number): void {
  for (const part of parsed.messagePath) {
    if (part.type === "name" && part.repr === "") {
      throw new ParseFailure("Expected field name after '.'", endPos - 1);
    }
    if (part.type === "filter" && part.value == undefined) {
      throw new ParseFailure("Incomplete filter in message path", start + part.nameLoc);
    }
  }
}

function consumeTopLevelPathToken(s: ParserState, ps: PathScanState): boolean {
  const ch = s.input[s.pos];
  if (ch === '"') {
    if (s.pos > ps.start) {
      ps.inTopic = false;
    }
    consumeQuotedIdentifier(s, ps.start);
    ps.afterClosingDelim = true;
    return true;
  }
  if (ch === "[") {
    ps.inTopic = false;
    consumeBracketSection(s, ps.start);
    ps.afterClosingDelim = true;
    return true;
  }
  if (ch === "{") {
    ps.inTopic = false;
    consumeBraceFilter(s, ps.start);
    ps.afterClosingDelim = true;
    return true;
  }
  if (ch === ".") {
    if (isStopDot(s.input, s.pos)) {
      return false;
    }
    ps.inTopic = false;
    ps.afterClosingDelim = false;
    s.pos += 1;
    return true;
  }
  if (ch === "/") {
    if (!ps.inTopic || ps.afterClosingDelim) {
      return false;
    }
    s.pos += 1;
    return true;
  }
  if (isPathIdentPart(ch) && !ps.afterClosingDelim) {
    s.pos += 1;
    return true;
  }
  return false;
}

function scanPath(s: ParserState): ExpressionNode {
  const ps: PathScanState = { start: s.pos, inTopic: true, afterClosingDelim: false };
  while (s.pos < s.input.length && consumeTopLevelPathToken(s, ps)) {
    // Continue scanning message path characters.
  }

  const rawPath = s.input.slice(ps.start, s.pos);
  const parsed = parseMessagePath(rawPath);
  if (!parsed) {
    throw new ParseFailure(`Invalid message path "${rawPath}"`, ps.start);
  }

  validatePathParts(parsed, ps.start, s.pos);
  return Object.freeze({ type: "path", path: parsed });
}

function parseArgList(s: ParserState): InternalNode[] {
  const openOffset = s.pos;
  enterNested(s);
  s.pos += 1;
  skipWhitespace(s);
  const args: InternalNode[] = [];
  if (s.input[s.pos] === ")") {
    s.pos += 1;
    s.depth -= 1;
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
      s.depth -= 1;
      return args;
    }
    throw new ParseFailure(
      sep == undefined ? 'Unclosed "(" in function call' : 'Expected "," or ")"',
      sep == undefined ? openOffset : s.pos,
    );
  }
}

function parseParenthesized(s: ParserState, start: number): InternalNode {
  enterNested(s);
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
  s.depth -= 1;
  return inner;
}

function parsePrimary(s: ParserState): InternalNode {
  skipWhitespace(s);
  const start = s.pos;
  const ch = s.input[start];
  if (ch == undefined) {
    throw new ParseFailure("Unexpected end of expression", start);
  }

  if (ch === "(") {
    return parseParenthesized(s, start);
  }

  if (ch === "$") {
    throw new ParseFailure("Variables ($...) are only supported inside slices and filters", start);
  }

  if (isDigit(ch)) {
    return scanDigitLeadingPrimary(s, start);
  }

  if (ch === "." && isDigit(s.input[start + 1])) {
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
      return buildFunctionCall(fnName, parseArgList(s), "prefix", start);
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
    enterNested(s);
    s.pos += 2;
    skipWhitespace(s);
    const exponent = parseUnary(s);
    s.depth -= 1;
    return Object.freeze({
      type: "binary",
      operator: "**",
      left: ensureExpressionNode(base),
      right: ensureExpressionNode(exponent),
    });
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
    enterNested(s);
    s.pos += 1;
    const operand = parseUnary(s);
    s.depth -= 1;
    return Object.freeze({
      type: "unary",
      operator: ch,
      operand: ensureExpressionNode(operand),
    });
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
    left = Object.freeze({
      type: "binary",
      operator: ch,
      left: ensureExpressionNode(left),
      right: ensureExpressionNode(right),
    });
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
    left = Object.freeze({
      type: "binary",
      operator: op,
      left: ensureExpressionNode(left),
      right: ensureExpressionNode(right),
    });
  }
  return left;
}

function recordTopic(currentTopic: string | undefined, nextTopic: string): string {
  if (currentTopic == undefined) {
    return nextTopic;
  }
  if (currentTopic !== nextTopic) {
    throw new ParseFailure(
      `Expression cannot combine multiple topics ("${currentTopic}" and "${nextTopic}")`,
      0,
    );
  }
  return currentTopic;
}

/**
 * Iteratively visits every `"path"` leaf in an `ExpressionNode` in left-to-right order.
 * Returning `false` from `visitor` stops traversal early and returns `false`; otherwise returns `true`.
 */
export function forEachPathLeaf(
  ast: ExpressionNode,
  visitor: (path: MessagePath) => boolean | void,
): boolean {
  const stack: ExpressionNode[] = [ast];

  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "path":
        if (visitor(node.path) === false) {
          return false;
        }
        break;
      case "literal":
        break;
      case "unary":
        stack.push(node.operand);
        break;
      case "binary":
        stack.push(node.right, node.left);
        break;
      case "call":
        for (let i = node.args.length - 1; i >= 0; i -= 1) {
          stack.push(node.args[i]!);
        }
        break;
    }
  }

  return true;
}

/**
 * Transforms every `"path"` leaf in an `ExpressionNode`, preserving object identity (structural
 * sharing) whenever `mapper` returns the same `MessagePath` reference.
 */
export function mapPathLeaves(
  node: ExpressionNode,
  mapper: (path: MessagePath) => MessagePath,
): ExpressionNode {
  switch (node.type) {
    case "literal":
      return node;
    case "path": {
      const nextPath = mapper(node.path);
      return nextPath === node.path ? node : { type: "path", path: nextPath };
    }
    case "unary": {
      const operand = mapPathLeaves(node.operand, mapper);
      return operand === node.operand ? node : { ...node, operand };
    }
    case "binary": {
      const left = mapPathLeaves(node.left, mapper);
      const right = mapPathLeaves(node.right, mapper);
      return left === node.left && right === node.right ? node : { ...node, left, right };
    }
    case "call": {
      let changed = false;
      const args: ExpressionNode[] = [];
      for (const arg of node.args) {
        const nextArg = mapPathLeaves(arg, mapper);
        if (nextArg !== arg) {
          changed = true;
        }
        args.push(nextArg);
      }
      return changed ? { ...node, args } : node;
    }
  }
}

function collectTopicName(ast: ExpressionNode): string | undefined {
  let foundTopic: string | undefined;
  forEachPathLeaf(ast, (path) => {
    foundTopic = recordTopic(foundTopic, path.topicName);
  });
  return foundTopic;
}

export function tryParseMessagePathExpression(input: string): ParseExpressionResult {
  const cached = getCachedExpression(input);
  if (cached != undefined) {
    return { ok: true, value: cached };
  }

  const state: ParserState = { input, pos: 0, depth: 0 };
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

    const value: MessagePathExpression = Object.freeze(
      timeSeriesModifier != undefined
        ? { topicName, raw: input, ast, timeSeriesModifier }
        : { topicName, raw: input, ast },
    );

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
