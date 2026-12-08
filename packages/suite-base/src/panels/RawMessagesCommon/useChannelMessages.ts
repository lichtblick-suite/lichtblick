// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useMemo } from "react";

import { parseMessagePath } from "@lichtblick/message-path";
import { MessageEvent } from "@lichtblick/suite";
import { useDataSourceInfo, useMessageReducer } from "@lichtblick/suite-base/PanelAPI";
import {
  MessageAndData,
  useCachedGetMessagePathDataItems,
} from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import {
  matchesResolvedSubscription,
  resolveSubscriptions,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter/subscriptionResolution";
import {
  selectInstalledMessageConverters,
  useExtensionCatalog,
} from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import { useChannels } from "@lichtblick/suite-base/hooks/useChannels";
import { subscribePayloadFromMessagePath } from "@lichtblick/suite-base/players/subscribePayloadFromMessagePath";
import { SubscribePayload } from "@lichtblick/suite-base/players/types";

type History = {
  selection: string;
  matches: MessageAndData[];
  events: readonly MessageEvent[];
};

const LATEST_PER_RENDER_TICK_SAMPLING = Object.freeze({
  mode: "latest-per-render-tick" as const,
});

/** Read the selected producer, including converter outputs, without merging same-topic streams. */
export function useChannelMessages(
  path: string,
  channelId: string | undefined,
  historySize = 1,
): MessageAndData[] {
  const { topics } = useDataSourceInfo();
  const channels = useChannels();
  const converters = useExtensionCatalog(selectInstalledMessageConverters);
  const topicName = useMemo(() => parseMessagePath(path)?.topicName, [path]);
  const channel = channels.find((entry) => entry.topic === topicName && entry.id === channelId);
  const conversions = useMemo(
    () =>
      resolveSubscriptions(
        topicName == undefined ? [] : [{ topic: topicName, channelId }],
        topics,
        converters,
      ),
    [topicName, channelId, topics, converters],
  );
  const resolved =
    topicName == undefined ||
    (channelId == undefined && channels.filter((entry) => entry.topic === topicName).length > 1)
      ? undefined
      : conversions[0];
  const subscriptions = useMemo<SubscribePayload[]>(() => {
    if (resolved == undefined) {
      return [];
    }
    const needsConversion = resolved.converters.length > 0;
    const allowsSampling =
      !needsConversion ||
      resolved.converters.every(({ converter }) => converter.supportsLatestPerRenderTick === true);
    // Native inspection consents to sampling, as before channel selection was introduced.
    // Authorization still comes from a capable visualization converter at pipeline merge time.
    const payload = subscribePayloadFromMessagePath(
      path,
      "partial",
      allowsSampling ? LATEST_PER_RENDER_TICK_SAMPLING : undefined,
    );
    if (payload == undefined) {
      return [];
    }
    return [
      {
        ...payload,
        topic: resolved.subscription.topic,
        // Output fields cannot be used to project a converter's native input.
        fields: needsConversion ? undefined : payload.fields,
        channelIds: resolved.outputChannelIds,
      },
    ];
  }, [resolved, path]);
  const schemaOverride = useMemo(
    () =>
      channel == undefined
        ? undefined
        : { topicName: channel.topic, schemaName: channel.schemaName },
    [channel],
  );
  const getData = useCachedGetMessagePathDataItems([path], schemaOverride);
  const selection = JSON.stringify([path, channelId])!;
  const queryEvents = useCallback(
    (events: readonly MessageEvent[]): MessageAndData[] => {
      if (resolved == undefined) {
        return [];
      }
      const matches: MessageAndData[] = [];
      // Query only enough matching messages to fill the inspector's retained history.
      for (let i = events.length - 1; i >= 0 && matches.length < historySize; --i) {
        const messageEvent = events[i]!;
        if (!matchesResolvedSubscription(messageEvent, resolved)) {
          continue;
        }
        const queriedData = getData(path, messageEvent);
        if (queriedData != undefined && queriedData.length > 0) {
          matches.push({ messageEvent, queriedData });
        }
      }
      return matches.reverse();
    },
    [getData, path, historySize, resolved],
  );
  const restore = useCallback(
    (previous?: History): History => {
      const events = previous?.events ?? [];
      return {
        selection,
        events,
        matches: queryEvents(events).slice(-historySize),
      };
    },
    [selection, queryEvents, historySize],
  );
  const addMessages = useCallback(
    (previous: History, events: readonly MessageEvent[]): History => {
      const matches = queryEvents(events);
      return {
        selection,
        events: [...previous.events, ...events].slice(-historySize),
        matches:
          matches.length === 0
            ? previous.matches
            : [...previous.matches, ...matches].slice(-historySize),
      };
    },
    [queryEvents, historySize, selection],
  );
  return useMessageReducer({ topics: subscriptions, restore, addMessages }).matches;
}
