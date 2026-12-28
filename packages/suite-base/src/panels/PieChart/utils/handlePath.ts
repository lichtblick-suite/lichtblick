// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2025 Takayuki Honda <takayuki.honda@tier4.jp>
// SPDX-License-Identifier: MPL-2.0

import { parseMessagePathExpression } from "@lichtblick/message-path";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { expressionHasVariables } from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";

import { normalizePieChartData } from "./handleFrame";
import type { PieChartState, PieChartAction } from "../types";

export type HandlePathProps = {
  state: PieChartState;
  action: Extract<PieChartAction, { type: "path" }>;
};

export function handlePath({ state, action }: HandlePathProps): PieChartState {
  let newPath;
  let pathParseError: string | undefined;
  let error: Error | undefined;

  try {
    newPath = parseMessagePathExpression(action.path);
    if (newPath && expressionHasVariables(newPath.ast)) {
      pathParseError = "Message paths using variables are not currently supported";
    }
  } catch (err: unknown) {
    error = err as Error;
    newPath = undefined;
  }

  let latestMatchingQueriedData: unknown;
  if (newPath?.topicName != undefined && pathParseError == undefined && state.latestMessage) {
    try {
      const extracted = simpleGetMessagePathDataItems(state.latestMessage, newPath);
      latestMatchingQueriedData = normalizePieChartData(extracted);
    } catch (err: unknown) {
      error = err as Error;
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
