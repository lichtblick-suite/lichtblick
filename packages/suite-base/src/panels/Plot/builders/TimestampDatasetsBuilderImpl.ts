// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Immutable, Time } from "@lichtblick/suite";
import {
  MAX_POINTS,
  downsampleScatter,
  downsampleTimeseries,
} from "@lichtblick/suite-base/components/TimeBasedChart/downsample";
import { Bounds1D } from "@lichtblick/suite-base/components/TimeBasedChart/types";
import { extendBounds1D } from "@lichtblick/suite-base/types/Bounds";

import { CsvDataset, SeriesConfigKey, SeriesItem, Viewport } from "./IDatasetsBuilder";
import { MAX_CURRENT_DATUMS_PER_SERIES, buildDatasetStyle, updateSeriesConfig } from "./utils";
import { Dataset } from "../types";
import { Datum } from "../utils/datum";

export type DataItem = Datum & {
  receiveTime: Time;
  headerStamp?: Time;
};

type FullDatum = Datum & {
  receiveTime: Time;
  headerStamp?: Time;
  index: number;
};

type Series = {
  config: Immutable<SeriesItem>;
  current: FullDatum[];
  full: FullDatum[];
};

type ResetSeriesFullAction = {
  type: "reset-full";
  series: SeriesConfigKey;
};

type ResetSeriesCurrentAction = {
  type: "reset-current";
  series: SeriesConfigKey;
};

type UpdateSeriesCurrentAction = {
  type: "append-current";
  series: SeriesConfigKey;
  items: DataItem[];
};

type UpdateSeriesFullAction = {
  type: "append-full";
  series: SeriesConfigKey;
  items: DataItem[];
};

type UpdateSeriesConfigAction = {
  type: "update-series-config";
  seriesItems: SeriesItem[];
};

export type UpdateDataAction =
  | UpdateSeriesConfigAction
  | ResetSeriesFullAction
  | ResetSeriesCurrentAction
  | UpdateSeriesCurrentAction
  | UpdateSeriesFullAction;

const compareDatum = (a: Datum, b: Datum) => a.x - b.x;
type IndexedDatum = Datum & { index: number };

function getDerivativeY(
  item: IndexedDatum,
  prevX: number | undefined,
  prevY: number | undefined,
): number {
  if (
    prevX == undefined ||
    prevY == undefined ||
    Number.isNaN(item.x) ||
    Number.isNaN(item.y) ||
    item.x === prevX
  ) {
    return Number.NaN;
  }
  return (item.y - prevY) / (item.x - prevX);
}

function findFirstGapBetween(
  items: readonly IndexedDatum[],
  fromPos: number,
  toPos: number,
): number | undefined {
  for (let pos = fromPos; pos < toPos; pos += 1) {
    const item = items[pos];
    if (item != undefined && Number.isNaN(item.y)) {
      return item.index;
    }
  }
  return undefined;
}

function extractFiniteIndices(
  items: readonly IndexedDatum[],
  firstIndex: number,
  downsampledIndices: readonly number[],
): number[] {
  const finite: number[] = [];
  for (const idx of downsampledIndices) {
    const item = items[idx - firstIndex];
    if (item != undefined && !Number.isNaN(item.y)) {
      finite.push(idx);
    }
  }
  return finite;
}

function countGapsBetween(
  items: readonly IndexedDatum[],
  firstIndex: number,
  finiteIndices: readonly number[],
): number {
  let gapCount = 0;
  for (let i = 0; i + 1 < finiteIndices.length; i += 1) {
    const fromPos = finiteIndices[i]! - firstIndex + 1;
    const toPos = finiteIndices[i + 1]! - firstIndex;
    if (findFirstGapBetween(items, fromPos, toPos) != undefined) {
      gapCount += 1;
    }
  }
  return gapCount;
}

function pushBucketExtrema(
  items: readonly IndexedDatum[],
  firstIndex: number,
  indices: readonly number[],
  bucketStart: number,
  bucketEnd: number,
  out: number[],
): void {
  let minIdx = indices[bucketStart]!;
  let maxIdx = minIdx;
  let minY = items[minIdx - firstIndex]!.y;
  let maxY = minY;
  for (let pos = bucketStart + 1; pos < bucketEnd; pos += 1) {
    const idx = indices[pos]!;
    const y = items[idx - firstIndex]!.y;
    if (y < minY) {
      minY = y;
      minIdx = idx;
    }
    if (y > maxY) {
      maxY = y;
      maxIdx = idx;
    }
  }
  if (minIdx === maxIdx) {
    out.push(minIdx);
  } else if (minIdx < maxIdx) {
    out.push(minIdx, maxIdx);
  } else {
    out.push(maxIdx, minIdx);
  }
}

/**
 * Value-aware reduction that preserves local min/max extrema per bucket when reserving capacity
 * for gap markers within `maxPoints`.
 */
function reducePreservingExtrema(
  items: readonly IndexedDatum[],
  firstIndex: number,
  indices: readonly number[],
  maxCount: number,
): number[] {
  if (indices.length <= maxCount) {
    return indices.slice();
  }
  if (maxCount <= 1) {
    return indices.length > 0 ? [indices[0]!] : [];
  }
  const firstEndpoint = indices[0]!;
  const lastEndpoint = indices.at(-1)!;
  if (maxCount === 2) {
    return [firstEndpoint, lastEndpoint];
  }
  const interior = indices.slice(1, -1);
  const bucketCount = Math.max(1, Math.floor((maxCount - 2) / 2));
  const reduced: number[] = [firstEndpoint];
  for (let b = 0; b < bucketCount; b += 1) {
    const start = Math.floor((b * interior.length) / bucketCount);
    const end = Math.floor(((b + 1) * interior.length) / bucketCount);
    if (start < end) {
      pushBucketExtrema(items, firstIndex, interior, start, end, reduced);
    }
  }
  reduced.push(lastEndpoint);
  return reduced;
}

function interleaveGaps(
  items: readonly IndexedDatum[],
  firstIndex: number,
  finiteIndices: readonly number[],
): number[] {
  const result: number[] = [];
  for (let i = 0; i < finiteIndices.length; i += 1) {
    const currentIdx = finiteIndices[i]!;
    result.push(currentIdx);
    if (i + 1 < finiteIndices.length) {
      const gapIdx = findFirstGapBetween(
        items,
        currentIdx - firstIndex + 1,
        finiteIndices[i + 1]! - firstIndex,
      );
      if (gapIdx != undefined) {
        result.push(gapIdx);
      }
    }
  }
  return result;
}

/**
 * Coalesces NaN gap markers against the downsampled finite points while keeping the combined
 * finite + gap point count within `maxPoints`. Emits at most one gap marker between consecutive
 * retained finite points when one or more NaN items appear between them.
 */
function coalesceGapIndices(
  items: readonly IndexedDatum[],
  downsampledIndices: readonly number[],
  maxPoints: number,
): number[] {
  const firstIndex = items[0]?.index;
  if (firstIndex == undefined) {
    return [];
  }

  let finiteIndices = extractFiniteIndices(items, firstIndex, downsampledIndices);
  if (finiteIndices.length === 0) {
    const firstGap = findFirstGapBetween(items, 0, items.length);
    return firstGap == undefined ? [] : [firstGap];
  }

  const budget = Math.max(1, Math.floor(maxPoints));
  const gapCount = countGapsBetween(items, firstIndex, finiteIndices);
  if (finiteIndices.length + gapCount > budget) {
    const reservedGaps = Math.min(gapCount, Math.floor(budget / 2));
    const targetFinite = Math.max(1, budget - reservedGaps);
    finiteIndices = reducePreservingExtrema(items, firstIndex, finiteIndices, targetFinite);
  }

  return interleaveGaps(items, firstIndex, finiteIndices);
}

function countFiniteItems(items: readonly IndexedDatum[]): number {
  let count = 0;
  for (const item of items) {
    if (!Number.isNaN(item.y)) {
      count += 1;
    }
  }
  return count;
}

function countRetainedFinite(allData: readonly IndexedDatum[], indices: readonly number[]): number {
  let count = 0;
  for (const index of indices) {
    const item = allData[index];
    if (item != undefined && !Number.isNaN(item.y)) {
      count += 1;
    }
  }
  return count;
}

export class TimestampDatasetsBuilderImpl {
  #seriesByKey = new Map<SeriesConfigKey, Series>();

  public getViewportDatasets(viewport: Immutable<Viewport>): Dataset[] {
    const datasets: Dataset[] = [];
    const numSeries = this.#seriesByKey.size;
    for (const series of this.#seriesByKey.values()) {
      if (!series.config.enabled) {
        continue;
      }
      const dataset: Dataset = {
        ...buildDatasetStyle(series.config),
        data: [],
      };

      datasets[series.config.configIndex] = dataset;

      // Copy so we can set the .index property for downsampling
      // If downsampling algos change to not need the .index then we can get rid of some copies
      const allData = this.#getData(series);

      let startIdx = 0;
      let endIdx = allData.length;

      const xBounds: Bounds1D = { min: Number.MAX_VALUE, max: Number.MIN_VALUE };
      const yBounds: Bounds1D = { min: Number.MAX_VALUE, max: Number.MIN_VALUE };

      const derivative = series.config.parsed.timeSeriesModifier === "derivative";

      // Trim the dataset down to the view area. include one point on either side so it appears
      // to extend out of the view area.
      for (let i = 0; i < allData.length; ++i) {
        const item = allData[i]!;
        item.index = i;

        if (derivative && i === 0) {
          // When we compute the derivative we will remove the first datum since we cannot compute its derivative
          startIdx = 1;
          continue;
        }

        if (viewport.bounds.x?.min != undefined && item.x < viewport.bounds.x.min) {
          startIdx = i;
          continue;
        }

        if (!Number.isNaN(item.x)) {
          extendBounds1D(xBounds, item.x);
        }

        if (!Number.isNaN(item.y)) {
          extendBounds1D(yBounds, item.y);
        }

        if (viewport.bounds.x?.max != undefined && item.x > viewport.bounds.x.max) {
          endIdx = i;
          break;
        }
      }

      const items = allData.slice(startIdx, endIdx + 1);

      const downsampleViewport = {
        width: viewport.size.width,
        height: viewport.size.height,
        bounds: {
          x: {
            min: viewport.bounds.x?.min ?? xBounds.min,
            max: viewport.bounds.x?.max ?? xBounds.max,
          },
          y: {
            min: viewport.bounds.y?.min ?? yBounds.min,
            max: viewport.bounds.y?.max ?? yBounds.max,
          },
        },
      };

      const maxPoints = MAX_POINTS / numSeries;

      // We already have fewer items than the viewport width so there's no need to downsample
      //
      // Points could still "overlap" but we don't care because we are under our threshold for
      // the number of points we want to return for a dataset.
      //
      // This avoids situations where downsampling might resolve datums to the same pixel at
      // different zoom levels (due to pixel rounding for datums) as we zoom in and cause us to
      // remove data points and hide dots. This creates a counter-intuitive UX where dots can
      // dissapear when zooming in.
      const min = Math.min(downsampleViewport.width, maxPoints);

      // We only need to add the NaN entry if using lines and there is both full and current data
      // to create a discontinuity after the full data.
      let shouldAddNan =
        dataset.showLine === true && series.full.length > 0 && series.current.length > 0;
      const coalesceBudget = shouldAddNan ? Math.max(1, maxPoints - 1) : maxPoints;

      let downsampledIndices =
        items.length < min
          ? items.map((item) => item.index)
          : dataset.showLine === true
            ? downsampleTimeseries(items, downsampleViewport, maxPoints)
            : downsampleScatter(items, downsampleViewport);

      if (items.length >= min && dataset.showLine === true) {
        downsampledIndices = coalesceGapIndices(items, downsampledIndices, coalesceBudget);
      }

      // When a series is downsampled the points are disabled as a visual indicator that
      // data is downsampled. Only disable markers when finite samples were actually dropped,
      // so isolated finite points between coalesced gaps stay visible.
      //
      // If show line is false then we must show points otherwise nothing will be displayed
      if (
        dataset.showLine === true &&
        downsampledIndices.length < items.length &&
        countRetainedFinite(allData, downsampledIndices) < countFiniteItems(items)
      ) {
        dataset.pointRadius = 0;
      }

      for (const index of downsampledIndices) {
        const item = allData[index];
        if (!item) {
          continue;
        }

        // Add a NaN entry to create a discontinuity between the full data and the current data and
        // avoid the "long interpolated line" during preloading if the current playback head is
        // later in the data
        if (shouldAddNan && index >= series.full.length) {
          shouldAddNan = false;
          const prevY = dataset.data.at(-1)?.y;
          if (!Number.isNaN(item.y) && (prevY == undefined || !Number.isNaN(prevY))) {
            dataset.data.push({
              x: NaN,
              y: NaN,
              value: NaN,
            });
          }
        }

        dataset.data.push({
          x: item.x,
          y: item.y,
          value: item.value,
        });
      }
    }

    return datasets;
  }

  public getCsvData(): CsvDataset[] {
    const datasets: CsvDataset[] = [];
    for (const series of this.#seriesByKey.values()) {
      if (!series.config.enabled) {
        continue;
      }

      datasets.push({
        label: series.config.messagePath,
        data: this.#getData(series),
      });
    }

    return datasets;
  }

  #getData(series: Series): IndexedDatum[] {
    const allData: IndexedDatum[] = series.full.slice();
    allData.push(...series.current);

    if (series.config.parsed.timeSeriesModifier !== "derivative") {
      return allData;
    }

    let prevX: number | undefined;
    let prevY: number | undefined;
    for (let i = 0; i < allData.length; ++i) {
      const item = allData[i]!;
      if (i > 0) {
        const newY = getDerivativeY(item, prevX, prevY);
        allData[i] = {
          ...item,
          y: newY,
          value: Number.isNaN(newY) ? null : newY,
        };
      }

      if (Number.isNaN(item.x) || Number.isNaN(item.y)) {
        prevX = undefined;
        prevY = undefined;
      } else {
        prevX = item.x;
        prevY = item.y;
      }
    }

    return allData;
  }

  public applyActions(actions: Immutable<UpdateDataAction[]>): void {
    for (const action of actions) {
      this.applyAction(action);
    }
  }

  public applyAction(action: Immutable<UpdateDataAction>): void {
    switch (action.type) {
      case "reset-current": {
        const series = this.#seriesByKey.get(action.series);
        if (!series) {
          return;
        }
        // when we reset current we make a new array since we'll assume the full will load
        // we won't need to keep getting current data
        series.current = [];
        break;
      }
      case "reset-full": {
        const series = this.#seriesByKey.get(action.series);
        if (!series) {
          return;
        }
        // splice to keep underlying memory since we typically expect to fill it again
        series.full.splice(0, series.full.length);
        break;
      }
      case "append-current": {
        const series = this.#seriesByKey.get(action.series);
        if (!series) {
          return;
        }

        // trim current data to remove values present in the full data
        const lastX = series.full[series.full.length - 1]?.x;

        // Limit the total current datums for any series so they do not grow indefinitely
        const cullSize = Math.max(
          0,
          series.current.length + action.items.length - MAX_CURRENT_DATUMS_PER_SERIES,
        );

        // cull more than max so we don't have to cull again immediately
        if (cullSize > 0) {
          series.current.splice(0, cullSize + MAX_CURRENT_DATUMS_PER_SERIES * 0.25);
        }

        const sorted =
          series.config.timestampMethod === "headerStamp"
            ? action.items.slice().sort(compareDatum)
            : action.items;

        for (const item of sorted) {
          if (lastX != undefined && item.x <= lastX) {
            continue;
          }

          const idx = series.current.length;
          series.current.push({
            index: idx,
            x: item.x,
            y: item.y,
            receiveTime: item.receiveTime,
            headerStamp: item.headerStamp,
            value: item.value,
          });
        }

        if (series.config.timestampMethod === "headerStamp") {
          series.current.sort(compareDatum);
        }
        break;
      }
      case "append-full": {
        const series = this.#seriesByKey.get(action.series);
        if (!series) {
          return;
        }

        for (const item of action.items) {
          const idx = series.full.length;
          series.full.push({
            index: idx,
            x: item.x,
            y: item.y,
            receiveTime: item.receiveTime,
            headerStamp: item.headerStamp,
            value: item.value,
          });
        }

        if (series.config.timestampMethod === "headerStamp") {
          series.full.sort(compareDatum);
        }

        // trim current data to remove values present in the full data
        const lastX = series.full[series.full.length - 1]?.x;
        if (lastX != undefined) {
          let idx = 0;
          for (const item of series.current) {
            if (item.x > lastX) {
              break;
            }
            idx += 1;
          }

          if (idx > 0) {
            series.current.splice(0, idx);
          }
        }
        break;
      }
      case "update-series-config":
        this.#updateSeriesConfigAction(action.seriesItems);
        break;
    }
  }

  #updateSeriesConfigAction(series: Immutable<SeriesItem[]>): void {
    this.#seriesByKey = updateSeriesConfig(this.#seriesByKey, series);
  }
}
