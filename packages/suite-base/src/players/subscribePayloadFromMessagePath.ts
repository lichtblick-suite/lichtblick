// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ExpressionNode,
  MessagePath,
  MessagePathPart,
  parseMessagePath,
  parseMessagePathExpression,
} from "@lichtblick/message-path";
import { Immutable } from "@lichtblick/suite";
import { extractLegacyScalarModifier } from "@lichtblick/suite-base/components/MessagePathSyntax/evaluateMessagePathExpression";

import { SubscriptionPreloadType, SubscribePayload } from "./types";

type NamePart = MessagePathPart & { type: "name" };

function buildSinglePathPayload(
  rosPath: Immutable<MessagePath>,
  preloadType?: SubscriptionPreloadType,
  samplingRequest?: SubscribePayload["samplingRequest"],
): undefined | SubscribePayload {
  const firstField = rosPath.messagePath.find(
    (element): element is NamePart => element.type === "name",
  );
  if (!firstField) {
    const payload: SubscribePayload = {
      topic: rosPath.topicName,
      preloadType: preloadType ?? "partial",
    };
    if (samplingRequest) {
      payload.samplingRequest = samplingRequest;
    }
    return payload;
  }
  if (firstField.name.length === 0) {
    return undefined;
  }
  const payload: SubscribePayload = {
    topic: rosPath.topicName,
    preloadType: preloadType ?? "partial",
    fields: [firstField.name],
  };
  if (samplingRequest) {
    payload.samplingRequest = samplingRequest;
  }
  return payload;
}

function collectPathLeafFields(rosPath: Immutable<MessagePath>, fields: Set<string>): boolean {
  const parts = rosPath.messagePath;
  const firstField = parts.find((element): element is NamePart => element.type === "name");
  if (!firstField || firstField.name.length === 0) {
    return false;
  }

  fields.add(firstField.name);

  for (const part of parts) {
    if (part.type !== "filter") {
      break;
    }
    const filterField = part.path[0];
    if (filterField != undefined && filterField.length > 0) {
      fields.add(filterField);
    }
  }
  return true;
}

/**
 * Collects the union of top-level fields and leading root-filter fields across all path leaves in
 * `ast`. Returns `undefined` when `ast` contains no path leaves or any leaf lacks a field name.
 */
export function collectExpressionFields(
  ast: Immutable<ExpressionNode>,
  initialFields?: readonly string[],
): string[] | undefined {
  const fields = new Set<string>(initialFields);
  const stack: Immutable<ExpressionNode>[] = [ast];
  let hasPathLeaf = false;

  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "path":
        hasPathLeaf = true;
        if (!collectPathLeafFields(node.path, fields)) {
          return undefined;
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

  return hasPathLeaf ? Array.from(fields) : undefined;
}

const LEGACY_NUMERIC_TOPIC_PATH_RE = /^\d[a-zA-Z0-9_/-]*(?:[.[\]{}]|$)/;
const BARE_DIGITS_RE = /^\d+$/;

function tryBuildLegacyNumericPayload(
  path: string,
  preloadType?: SubscriptionPreloadType,
  samplingRequest?: SubscribePayload["samplingRequest"],
): undefined | SubscribePayload {
  const legacyPath = parseMessagePath(path);
  return legacyPath ? buildSinglePathPayload(legacyPath, preloadType, samplingRequest) : undefined;
}

/**
 * Builds a SubscribePayload from a message path or expression, requesting the union of top-level
 * fields referenced across all path leaves.
 */
export function subscribePayloadFromMessagePath(
  path: string,
  preloadType?: SubscriptionPreloadType,
  samplingRequest?: SubscribePayload["samplingRequest"],
): undefined | SubscribePayload {
  const parsed = parseMessagePathExpression(path);
  if (parsed == undefined) {
    return LEGACY_NUMERIC_TOPIC_PATH_RE.test(path)
      ? tryBuildLegacyNumericPayload(path, preloadType, samplingRequest)
      : undefined;
  }
  if (parsed.topicName == undefined) {
    return parsed.ast.type === "literal" && BARE_DIGITS_RE.test(path)
      ? tryBuildLegacyNumericPayload(path, preloadType, samplingRequest)
      : undefined;
  }

  // Plain single-path (including legacy modifiers like `.@derivative` or `.@abs`): preserve
  // whole-topic subscription when no field is specified.
  const singlePath =
    parsed.ast.type === "path" ? parsed.ast.path : extractLegacyScalarModifier(parsed)?.path;
  if (singlePath) {
    return buildSinglePathPayload(singlePath, preloadType, samplingRequest);
  }

  // Compound expression: require explicit top-level fields on every path leaf so typing an
  // incomplete leaf never triggers full-message deserialization across the preload budget.
  const fields = collectExpressionFields(parsed.ast);
  if (!fields || fields.length === 0) {
    return undefined;
  }

  const payload: SubscribePayload = {
    topic: parsed.topicName,
    preloadType: preloadType ?? "partial",
    fields,
  };
  if (samplingRequest) {
    payload.samplingRequest = samplingRequest;
  }
  return payload;
}
