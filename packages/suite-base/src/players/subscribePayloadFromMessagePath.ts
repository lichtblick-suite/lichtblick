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

import { SubscriptionPreloadType, SubscribePayload } from "./types";

type NamePart = MessagePathPart & { type: "name" };

function buildSinglePathPayload(
  rosPath: MessagePath,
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

function collectPathLeafFields(rosPath: MessagePath, fields: Set<string>): boolean {
  for (const part of rosPath.messagePath) {
    if (part.type === "filter") {
      const filterField = part.path[0];
      if (filterField != undefined && filterField.length > 0) {
        fields.add(filterField);
      }
      continue;
    }
    if (part.type === "name") {
      if (part.name.length === 0) {
        return false;
      }
      fields.add(part.name);
      return true;
    }
  }
  return false;
}

function collectLeafFirstFields(node: ExpressionNode, fields: Set<string>): boolean {
  switch (node.type) {
    case "path":
      return collectPathLeafFields(node.path, fields);
    case "literal":
      return true;
    case "unary":
      return collectLeafFirstFields(node.operand, fields);
    case "binary":
      return (
        collectLeafFirstFields(node.left, fields) && collectLeafFirstFields(node.right, fields)
      );
    case "call":
      return node.args.every((arg) => collectLeafFirstFields(arg, fields));
  }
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

function getPlainOrLegacyPath(ast: Immutable<ExpressionNode>): Immutable<MessagePath> | undefined {
  if (ast.type === "path") {
    return ast.path;
  }
  if (
    ast.type === "call" &&
    ast.syntax === "legacyModifier" &&
    ast.args.length === 1 &&
    ast.args[0]?.type === "path"
  ) {
    return ast.args[0].path;
  }
  return undefined;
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
  const singlePath = getPlainOrLegacyPath(parsed.ast);
  if (singlePath) {
    return buildSinglePathPayload(singlePath as MessagePath, preloadType, samplingRequest);
  }

  // Compound expression: require explicit top-level fields on every path leaf so typing an
  // incomplete leaf never triggers full-message deserialization across the preload budget.
  const fieldSet = new Set<string>();
  if (!collectLeafFirstFields(parsed.ast, fieldSet) || fieldSet.size === 0) {
    return undefined;
  }

  const payload: SubscribePayload = {
    topic: parsed.topicName,
    preloadType: preloadType ?? "partial",
    fields: Array.from(fieldSet),
  };
  if (samplingRequest) {
    payload.samplingRequest = samplingRequest;
  }
  return payload;
}
