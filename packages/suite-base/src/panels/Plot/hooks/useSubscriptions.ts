// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useEffect } from "react";

import { filterMap } from "@lichtblick/den/collection";
import { parseMessagePathExpression } from "@lichtblick/message-path";
import { fillInGlobalVariablesInExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import { usePanelSubscriberTelemetry } from "@lichtblick/suite-base/components/MessagePipeline/pipelineTelemetry";
import useGlobalVariables from "@lichtblick/suite-base/hooks/useGlobalVariables";
import {
  PlotConfig,
  isReferenceLinePlotPathType,
} from "@lichtblick/suite-base/panels/Plot/utils/config";
import { SubscriptionPreloadType } from "@lichtblick/suite-base/players/types";

import { pathToSubscribePayload } from "../utils/subscription";

const useSubscriptions = (config: PlotConfig, subscriberId: string): void => {
  const { paths, xAxisVal } = config;
  const { globalVariables } = useGlobalVariables();

  // Attribute MessagePipeline deliveries for this subscriber to the panel (no-op unless benchmark
  // telemetry is enabled).
  usePanelSubscriberTelemetry(subscriberId);

  const setSubscriptions = useMessagePipeline(
    useCallback(
      ({ setSubscriptions: pipelineSetSubscriptions }: MessagePipelineContext) =>
        pipelineSetSubscriptions,
      [],
    ),
  );

  // We could subscribe in the chart renderer, but doing it with react effects is easier for
  // managing the lifecycle of the subscriptions. The renderer will correlate input message data to
  // the correct paths/series.
  useEffect(() => {
    // The index and currentCustom modes only need the latest message on each topic so we use
    // partial subscribe mode for those to avoid preloading data that we don't need
    const preloadType: SubscriptionPreloadType =
      xAxisVal === "index" || xAxisVal === "currentCustom" ? "partial" : "full";

    const subscriptions = filterMap(paths, (item) => {
      if (isReferenceLinePlotPathType(item)) {
        return;
      }

      const parsedPath = parseMessagePathExpression(item.value);
      if (!parsedPath) {
        return;
      }

      return pathToSubscribePayload(
        fillInGlobalVariablesInExpression(parsedPath, globalVariables),
        preloadType,
      );
    });

    if ((xAxisVal === "custom" || xAxisVal === "currentCustom") && config.xAxisPath?.value) {
      const parsedPath = parseMessagePathExpression(config.xAxisPath.value);
      if (parsedPath) {
        const xAxisSub = pathToSubscribePayload(
          fillInGlobalVariablesInExpression(parsedPath, globalVariables),
          preloadType,
        );
        if (xAxisSub) {
          subscriptions.push(xAxisSub);
        }
      }
    }

    setSubscriptions(subscriberId, subscriptions);
  }, [config, xAxisVal, paths, globalVariables, setSubscriptions, subscriberId]);

  // Only unsubscribe on unmount so that when the above subscriber effect dependencies change we
  // don't transition to unsubscribing all to then re-subscribe.
  useEffect(() => {
    return () => {
      setSubscriptions(subscriberId, []);
    };
  }, [subscriberId, setSubscriptions]);
};

export default useSubscriptions;
