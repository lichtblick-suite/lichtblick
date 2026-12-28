// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { MessagePathExpression } from "@lichtblick/message-path";
import type { Immutable } from "@lichtblick/suite";
import { collectExpressionFields } from "@lichtblick/suite-base/players/subscribePayloadFromMessagePath";
import type {
  SubscribePayload,
  SubscriptionPreloadType,
} from "@lichtblick/suite-base/players/types";

export function pathToSubscribePayload(
  expression: Immutable<MessagePathExpression>,
  preloadType: SubscriptionPreloadType,
): SubscribePayload | undefined {
  if (expression.topicName == undefined) {
    return undefined;
  }

  // Always subscribe to the header so it is available for header stamp mode
  const fields = collectExpressionFields(expression.ast, ["header"]);
  if (!fields) {
    return undefined;
  }

  return {
    topic: expression.topicName,
    preloadType,
    fields,
  };
}
