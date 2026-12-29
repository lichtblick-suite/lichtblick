// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MessagePath, MessagePathExpression } from "@lichtblick/message-path";
import { Immutable } from "@lichtblick/suite";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import { isTypedArray } from "@lichtblick/suite-base/types/isTypedArray";

import {
  applyLegacyScalarModifier,
  evaluateMessagePathScalar,
  extractLegacyScalarModifier,
} from "./evaluateMessagePathExpression";
import { filterMatches } from "./filterMatches";

function isMessagePathExpression(
  pathOrExpression: Immutable<MessagePath> | Immutable<MessagePathExpression>,
): pathOrExpression is Immutable<MessagePathExpression> {
  return "ast" in pathOrExpression;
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

  const rosPath = filledInPath;

  // We don't care about messages that don't match the topic we're looking for.
  if (message.topic !== rosPath.topicName) {
    return [];
  }

  const results: unknown[] = [];

  function traverse(value: unknown, pathIndex: number): void {
    const pathPart = rosPath.messagePath[pathIndex];
    if (pathPart == undefined) {
      results.push(value);
      return;
    }
    if (value == undefined) {
      return;
    }
    switch (pathPart.type) {
      case "slice": {
        if (!Array.isArray(value) && !isTypedArray(value)) {
          return;
        }
        if (typeof pathPart.start === "object" || typeof pathPart.end === "object") {
          throw new Error("Variables in slices are not supported");
        }
        const { start, end } = pathPart;
        const len = value.length;
        const clampedStart = Math.max(start, -len);
        const clampedEnd = Math.min(end, len - 1);
        for (let i = clampedStart; i <= clampedEnd; i++) {
          const idx = i >= 0 ? i : len + i;
          if (idx >= 0 && idx < len) {
            traverse(value[idx], pathIndex + 1);
          }
        }
        return;
      }
      case "filter":
        if (!filterMatches(pathPart, value)) {
          return undefined;
        }
        traverse(value, pathIndex + 1);
        return;
      case "name":
        if (typeof value !== "object") {
          return undefined;
        }
        traverse((value as Record<string, unknown>)[pathPart.name], pathIndex + 1);
        return;
    }
  }
  traverse(message.message, 0);

  return results;
}
