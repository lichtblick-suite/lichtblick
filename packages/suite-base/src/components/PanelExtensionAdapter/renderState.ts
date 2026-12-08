// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";
import { Writable } from "ts-essentials";

import { filterMap } from "@lichtblick/den/collection";
import { compare, toSec } from "@lichtblick/rostime";
import {
  AppSettingValue,
  Immutable,
  MessageEvent,
  ParameterValue,
  RenderState,
  Subscription,
  Topic,
} from "@lichtblick/suite";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import {
  MessageBlock,
  PlayerState,
  Topic as PlayerTopic,
} from "@lichtblick/suite-base/players/types";
import { HoverValue } from "@lichtblick/suite-base/types/hoverValue";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { getConverterId } from "@lichtblick/suite-base/util/channelSettings";
import { channelCatalog } from "@lichtblick/suite-base/util/channels";

import { forEachSortedArrays } from "./messageProcessing";
import {
  matchesResolvedSubscription,
  resolveSubscriptions,
  ResolvedSubscription,
} from "./subscriptionResolution";

const EmptyParameters = new Map<string, ParameterValue>();

export type RenderStateConfig = {
  topics: Record<string, unknown>;
  channelSettings?: Record<string, Record<string, unknown>>;
};

export type BuilderRenderStateInput = Immutable<{
  appSettings: Map<string, AppSettingValue> | undefined;
  colorScheme: RenderState["colorScheme"] | undefined;
  currentFrame: MessageEvent[] | undefined;
  globalVariables: GlobalVariables;
  hoverValue: HoverValue | undefined;
  messageConverters?: readonly InstalledMessageConverter[];
  playerState: PlayerState | undefined;
  sharedPanelState: Record<string, unknown> | undefined;
  sortedTopics: readonly PlayerTopic[];
  sortedServices?: readonly string[];
  subscriptions: Subscription[];
  watchedFields: Set<string>;
  panelType?: string;
}>;

type BuildRenderStateFn = (input: BuilderRenderStateInput) => Immutable<RenderState> | undefined;

/**
 * initRenderStateBuilder creates a function that transforms render state input into a new
 * RenderState
 *
 * This function tracks previous input to determine what parts of the existing render state to
 * update or whether there are any updates
 *
 * @returns a function that accepts render state input and returns a new RenderState to render or
 * undefined if there's no update for rendering
 */
function initRenderStateBuilder(): BuildRenderStateFn {
  let prevVariables: Immutable<GlobalVariables> | undefined;
  let prevBlocks: undefined | Immutable<(undefined | MessageBlock)[]>;
  let prevSeekTime: number | undefined;
  let prevSortedTopics: BuilderRenderStateInput["sortedTopics"] | undefined;
  let prevMessageConverters: BuilderRenderStateInput["messageConverters"] | undefined;
  // eslint-disable-next-line no-unassigned-vars
  let prevSharedPanelState: BuilderRenderStateInput["sharedPanelState"];
  let prevCurrentFrame: Immutable<RenderState["currentFrame"]>;
  let prevSelections: readonly ResolvedSubscription[] | undefined;
  let prevChannelTopics: BuilderRenderStateInput["sortedTopics"] | undefined;
  let prevChannelConverters: BuilderRenderStateInput["messageConverters"];
  const prevRenderState: Writable<Immutable<RenderState>> = {};

  function updateRenderStateField<T>(
    field: keyof RenderState,
    newValue: T,
    prevValue: T,
    shouldRender: { value: boolean },
  ): void {
    if (newValue !== prevValue) {
      (prevRenderState[field] as T) = newValue;
      shouldRender.value = true;
    }
  }

  return function buildRenderState(input: BuilderRenderStateInput) {
    const {
      appSettings,
      colorScheme,
      currentFrame,
      globalVariables,
      hoverValue,
      messageConverters,
      playerState,
      sharedPanelState,
      sortedTopics,
      sortedServices,
      subscriptions,
      watchedFields,
    } = input;

    // Should render indicates whether any fields of render state are updated
    const shouldRender = { value: false };

    // Hoisted active data to shorten some of the code below that repeatedly uses active data
    const activeData = playerState?.activeData;

    // The render state starts with the previous render state and changes are applied as detected
    const renderState = prevRenderState;

    const selections = resolveSubscriptions(subscriptions, sortedTopics, messageConverters);
    const selectionsChanged = selections !== prevSelections;
    const variablesChanged = globalVariables !== prevVariables;

    if (watchedFields.has("didSeek")) {
      updateRenderStateField(
        "didSeek",
        prevSeekTime !== activeData?.lastSeekTime,
        renderState.didSeek,
        shouldRender,
      );
      prevSeekTime = activeData?.lastSeekTime;
    }

    if (watchedFields.has("parameters")) {
      updateRenderStateField(
        "parameters",
        activeData?.parameters ?? EmptyParameters,
        renderState.parameters,
        shouldRender,
      );
    }

    if (watchedFields.has("sharedPanelState")) {
      updateRenderStateField(
        "sharedPanelState",
        sharedPanelState,
        prevSharedPanelState,
        shouldRender,
      );
    }

    if (watchedFields.has("variables")) {
      if (variablesChanged) {
        shouldRender.value = true;
        renderState.variables = new Map(Object.entries(globalVariables));
      }
    }

    if (watchedFields.has("channels")) {
      if (
        sortedTopics !== prevChannelTopics ||
        prevChannelConverters !== messageConverters ||
        renderState.channels == undefined
      ) {
        renderState.channels = channelCatalog(sortedTopics, messageConverters);
        prevChannelTopics = sortedTopics;
        prevChannelConverters = messageConverters;
        shouldRender.value = true;
      }
    }

    if (watchedFields.has("topics")) {
      if (sortedTopics !== prevSortedTopics || prevMessageConverters !== messageConverters) {
        shouldRender.value = true;

        const topics = sortedTopics.map((topic): Topic => {
          const newTopic: Topic = {
            name: topic.name,
            channelId: topic.channelId,
            schemaName: topic.schemaName ?? "",
          };

          if (messageConverters) {
            const convertibleTo: string[] = [];
            const conversionOutputs: {
              converterId: string;
              schemaName: string;
              displayName?: string;
              defaultConfig?: unknown;
            }[] = [];

            // find any converters that can convert _from_ the schema name of the topic
            // the _to_ names of the converter become additional schema names for the topic entry
            for (const converter of _.sortBy(
              messageConverters,
              (entry) => entry.extensionNamespace ?? "unknown",
            )) {
              if (converter.fromSchemaName === topic.schemaName) {
                conversionOutputs.push({
                  converterId: getConverterId(converter),
                  schemaName: converter.toSchemaName,
                  displayName:
                    converter.displayName ??
                    [converter.extensionName, converter.id ?? converter.toSchemaName]
                      .filter(Boolean)
                      .join(" / "),
                  defaultConfig:
                    input.panelType == undefined
                      ? undefined
                      : converter.panelSettings?.[input.panelType]?.defaultConfig,
                });
                if (!convertibleTo.includes(converter.toSchemaName)) {
                  convertibleTo.push(converter.toSchemaName);
                }
              }
            }

            if (conversionOutputs.length > 0) {
              newTopic.conversionOutputs = conversionOutputs;
            }
            if (convertibleTo.length > 0) {
              newTopic.convertibleTo = convertibleTo;
            }
          }

          return newTopic;
        });

        renderState.topics = topics;
        prevSortedTopics = sortedTopics;
      }
    }

    if (watchedFields.has("services")) {
      updateRenderStateField("services", sortedServices ?? [], renderState.services, shouldRender);
    }

    if (watchedFields.has("currentFrame")) {
      if (currentFrame !== prevCurrentFrame || selectionsChanged) {
        renderState.currentFrame = currentFrame == undefined
          ? selectionsChanged ? [] : undefined
          : currentFrame.filter((event) =>
              selections.some((selection) => matchesResolvedSubscription(event, selection)),
            );
        shouldRender.value = true;
      }
      prevCurrentFrame = currentFrame;
    }

    if (watchedFields.has("allFrames")) {
      // Rebuild allFrames if we have new blocks or if our conversions have changed.
      const newBlocks = playerState?.progress.messageCache?.blocks;
      if ((newBlocks != undefined && prevBlocks !== newBlocks) || selectionsChanged) {
        shouldRender.value = true;
        const blocksToProcess = newBlocks ?? prevBlocks ?? [];
        const frames: MessageEvent[] = (renderState.allFrames = []);
        const preloadSelections = selections.filter(
          ({ subscription }) => subscription.preload === true,
        );
        // only populate allFrames with topics that the panel wants to preload
        const topicsToPreloadForPanel = Array.from(
          new Set<string>(
            filterMap(subscriptions, (sub) => (sub.preload === true ? sub.topic : undefined)),
          ),
        );

        for (const block of blocksToProcess) {
          if (!block) {
            continue;
          }

          // Given that messagesByTopic should be in order by receiveTime, we need to
          // combine all of the messages into a single array and sorted by receive time.
          forEachSortedArrays(
            topicsToPreloadForPanel.map((topic) => block.messagesByTopic[topic] ?? []),
            (a, b) => compare(a.receiveTime, b.receiveTime),
            (messageEvent) => {
              if (
                preloadSelections.some((selection) =>
                  matchesResolvedSubscription(messageEvent, selection),
                )
              ) {
                frames.push(messageEvent);
              }
            },
          );
        }
      }
      prevBlocks = newBlocks;
    }

    if (watchedFields.has("currentTime")) {
      updateRenderStateField(
        "currentTime",
        activeData?.currentTime,
        renderState.currentTime,
        shouldRender,
      );
    }

    if (watchedFields.has("startTime")) {
      updateRenderStateField(
        "startTime",
        activeData?.startTime,
        renderState.startTime,
        shouldRender,
      );
    }

    if (watchedFields.has("endTime")) {
      updateRenderStateField("endTime", activeData?.endTime, renderState.endTime, shouldRender);
    }

    if (watchedFields.has("previewTime")) {
      const startTime = activeData?.startTime;
      const newPreviewTime =
        startTime != undefined && hoverValue != undefined
          ? toSec(startTime) + hoverValue.value
          : undefined;
      updateRenderStateField("previewTime", newPreviewTime, renderState.previewTime, shouldRender);
    }

    if (watchedFields.has("colorScheme")) {
      updateRenderStateField("colorScheme", colorScheme, renderState.colorScheme, shouldRender);
    }

    if (watchedFields.has("appSettings")) {
      updateRenderStateField("appSettings", appSettings, renderState.appSettings, shouldRender);
    }

    // Update the prev fields with the latest values at the end of all the watch steps
    // Several of the watch steps depend on the comparison against prev and new values
    prevMessageConverters = messageConverters;
    prevSelections = selections;
    prevVariables = globalVariables;

    if (!shouldRender.value) {
      return undefined;
    }

    return renderState;
  };
}

export { initRenderStateBuilder };
