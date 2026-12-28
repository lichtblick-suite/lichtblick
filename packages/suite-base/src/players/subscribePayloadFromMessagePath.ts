// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ExpressionNode,
  MessagePathPart,
  parseMessagePathExpression,
} from "@lichtblick/message-path";

import { SubscriptionPreloadType, SubscribePayload } from "./types";

type NamePart = MessagePathPart & { type: "name" };

function collectLeafFirstFields(node: ExpressionNode, fields: Set<string>): boolean {
  switch (node.type) {
    case "path": {
      const firstField = node.path.messagePath.find(
        (element): element is NamePart => element.type === "name",
      );
      if (!firstField || firstField.name.length === 0) {
        return false;
      }
      fields.add(firstField.name);
      return true;
    }
    case "literal":
      return true;
    case "unary":
      return collectLeafFirstFields(node.operand, fields);
    case "binary":
      return (
        collectLeafFirstFields(node.left, fields) && collectLeafFirstFields(node.right, fields)
      );
    case "call":
      for (const arg of node.args) {
        if (!collectLeafFirstFields(arg, fields)) {
          return false;
        }
      }
      return true;
  }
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
  if (parsed?.topicName == undefined) {
    return undefined;
  }

  // Plain single-path: preserve whole-topic subscription when no field is specified.
  if (parsed.ast.type === "path" && parsed.timeSeriesModifier == undefined) {
    const firstField = parsed.ast.path.messagePath.find(
      (element): element is NamePart => element.type === "name",
    );
    if (!firstField) {
      const payload: SubscribePayload = {
        topic: parsed.topicName,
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
      topic: parsed.topicName,
      preloadType: preloadType ?? "partial",
      fields: [firstField.name],
    };
    if (samplingRequest) {
      payload.samplingRequest = samplingRequest;
    }
    return payload;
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
