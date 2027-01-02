// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  forEachPathLeaf,
  MessagePath,
  MessagePathExpression,
  MessagePathPart,
  MessagePathStructureItem,
  MessagePathStructureItemMessage,
} from "@lichtblick/message-path";
import { Topic } from "@lichtblick/suite-base/players/types";

import { traverseStructure } from "../messagePathsForDatatype";

const NUMERIC_PRIMITIVE_TYPES: ReadonlySet<string> = new Set([
  "float32",
  "float64",
  "int8",
  "uint8",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
]);

const COMPOUND_SYNTAX_CHARS: ReadonlySet<string> = new Set([" ", "\t", "(", ")", "+", "*", "%"]);

type SlicePart = Extract<MessagePathPart, { type: "slice" }>;

export function isFiniteNumericString(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && Number.isFinite(Number(trimmed));
}

function isCompoundSyntaxAt(input: string, idx: number): boolean {
  const ch = input[idx]!;
  return COMPOUND_SYNTAX_CHARS.has(ch) || (ch === "." && input[idx + 1] === "@");
}

function skipInputQuote(input: string, start: number, quote: '"' | "'"): number {
  let idx = start + 1;
  while (idx < input.length) {
    if (quote === '"' && input[idx] === "\\") {
      idx += 2;
      continue;
    }
    if (input[idx] === quote) {
      return idx + 1;
    }
    idx += 1;
  }
  return idx;
}

export function hasUnquotedCompoundSyntax(input: string): boolean {
  let idx = 0;
  while (idx < input.length) {
    const ch = input[idx]!;
    if (ch === '"' || ch === "'") {
      idx = skipInputQuote(input, idx, ch);
      continue;
    }
    if (isCompoundSyntaxAt(input, idx)) {
      return true;
    }
    idx += 1;
  }
  return false;
}

function sameSliceBound(a: SlicePart["start"], b: SlicePart["end"]): boolean {
  if (typeof a === "object" && typeof b === "object") {
    return a.variableName === b.variableName;
  }
  return a === b;
}

function hasFilterBeforeNextMultiSlice(
  parts: readonly MessagePathPart[],
  startIdx: number,
): boolean {
  for (let i = startIdx; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.type === "filter") {
      return true;
    }
    if (part.type === "slice" && !sameSliceBound(part.start, part.end)) {
      return false;
    }
  }
  return false;
}

function hasUnfilteredMultiSlice(rosPath: MessagePath): boolean {
  const parts = rosPath.messagePath;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (
      part.type === "slice" &&
      !sameSliceBound(part.start, part.end) &&
      !hasFilterBeforeNextMultiSlice(parts, i + 1)
    ) {
      return true;
    }
  }
  return false;
}

function isNumericPrimitiveItem(item: MessagePathStructureItem | undefined): boolean {
  return item?.structureType === "primitive" && NUMERIC_PRIMITIVE_TYPES.has(item.primitiveType);
}

function isNumericMathTarget(item: MessagePathStructureItem | undefined): boolean {
  if (!item) {
    return false;
  }
  if (item.structureType === "primitive") {
    return NUMERIC_PRIMITIVE_TYPES.has(item.primitiveType);
  }
  if (item.structureType === "message") {
    const keys = Object.keys(item.nextByName);
    return (
      keys.length === 2 &&
      isNumericPrimitiveItem(item.nextByName.sec) &&
      isNumericPrimitiveItem(item.nextByName.nsec)
    );
  }
  return false;
}

function isValidMathLeaf(
  rosPath: MessagePath,
  topicsByName: ReadonlyMap<string, Topic>,
  structures: Record<string, MessagePathStructureItemMessage>,
  hasInvalidVariable: (rosPath: MessagePath) => boolean,
): boolean {
  if (hasUnfilteredMultiSlice(rosPath)) {
    return false;
  }
  if (hasInvalidVariable(rosPath)) {
    return false;
  }
  const leafTopic = topicsByName.get(rosPath.topicName);
  if (!leafTopic) {
    return false;
  }
  if (leafTopic.schemaName == undefined) {
    return true;
  }
  const rootStructure = structures[leafTopic.schemaName];
  if (!rootStructure) {
    return false;
  }
  const traversal = traverseStructure(rootStructure, rosPath.messagePath);
  return traversal.valid && isNumericMathTarget(traversal.structureItem);
}

export function validateCompoundExpression(
  expression: MessagePathExpression,
  topicsByName: ReadonlyMap<string, Topic>,
  structures: Record<string, MessagePathStructureItemMessage>,
  hasInvalidVariable: (rosPath: MessagePath) => boolean,
  validTypes: readonly string[] | undefined,
): boolean {
  if (expression.topicName == undefined) {
    return false;
  }
  if (
    validTypes != undefined &&
    !validTypes.includes("primitive") &&
    !validTypes.some((t) => NUMERIC_PRIMITIVE_TYPES.has(t))
  ) {
    return false;
  }

  return forEachPathLeaf(expression.ast, (leaf) =>
    isValidMathLeaf(leaf, topicsByName, structures, hasInvalidVariable),
  );
}
