// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";
import { useCallback, useMemo } from "react";

import { filterMap } from "@lichtblick/den/collection";
import { useDeepMemo, useShallowMemo } from "@lichtblick/hooks";
import { parseMessagePath } from "@lichtblick/message-path";
import { Time, isLessThan } from "@lichtblick/rostime";
import * as PanelAPI from "@lichtblick/suite-base/PanelAPI";
import {
  MessageDataItemsByPath,
  useDecodeMessagePathsForMessagesByTopic,
} from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import { MAX_LIVE_MESSAGES_PER_TOPIC } from "@lichtblick/suite-base/panels/StateTransitions/constants";
import { trimLiveMessages } from "@lichtblick/suite-base/panels/StateTransitions/trimLiveMessages";
import { StateTransitionPath } from "@lichtblick/suite-base/panels/StateTransitions/types";
import { subscribePayloadFromMessagePath } from "@lichtblick/suite-base/players/subscribePayloadFromMessagePath";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import concatAndTruncate from "@lichtblick/suite-base/util/concatAndTruncate";
import { TimestampMethod, getTimestampForMessageEvent } from "@lichtblick/suite-base/util/time";

type MessagesByTopic = Record<string, readonly MessageEvent[]>;

/**
 * Like `useMessagesByPath`, but keeps only the messages the panel can show: the last `xAxisRange`
 * seconds (plus the message before them) and at most `MAX_LIVE_MESSAGES_PER_TOPIC` per topic.
 */
export default function useLiveMessagesByPath(
  paths: readonly StateTransitionPath[],
  xAxisRange: number | undefined,
): MessageDataItemsByPath {
  const pathStrings = useShallowMemo(paths.map(({ value }) => value));
  const subscribeTopics = useMemo(
    () => filterMap(pathStrings, (path) => subscribePayloadFromMessagePath(path)),
    [pathStrings],
  );
  const requestedTopics = useDeepMemo(subscribeTopics);

  // Paths of one topic may use different timestamp methods; the earliest timestamp keeps the most.
  const timestampMethodsByTopic = useDeepMemo(
    useMemo(() => {
      const byTopic = new Map<string, TimestampMethod[]>();
      for (const { value, timestampMethod } of paths) {
        const topicName = parseMessagePath(value)?.topicName;
        if (topicName != undefined) {
          byTopic.set(topicName, [...(byTopic.get(topicName) ?? []), timestampMethod]);
        }
      }
      return byTopic;
    }, [paths]),
  );

  const trim = useCallback(
    (topic: string, messages: readonly MessageEvent[]) =>
      trimLiveMessages(messages, {
        xAxisRange,
        maxCount: MAX_LIVE_MESSAGES_PER_TOPIC,
        getTimestamp: (messageEvent) => {
          let earliest: Time | undefined;
          for (const method of timestampMethodsByTopic.get(topic) ?? ["receiveTime"]) {
            const time =
              getTimestampForMessageEvent(messageEvent, method) ?? messageEvent.receiveTime;
            earliest = earliest == undefined || isLessThan(time, earliest) ? time : earliest;
          }
          return earliest ?? messageEvent.receiveTime;
        },
      }),
    [timestampMethodsByTopic, xAxisRange],
  );

  const addMessages = useCallback(
    (prevMessagesByTopic: MessagesByTopic, messages: readonly MessageEvent[]) => {
      const ret: MessagesByTopic = { ...prevMessagesByTopic };
      for (const [topic, newMessages] of Object.entries(_.groupBy(messages, "topic"))) {
        const prevMessages = ret[topic];
        if (prevMessages) {
          ret[topic] = trim(
            topic,
            concatAndTruncate(prevMessages, newMessages, MAX_LIVE_MESSAGES_PER_TOPIC),
          );
        }
      }
      return ret;
    },
    [trim],
  );

  const restore = useCallback(
    (prevMessagesByTopic?: MessagesByTopic) => {
      const ret: MessagesByTopic = {};
      for (const { topic } of requestedTopics) {
        ret[topic] = trim(topic, prevMessagesByTopic?.[topic] ?? []);
      }
      return ret;
    },
    [requestedTopics, trim],
  );

  const messagesByTopic = PanelAPI.useMessageReducer({
    topics: requestedTopics,
    restore,
    addMessages,
  });

  const decodeMessagePathsForMessagesByTopic = useDecodeMessagePathsForMessagesByTopic(pathStrings);
  return useMemo(
    () => decodeMessagePathsForMessagesByTopic(messagesByTopic),
    [decodeMessagePathsForMessagesByTopic, messagesByTopic],
  );
}
