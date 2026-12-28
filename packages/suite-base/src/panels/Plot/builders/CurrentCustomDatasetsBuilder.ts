// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { filterMap } from "@lichtblick/den/collection";
import { MessagePathExpression } from "@lichtblick/message-path";
import { Immutable } from "@lichtblick/suite";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { stringifyMessagePathExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/stringifyRosPath";
import { PlayerState } from "@lichtblick/suite-base/players/types";

import {
  CsvDataset,
  GetViewportDatasetsResult,
  HandlePlayerStateResult,
  IDatasetsBuilder,
  SeriesConfigKey,
  SeriesItem,
} from "./IDatasetsBuilder";
import { CurrentFrameSeriesItem } from "./types";
import { buildViewportDatasets, lastMatchingTopic, setSeries } from "./utils";
import { extractLegacyModifierPath, resolveChartDatum } from "../utils/datum";

/**
 * CurrentCustomDatasetsBuilder builds datasets from a custom x-axis message path and
 * y-axis message path. It uses only the latest message for each path to build the datasets.
 */
export class CurrentCustomDatasetsBuilder implements IDatasetsBuilder {
  #xParsedPath?: Immutable<MessagePathExpression>;

  #xValues: number[] = [];

  #seriesByKey = new Map<SeriesConfigKey, CurrentFrameSeriesItem>();
  #pathsWithMismatchedDataLengths = new Set<string>();

  // Process the latest messages from the player state to extract any updated x or y values
  //
  // Datasets are built when y-values arrive though this could be expanded to also build
  // when x-values arrive.
  public handlePlayerState(state: Immutable<PlayerState>): HandlePlayerStateResult | undefined {
    const activeData = state.activeData;
    if (!activeData || !this.#xParsedPath || this.#xParsedPath.topicName == undefined) {
      return;
    }

    const msgEvents = activeData.messages;
    if (msgEvents.length === 0) {
      return;
    }

    let datasetsChanged = false;
    {
      const msgEvent = lastMatchingTopic(msgEvents, this.#xParsedPath.topicName);
      if (msgEvent) {
        const legacyX = extractLegacyModifierPath(this.#xParsedPath);
        const items = simpleGetMessagePathDataItems(msgEvent, legacyX?.path ?? this.#xParsedPath);

        datasetsChanged ||= items.length > 0;
        this.#xValues = [];
        for (const item of items) {
          const datum = resolveChartDatum(item, legacyX?.fn);
          if (datum) {
            this.#xValues.push(datum.y);
          }
        }
      }
    }

    for (const series of this.#seriesByKey.values()) {
      if (series.parsed.topicName == undefined) {
        continue;
      }

      const msgEvent = lastMatchingTopic(msgEvents, series.parsed.topicName);
      if (!msgEvent) {
        continue;
      }

      const legacySeries = extractLegacyModifierPath(series.parsed);
      const items = simpleGetMessagePathDataItems(msgEvent, legacySeries?.path ?? series.parsed);
      datasetsChanged ||= items.length > 0;

      const pathItems = filterMap(items, (item, idx) => {
        const datum = resolveChartDatum(item, legacySeries?.fn);
        if (!datum) {
          return;
        }

        return {
          x: this.#xValues[idx] ?? NaN,
          y: datum.y,
          receiveTime: msgEvent.receiveTime,
          value: datum.value,
        };
      });

      if (pathItems.length === this.#xValues.length) {
        this.#pathsWithMismatchedDataLengths.delete(series.messagePath);
      } else {
        this.#pathsWithMismatchedDataLengths.add(series.messagePath);
      }

      series.dataset.data = pathItems;
    }

    return {
      range: undefined,
      datasetsChanged,
    };
  }

  public setXPath(path: Immutable<MessagePathExpression> | undefined): void {
    const nextKey = path ? stringifyMessagePathExpression(path) : undefined;
    const prevKey = this.#xParsedPath
      ? stringifyMessagePathExpression(this.#xParsedPath)
      : undefined;
    if (nextKey === prevKey) {
      return;
    }

    // When the x-path changes we clear any existing data from the datasets
    this.#xParsedPath = path;
    for (const series of this.#seriesByKey.values()) {
      series.dataset.data = [];
    }
    this.#pathsWithMismatchedDataLengths.clear();
  }

  public setSeries(series: Immutable<SeriesItem[]>): void {
    this.#seriesByKey = setSeries(this.#seriesByKey, series);
  }

  // We don't use the viewport because we do not do any downsampling on the assumption that
  // one message won't produce so many points that we need to downsample.
  //
  // If that assumption changes then downsampling can be revisited.
  public async getViewportDatasets(): Promise<GetViewportDatasetsResult> {
    return buildViewportDatasets(this.#seriesByKey, this.#pathsWithMismatchedDataLengths);
  }

  public async getCsvData(): Promise<CsvDataset[]> {
    const datasets: CsvDataset[] = [];
    for (const series of this.#seriesByKey.values()) {
      if (!series.enabled) {
        continue;
      }

      datasets.push({
        label: series.messagePath,
        data: series.dataset.data,
      });
    }

    return datasets;
  }
}
