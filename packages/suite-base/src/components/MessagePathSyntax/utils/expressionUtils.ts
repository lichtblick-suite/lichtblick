// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ExpressionNode,
  forEachPathLeaf,
  mapPathLeaves,
  MessagePath,
  MessagePathExpression,
  parseMessagePath,
  parseMessagePathExpression,
} from "@lichtblick/message-path";
import { Immutable } from "@lichtblick/suite";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { Topic } from "@lichtblick/suite-base/players/types";

const LEGACY_TOPIC_PREFIX_RE = /^([0-9-][a-zA-Z0-9_/-]*)(?:[.[\]{}]|$)/;

export function hasLegacyTopicCandidate(path: string): boolean {
  return LEGACY_TOPIC_PREFIX_RE.test(path);
}

export function buildTopicPresenceMap(topics: readonly Topic[] | undefined): Record<string, true> {
  const map: Record<string, true> = {};
  if (Array.isArray(topics)) {
    for (const topic of topics) {
      map[topic.name] = true;
    }
  }
  return map;
}

export function normalizeLegacyTopicPath(
  path: string,
  knownTopics?: Readonly<Record<string, unknown>>,
): string {
  if (knownTopics == undefined) {
    return path;
  }
  const match = LEGACY_TOPIC_PREFIX_RE.exec(path);
  const candidateTopic = match?.[1];
  if (candidateTopic == undefined || !Object.hasOwn(knownTopics, candidateTopic)) {
    return path;
  }
  const escaped = candidateTopic.replace(/[\\"]/g, (ch) => `\\${ch}`);
  return `"${escaped}"${path.slice(candidateTopic.length)}`;
}

function wrapLegacyPathAsExpression(raw: string, legacyPath: MessagePath): MessagePathExpression {
  return {
    raw,
    topicName: legacyPath.topicName,
    ast: { type: "path", path: legacyPath },
    timeSeriesModifier: legacyPath.modifier === "derivative" ? "derivative" : undefined,
  };
}

export function parsePathWithLegacyFallback(
  path: string,
  knownTopics?: Readonly<Record<string, unknown>>,
): MessagePathExpression | undefined {
  const normalized = normalizeLegacyTopicPath(path, knownTopics);
  const expr = parseMessagePathExpression(normalized);
  if (expr == undefined) {
    if (LEGACY_TOPIC_PREFIX_RE.test(path)) {
      const legacy = parseMessagePath(path);
      return legacy ? wrapLegacyPathAsExpression(path, legacy) : undefined;
    }
    return undefined;
  }
  return normalized === path ? expr : { ...expr, raw: path };
}

function pathHasVariables(rosPath: Immutable<MessagePath>): boolean {
  for (const part of rosPath.messagePath) {
    if (part.type === "slice" && (typeof part.start === "object" || typeof part.end === "object")) {
      return true;
    }
    if (part.type === "filter" && typeof part.value === "object") {
      return true;
    }
  }
  return false;
}

export function expressionHasVariables(ast: Immutable<ExpressionNode>): boolean {
  return !forEachPathLeaf(ast as ExpressionNode, (path) => !pathHasVariables(path));
}

export function fillInGlobalVariablesInPath(
  rosPath: MessagePath,
  globalVariables: GlobalVariables,
): MessagePath {
  return {
    ...rosPath,
    messagePath: rosPath.messagePath.map((messagePathPart) => {
      if (messagePathPart.type === "slice") {
        const start =
          typeof messagePathPart.start === "object"
            ? Number(globalVariables[messagePathPart.start.variableName])
            : messagePathPart.start;
        const end =
          typeof messagePathPart.end === "object"
            ? Number(globalVariables[messagePathPart.end.variableName])
            : messagePathPart.end;

        return {
          ...messagePathPart,
          start: Number.isNaN(start) ? 0 : start,
          end: Number.isNaN(end) ? Infinity : end,
        };
      } else if (messagePathPart.type === "filter" && typeof messagePathPart.value === "object") {
        let value;
        const variable = globalVariables[messagePathPart.value.variableName];
        if (typeof variable === "number" || typeof variable === "string") {
          value = variable;
        }
        return { ...messagePathPart, value };
      }

      return messagePathPart;
    }),
  };
}

export function fillInGlobalVariablesInExpression(
  expression: Immutable<MessagePathExpression>,
  globalVariables: GlobalVariables,
): Immutable<MessagePathExpression> {
  if (!expressionHasVariables(expression.ast)) {
    return expression;
  }
  const nextAst = mapPathLeaves(expression.ast as ExpressionNode, (path) =>
    pathHasVariables(path) ? fillInGlobalVariablesInPath(path, globalVariables) : path,
  );
  return nextAst === expression.ast ? expression : { ...expression, ast: nextAst };
}
