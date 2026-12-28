// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type {
  ExpressionNode,
  MessagePathPart,
  MessagePath,
  MessagePathExpression,
  MessagePathName,
} from "@lichtblick/message-path";
import type { Immutable } from "@lichtblick/suite";
import type {
  SubscribePayload,
  SubscriptionPreloadType,
} from "@lichtblick/suite-base/players/types";

const typeIsName = (part: Immutable<MessagePathPart>) => part.type === "name";

function addLeafFields(rosPath: Immutable<MessagePath>, fields: Set<string>): boolean {
  const parts = rosPath.messagePath;
  const firstField: MessagePathName | undefined = parts.find(typeIsName);
  if (firstField == undefined || firstField.name.length === 0) {
    return false;
  }

  fields.add(firstField.name);

  for (const part of parts) {
    // Take all leading filters at the start of the path since these can be chained.
    if (part.type !== "filter") {
      break;
    }
    const field = part.path[0];
    if (field != undefined) {
      fields.add(field);
    }
  }

  return true;
}

export function pathToSubscribePayload(
  expression: Immutable<MessagePathExpression>,
  preloadType: SubscriptionPreloadType,
): SubscribePayload | undefined {
  if (expression.topicName == undefined) {
    return undefined;
  }

  // Always subscribe to the header so it is available for header stamp mode
  const fields = new Set(["header"]);
  const stack: Immutable<ExpressionNode>[] = [expression.ast];
  let hasPathLeaf = false;

  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "path":
        hasPathLeaf = true;
        if (!addLeafFields(node.path, fields)) {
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

  if (!hasPathLeaf) {
    return undefined;
  }

  return {
    topic: expression.topicName,
    preloadType,
    fields: Array.from(fields),
  };
}
