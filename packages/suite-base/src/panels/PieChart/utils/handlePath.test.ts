// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2025 Takayuki Honda <takayuki.honda@tier4.jp>
// SPDX-License-Identifier: MPL-2.0

import { parseMessagePathExpression } from "@lichtblick/message-path";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";
import PieChartBuilder from "@lichtblick/suite-base/testing/builders/PieChartBuilder";

import { handlePath } from "./handlePath";
import type { PieChartAction } from "../types";

jest.mock("@lichtblick/message-path", () => ({
  ...jest.requireActual("@lichtblick/message-path"),
  parseMessagePathExpression: jest.fn(),
}));

describe("handlePath", () => {
  it("parses the new path and updates the state", () => {
    const parsedPath = {
      topicName: "test-topic",
      raw: "/new/path",
      ast: {
        type: "path",
        path: { topicName: "test-topic", topicNameRepr: "test-topic", messagePath: [] },
      },
    };
    (parseMessagePathExpression as jest.Mock).mockReturnValue(parsedPath);

    const initialState = PieChartBuilder.pieChartState();
    const action: PieChartAction = { type: "path", path: "/new/path" };

    const newState = handlePath({ state: initialState, action });

    expect(newState.path).toBe("/new/path");
    expect(newState.parsedPath).toEqual(parsedPath);
    expect(newState.pathParseError).toBeUndefined();
  });
  it("sets pathParseError if the path contains variable filters or slices", () => {
    (parseMessagePathExpression as jest.Mock).mockReturnValue({
      topicName: "test",
      raw: "/test/filter",
      ast: {
        type: "path",
        path: {
          topicName: "test",
          topicNameRepr: "test",
          messagePath: [{ type: "filter", value: { var: "something" } }],
        },
      },
    });

    const initialState = PieChartBuilder.pieChartState();
    const action: PieChartAction = { type: "path", path: "/test/filter" };

    const newState = handlePath({ state: initialState, action });

    expect(newState.path).toBe("/test/filter");
    expect(newState.parsedPath).not.toBeNull();
    expect(newState.pathParseError).toBe(
      "Message paths using variables are not currently supported",
    );
  });

  it("handles errors during path parsing", () => {
    (parseMessagePathExpression as jest.Mock).mockImplementation(() => {
      throw new Error("Parsing error");
    });

    const initialState = PieChartBuilder.pieChartState();
    const action: PieChartAction = { type: "path", path: "/error/path" };

    const newState = handlePath({ state: initialState, action });

    expect(newState.path).toBe("/error/path");
    expect(newState.parsedPath).toBeUndefined();
    expect(newState.error).toBeInstanceOf(Error);
    expect(newState.error?.message).toBe("Parsing error");
  });

  it("does not modify unrelated state properties", () => {
    const [message] = MessageEventBuilder.messageEvents();
    if (!message) {
      throw new Error("No message returned from messageEvents()");
    }
    message.topic = "test-topic";
    const initialState = PieChartBuilder.pieChartState({
      latestMessage: message,
    });
    const action: PieChartAction = { type: "path", path: "/new/path" };

    const newState = handlePath({ state: initialState, action });

    expect(newState.latestMessage).toEqual(initialState.latestMessage);
  });

  it("should detect variable slices inside nested unary, binary, and call expressions", () => {
    // Given
    const astWithVar = {
      topicName: "/a",
      raw: "abs(-(/a.arr[$idx] + 1))",
      ast: {
        type: "call",
        functionName: "abs",
        syntax: "prefix",
        args: [
          {
            type: "unary",
            operator: "-",
            operand: {
              type: "binary",
              operator: "+",
              left: {
                type: "path",
                path: {
                  topicName: "/a",
                  topicNameRepr: "/a",
                  messagePath: [
                    { type: "name", name: "arr", repr: "arr" },
                    { type: "slice", start: { variableName: "idx", startLoc: 13 }, end: 5 },
                  ],
                },
              },
              right: { type: "literal", value: 1n, repr: "1" },
            },
          },
        ],
      },
    };
    const astWithoutVar = {
      ...astWithVar,
      raw: "abs(-(/a.arr[0] + 1))",
      ast: {
        ...astWithVar.ast,
        args: [
          {
            type: "unary",
            operator: "-",
            operand: {
              type: "binary",
              operator: "+",
              left: {
                type: "path",
                path: {
                  topicName: "/a",
                  topicNameRepr: "/a",
                  messagePath: [
                    { type: "name", name: "arr", repr: "arr" },
                    { type: "slice", start: 0, end: 0 },
                  ],
                },
              },
              right: { type: "literal", value: 1n, repr: "1" },
            },
          },
        ],
      },
    };
    const initialState = PieChartBuilder.pieChartState();

    // When
    (parseMessagePathExpression as jest.Mock).mockReturnValueOnce(astWithVar);
    const withVarState = handlePath({
      state: initialState,
      action: { type: "path", path: astWithVar.raw },
    });

    (parseMessagePathExpression as jest.Mock).mockReturnValueOnce(astWithoutVar);
    const withoutVarState = handlePath({
      state: initialState,
      action: { type: "path", path: astWithoutVar.raw },
    });

    // Then
    expect(withVarState.pathParseError).toBe(
      "Message paths using variables are not currently supported",
    );
    expect(withoutVarState.pathParseError).toBeUndefined();
  });

  it("should normalize paused topic expression results to Float32Array and skip topic-free constants", () => {
    // Given
    const constantExpr = {
      topicName: undefined,
      raw: "1 + 2",
      ast: {
        type: "binary",
        operator: "+",
        left: { type: "literal", value: 1n, repr: "1" },
        right: { type: "literal", value: 2n, repr: "2" },
      },
    };
    const topicExpr = {
      topicName: "/a",
      raw: "/a.value + 1",
      ast: {
        type: "binary",
        operator: "+",
        left: {
          type: "path",
          path: {
            topicName: "/a",
            topicNameRepr: "/a",
            messagePath: [{ type: "name", name: "value", repr: "value" }],
          },
        },
        right: { type: "literal", value: 1n, repr: "1" },
      },
    };

    // When: constant expression with no topic
    (parseMessagePathExpression as jest.Mock).mockReturnValueOnce(constantExpr);
    const constState = handlePath({
      state: PieChartBuilder.pieChartState({ latestMessage: undefined }),
      action: { type: "path", path: "1 + 2" },
    });

    // When: paused path edit with latestMessage
    (parseMessagePathExpression as jest.Mock).mockReturnValueOnce(topicExpr);
    const pausedState = handlePath({
      state: PieChartBuilder.pieChartState({
        latestMessage: MessageEventBuilder.messageEvent({
          topic: "/a",
          message: { value: 2 },
        }),
      }),
      action: { type: "path", path: "/a.value + 1" },
    });

    // Then
    expect(constState.latestMatchingQueriedData).toBeUndefined();
    expect(pausedState.latestMatchingQueriedData).toEqual(new Float32Array([3]));
  });
});
