// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
import * as _ from "lodash-es";

import { parseMessagePathExpression } from "@lichtblick/message-path";
import { MessageEvent } from "@lichtblick/suite";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { fillInGlobalVariablesInExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import {
  GaugeAndIndicatorState,
  GaugeAndIndicatorAction,
} from "@lichtblick/suite-base/panels/shared/types";

export function getSingleDataItem(results: unknown[]): unknown {
  if (results.length <= 1) {
    return results[0];
  }
  throw new Error("Message path produced multiple results");
}

function handleFrameActionState({
  messages,
  state,
}: {
  messages: readonly MessageEvent[];
  state: GaugeAndIndicatorState;
}): GaugeAndIndicatorState {
  if (state.pathParseError != undefined) {
    return { ...state, latestMessage: _.last(messages), error: undefined };
  }
  if (!state.parsedPath) {
    return { ...state, error: undefined };
  }
  const filledInPath = fillInGlobalVariablesInExpression(
    state.parsedPath,
    state.globalVariables ?? {},
  );
  let latestMatchingQueriedData = state.latestMatchingQueriedData;
  let latestMessage = state.latestMessage;
  for (const message of messages) {
    if (filledInPath.topicName != undefined && message.topic !== filledInPath.topicName) {
      continue;
    }

    const data = getSingleDataItem(simpleGetMessagePathDataItems(message, filledInPath));
    if (data != undefined) {
      latestMatchingQueriedData = data;
      latestMessage = message;
    }
  }

  return { ...state, latestMessage, latestMatchingQueriedData, error: undefined };
}

const CONSTANT_EVAL_MESSAGE: MessageEvent = {
  topic: "",
  receiveTime: { sec: 0, nsec: 0 },
  schemaName: "",
  sizeInBytes: 0,
  message: {},
};

function handlePathActionStateWithGlobalVars({
  path,
  state,
}: {
  path: string;
  state: GaugeAndIndicatorState;
}): GaugeAndIndicatorState {
  const newPath = parseMessagePathExpression(path);
  let latestMatchingQueriedData: unknown;
  let error: Error | undefined;
  const filledInPath = newPath
    ? fillInGlobalVariablesInExpression(newPath, state.globalVariables ?? {})
    : undefined;
  try {
    if (filledInPath) {
      const evalMessage =
        filledInPath.topicName == undefined ? CONSTANT_EVAL_MESSAGE : state.latestMessage;
      if (evalMessage) {
        latestMatchingQueriedData = getSingleDataItem(
          simpleGetMessagePathDataItems(evalMessage, filledInPath),
        );
      }
    }
  } catch (err: unknown) {
    error = err as Error;
  }
  return {
    ...state,
    error,
    latestMatchingQueriedData,
    parsedPath: newPath,
    path,
    pathParseError: undefined,
  };
}

export function stateReducer(
  state: GaugeAndIndicatorState,
  action: GaugeAndIndicatorAction,
): GaugeAndIndicatorState {
  try {
    switch (action.type) {
      case "frame": {
        return handleFrameActionState({ state, messages: action.messages });
      }
      case "path": {
        return handlePathActionStateWithGlobalVars({ state, path: action.path });
      }
      case "seek":
        return {
          ...state,
          latestMessage: undefined,
          latestMatchingQueriedData: undefined,
          error: undefined,
        };
      case "updateGlobalVariables": {
        return { ...state, globalVariables: action.globalVariables };
      }
    }
  } catch (error) {
    return {
      ...state,
      latestMatchingQueriedData: undefined,
      error,
    };
  }
}
