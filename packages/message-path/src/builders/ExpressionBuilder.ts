// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ArithmeticOperator,
  ExpressionNode,
  MathFunctionName,
  MessagePath,
  MessagePathExpression,
  MessagePathPart,
  UnaryOperator,
} from "../types";

// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class ExpressionBuilder {
  public static pathLeaf(
    topicName = "/robot",
    messagePath: MessagePathPart[] = [{ type: "name", name: "value", repr: "value" }],
    overrides: Partial<MessagePath> = {},
  ): ExpressionNode {
    return {
      type: "path",
      path: {
        topicName,
        topicNameRepr: topicName,
        messagePath,
        modifier: null as unknown as undefined,
        ...overrides,
      },
    };
  }

  public static fieldLeaf(topicName: string, fieldName: string): ExpressionNode {
    return ExpressionBuilder.pathLeaf(topicName, [
      { type: "name", name: fieldName, repr: fieldName },
    ]);
  }

  public static literal(value: number | bigint, repr = String(value)): ExpressionNode {
    return { type: "literal", value, repr };
  }

  public static unary(operator: UnaryOperator, operand: ExpressionNode): ExpressionNode {
    return { type: "unary", operator, operand };
  }

  public static binary(
    operator: ArithmeticOperator,
    left: ExpressionNode,
    right: ExpressionNode,
  ): ExpressionNode {
    return { type: "binary", operator, left, right };
  }

  public static call(
    functionName: MathFunctionName,
    args: readonly ExpressionNode[],
    syntax: "suffix" | "prefix" | "legacyModifier" = "suffix",
  ): ExpressionNode {
    return { type: "call", functionName, args, syntax };
  }

  public static expression(
    ast: ExpressionNode,
    overrides: Partial<MessagePathExpression> = {},
  ): MessagePathExpression {
    return {
      topicName: "/robot",
      raw: "/robot.value",
      ast,
      ...overrides,
    };
  }
}
