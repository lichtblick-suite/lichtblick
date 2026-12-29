// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MessagePath, MessagePathExpression, MessagePathPart } from "@lichtblick/message-path";
import { Immutable } from "@lichtblick/suite";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import { isTypedArray } from "@lichtblick/suite-base/types/isTypedArray";

import {
  applyLegacyScalarModifier,
  evaluateMessagePathScalar,
  extractLegacyScalarModifier,
} from "./evaluateMessagePathExpression";
import { filterMatches } from "./filterMatches";

type SlicePart = Extract<MessagePathPart, { type: "slice" }>;

function isMessagePathExpression(
  pathOrExpression: Immutable<MessagePath> | Immutable<MessagePathExpression>,
): pathOrExpression is Immutable<MessagePathExpression> {
  return "ast" in pathOrExpression;
}

function traverseSlice(
  value: unknown,
  pathPart: Immutable<SlicePart>,
  parts: Immutable<MessagePathPart[]>,
  pathIndex: number,
  results: unknown[],
): void {
  if (!Array.isArray(value) && !isTypedArray(value)) {
    return;
  }
  if (typeof pathPart.start === "object" || typeof pathPart.end === "object") {
    throw new TypeError("Variables in slices are not supported");
  }
  const len = value.length;
  const clampedStart = Math.max(pathPart.start, -len);
  const clampedEnd = Math.min(pathPart.end, len - 1);
  for (let i = clampedStart; i <= clampedEnd; i++) {
    const idx = i >= 0 ? i : len + i;
    if (idx >= 0 && idx < len) {
      traverseMessagePath(value[idx], parts, pathIndex + 1, results);
    }
  }
}

function traverseMessagePath(
  value: unknown,
  parts: Immutable<MessagePathPart[]>,
  pathIndex: number,
  results: unknown[],
): void {
  const pathPart = parts[pathIndex];
  if (pathPart == undefined) {
    results.push(value);
    return;
  }
  if (value == undefined) {
    return;
  }
  switch (pathPart.type) {
    case "slice":
      traverseSlice(value, pathPart, parts, pathIndex, results);
      return;
    case "filter":
      if (filterMatches(pathPart, value)) {
        traverseMessagePath(value, parts, pathIndex + 1, results);
      }
      return;
    case "name":
      if (typeof value === "object") {
        traverseMessagePath(
          (value as Record<string, unknown>)[pathPart.name],
          parts,
          pathIndex + 1,
          results,
        );
      }
      return;
  }
}

/**
 * Execute the given message path or expression to extract item(s) from the message.
 */
export function simpleGetMessagePathDataItems(
  message: Immutable<MessageEvent>,
  filledInPath: Immutable<MessagePath> | Immutable<MessagePathExpression>,
): unknown[] {
  if (isMessagePathExpression(filledInPath)) {
    if (filledInPath.ast.type === "path") {
      return simpleGetMessagePathDataItems(message, filledInPath.ast.path);
    }
    const legacy = extractLegacyScalarModifier(filledInPath);
    if (legacy != undefined) {
      const items = simpleGetMessagePathDataItems(message, legacy.path);
      for (let i = 0; i < items.length; i += 1) {
        items[i] = applyLegacyScalarModifier(items[i], legacy.fn);
      }
      return items;
    }
    const scalar = evaluateMessagePathScalar(message, filledInPath);
    return scalar == undefined ? [] : [scalar];
  }

  // We don't care about messages that don't match the topic we're looking for.
  if (message.topic !== filledInPath.topicName) {
    return [];
  }

  const results: unknown[] = [];
  traverseMessagePath(message.message, filledInPath.messagePath, 0, results);
  return results;
}
