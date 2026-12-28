// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2025 Takayuki Honda <takayuki.honda@tier4.jp>
// SPDX-License-Identifier: MPL-2.0

import {
  ExpressionNode,
  MessagePathPart,
  parseMessagePathExpression,
} from "@lichtblick/message-path";
import { Immutable, MessageEvent } from "@lichtblick/suite";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";

import { normalizePieChartData } from "./handleFrame";
import type { PieChartState, PieChartAction } from "../types";

const CONSTANT_EVAL_MESSAGE: Immutable<MessageEvent> = {
  topic: "",
  receiveTime: { sec: 0, nsec: 0 },
  schemaName: "",
  sizeInBytes: 0,
  message: {},
};

export type HandlePathProps = {
  state: PieChartState;
  action: Extract<PieChartAction, { type: "path" }>;
};

function partUsesVariables(part: Immutable<MessagePathPart>): boolean {
  if (part.type === "filter") {
    return typeof part.value === "object";
  }
  if (part.type === "slice") {
    return typeof part.start === "object" || typeof part.end === "object";
  }
  return false;
}

function expressionUsesVariables(ast: Immutable<ExpressionNode>): boolean {
  const stack: Immutable<ExpressionNode>[] = [ast];
  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "path":
        if (node.path.messagePath.some(partUsesVariables)) {
          return true;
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
        for (const arg of node.args) {
          stack.push(arg);
        }
        break;
    }
  }
  return false;
}

export function handlePath({ state, action }: HandlePathProps): PieChartState {
  let newPath;
  let pathParseError: string | undefined;
  let error: Error | undefined;

  try {
    newPath = parseMessagePathExpression(action.path);
    if (newPath && expressionUsesVariables(newPath.ast)) {
      pathParseError = "Message paths using variables are not currently supported";
    }
  } catch (err: unknown) {
    error = err as Error;
    newPath = undefined;
  }

  let latestMatchingQueriedData: unknown;
  if (newPath && pathParseError == undefined) {
    const evalMessage =
      newPath.topicName == undefined ? CONSTANT_EVAL_MESSAGE : state.latestMessage;
    if (evalMessage) {
      try {
        const extracted = simpleGetMessagePathDataItems(evalMessage, newPath);
        latestMatchingQueriedData = normalizePieChartData(extracted);
      } catch (err: unknown) {
        error = err as Error;
      }
    }
  }

  return {
    ...state,
    path: action.path,
    parsedPath: newPath,
    latestMatchingQueriedData,
    error,
    pathParseError,
  };
}
