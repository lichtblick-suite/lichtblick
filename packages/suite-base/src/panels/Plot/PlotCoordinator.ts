// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import EventEmitter from "eventemitter3";
import * as _ from "lodash-es";

import { debouncePromise } from "@lichtblick/den/async";
import { filterMap } from "@lichtblick/den/collection";
import { parseMessagePathExpression } from "@lichtblick/message-path";
import { subtract as subtractTime, toSec } from "@lichtblick/rostime";
import { Immutable, Time } from "@lichtblick/suite";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { stringifyMessagePathExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/stringifyRosPath";
import { fillInGlobalVariablesInExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import { UseSubscribeMessageRange } from "@lichtblick/suite-base/components/PanelExtensionAdapter/useSubscribeMessageRange";
import { Bounds1D } from "@lichtblick/suite-base/components/TimeBasedChart/types";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { PlayerState, Topic } from "@lichtblick/suite-base/players/types";
import { Bounds } from "@lichtblick/suite-base/types/Bounds";
import { getContrastColor, getLineColor } from "@lichtblick/suite-base/util/plotColors";

import { OffscreenCanvasRenderer } from "./OffscreenCanvasRenderer";
import {
  CsvDataset,
  IDatasetsBuilder,
  SeriesConfigKey,
  SeriesItem,
  Viewport,
} from "./builders/IDatasetsBuilder";
import {
  ConfigBounds,
  Dataset,
  InteractionEvent,
  PlotCoordinatorEventTypes,
  Scale,
  SlidingWindow,
  UpdateAction,
  YScale,
} from "./types";
import { isReferenceLinePlotPathType, PlotConfig } from "./utils/config";
import { extractLegacyModifierPath } from "./utils/datum";
import { pathToSubscribePayload } from "./utils/subscription";
import { getSlidingWindow, getSlidingWindowBounds } from "./utils/timeWindow";

const replaceUndefinedWithEmptyDataset = (dataset: Dataset | undefined) => dataset ?? { data: [] };

type GlobalBounds = Bounds1D & { userInteraction?: boolean };

/**
 * PlotCoordinator interfaces commands and updates between the dataset builder and the chart
 * renderer. Uses subscribeMessageRange for full dataset history.
 */
export class PlotCoordinator extends EventEmitter<PlotCoordinatorEventTypes> {
  private renderer: OffscreenCanvasRenderer;
  private datasetsBuilder: IDatasetsBuilder;
  private shouldSync: boolean = false;
  private configBounds: ConfigBounds = { x: {}, y: {} };
  private globalBounds?: Immutable<GlobalBounds>;
  private datasetRange?: Bounds1D;
  private slidingWindow?: SlidingWindow;
  private interactionBounds?: Bounds;
  private lastSeekTime = NaN;
  /** Normalized series from latest config */
  private series: Immutable<SeriesItem[]> = [];
  /** Current value for each series to show in the legend */
  private currentValuesByConfigIndex: unknown[] = [];
  /** Flag indicating that new Y bounds should be sent to the renderer because the bounds have been reset */
  private shouldResetY = false;
  private updateAction: UpdateAction = { type: "update" };
  private isTimeseriesPlot: boolean = false;
  private currentSeconds?: number;
  private viewport: Viewport = {
    size: { width: 0, height: 0 },
    bounds: { x: undefined, y: undefined },
  };
  private latestXScale?: Scale;
  private latestYScale?: YScale;
  private queueDispatchRender = debouncePromise(this.dispatchRender.bind(this));
  private queueDispatchDownsample = debouncePromise(this.dispatchDownsample.bind(this));
  private queueDatasetsRender = debouncePromise(this.dispatchDatasetsRender.bind(this));
  private destroyed = false;

  private readonly subscribeMessageRange: UseSubscribeMessageRange;
  private readonly rangeSubscriptionCancels = new Map<
    string,
    {
      cancel: () => void;
      seriesKeys: ReadonlySet<SeriesConfigKey>;
      active: boolean;
    }
  >();
  private startTime: Immutable<Time> | undefined;
  private seriesKeysByTopic = new Map<string, Set<SeriesConfigKey>>();
  /** Tracks activeData.topics reference to detect when topics change (e.g. user script update).*/
  private lastTopicsRef: readonly Topic[] | undefined;

  public constructor(
    renderer: OffscreenCanvasRenderer,
    builder: IDatasetsBuilder,
    subscribeMessageRange: UseSubscribeMessageRange,
  ) {
    super();
    this.renderer = renderer;
    this.datasetsBuilder = builder;
    this.subscribeMessageRange = subscribeMessageRange;
  }

  /** Stop the coordinator from sending any future updates to the renderer. */
  public destroy(): void {
    for (const { cancel } of this.rangeSubscriptionCancels.values()) {
      cancel();
    }
    this.rangeSubscriptionCancels.clear();
    this.destroyed = true;
  }

  private isDestroyed(): boolean {
    return this.destroyed;
  }

  public setShouldSync({ shouldSync }: { shouldSync: boolean }): void {
    this.shouldSync = shouldSync;
  }

  public handlePlayerState(state: Immutable<PlayerState>): void {
    if (this.isDestroyed()) {
      return;
    }

    const activeData = state.activeData;
    if (!activeData) {
      return;
    }

    const { messages, lastSeekTime, currentTime, startTime } = activeData;
    this.startTime = startTime;

    // When individual topic object references change (e.g. user script source code updated),
    // mark only the affected subscriptions as inactive so subscribeTopicRanges re-creates
    // them with fresh batch iterators, leaving unaffected topics untouched.
    if (activeData.topics !== this.lastTopicsRef) {
      const oldTopicsByName = new Map<string, Topic>();
      if (this.lastTopicsRef) {
        for (const topic of this.lastTopicsRef) {
          oldTopicsByName.set(topic.name, topic);
        }
      }
      this.lastTopicsRef = activeData.topics;

      for (const [topicName, entry] of this.rangeSubscriptionCancels) {
        const oldTopic = oldTopicsByName.get(topicName);
        const newTopic = activeData.topics.find((t) => t.name === topicName);
        // Invalidate if the topic is new or its object reference changed
        if (oldTopic == undefined || oldTopic !== newTopic) {
          entry.active = false;
        }
      }
    }

    this.subscribeTopicRanges(this.seriesKeysByTopic);

    // Live sources move the time and the dataset range together; queueing a render for each would
    // draw the same sliding window twice, so a single render is queued at the end.
    let shouldRender =
      this.isTimeseriesPlot &&
      this.updateCurrentSeconds(toSec(subtractTime(currentTime, startTime)));

    if (lastSeekTime !== this.lastSeekTime) {
      this.currentValuesByConfigIndex = [];
      this.lastSeekTime = lastSeekTime;
    }

    for (const seriesItem of this.series) {
      if (seriesItem.timestampMethod === "headerStamp") {
        // We currently do not support showing current values in the legend for header.stamp mode,
        // which would require keeping a buffer of messages to sort (currently done in
        // TimestampDatasetsBuilderImpl)
        continue;
      }
      for (let i = messages.length - 1; i >= 0; --i) {
        const msgEvent = messages[i]!;
        if (msgEvent.topic !== seriesItem.parsed.topicName) {
          continue;
        }
        const items = simpleGetMessagePathDataItems(msgEvent, seriesItem.parsed);
        if (items.length > 0) {
          this.currentValuesByConfigIndex[seriesItem.configIndex] = items[items.length - 1];
          break;
        }
      }
    }

    this.emit("currentValuesChanged", this.currentValuesByConfigIndex);

    const handlePlayerStateResult = this.datasetsBuilder.handlePlayerState(state);

    if (!handlePlayerStateResult) {
      this.datasetRange = undefined;
      this.queueDispatchRender();
      return;
    }

    const newRange = handlePlayerStateResult.range;

    // If the range has changed we will trigger a render to incorporate the new range into the chart
    // axis
    if (!_.isEqual(this.datasetRange, newRange)) {
      this.datasetRange = handlePlayerStateResult.range;
      shouldRender = true;
    }

    if (shouldRender) {
      this.queueDispatchRender();
    }

    if (handlePlayerStateResult.datasetsChanged) {
      this.queueDispatchDownsample();
    }
  }

  public handleConfig(
    config: Immutable<PlotConfig>,
    colorScheme: "light" | "dark",
    globalVariables: GlobalVariables,
  ): void {
    if (this.isDestroyed()) {
      return;
    }
    this.isTimeseriesPlot = config.xAxisVal === "timestamp";
    if (!this.isTimeseriesPlot) {
      this.currentSeconds = undefined;
    }
    this.slidingWindow = getSlidingWindow(config);

    const newConfigBounds: ConfigBounds = {
      x: this.slidingWindow ? {} : { max: config.maxXValue, min: config.minXValue },
      y: {
        max: config.maxYValue == undefined ? undefined : +config.maxYValue,
        min: config.minYValue == undefined ? undefined : +config.minYValue,
      },
    };
    const configYBoundsChanged =
      this.configBounds.y.min !== newConfigBounds.y.min ||
      this.configBounds.y.max !== newConfigBounds.y.max;
    this.configBounds = newConfigBounds;

    const referenceLines = filterMap(config.paths, (path, idx) => {
      if (!path.enabled || !isReferenceLinePlotPathType(path)) {
        return;
      }

      const value = +path.value;
      if (Number.isNaN(value)) {
        return;
      }

      return {
        color: getLineColor(path.color, idx),
        value,
      };
    });

    this.updateAction.showXAxisLabels = config.showXAxisLabels;
    this.updateAction.showYAxisLabels = config.showYAxisLabels;
    this.updateAction.xAxisLabel = config.xAxisLabel;
    this.updateAction.yAxisLabel = config.yAxisLabel;
    this.updateAction.referenceLines = referenceLines;

    if (configYBoundsChanged) {
      // Config changes to yBounds always takes precedence over user interaction changes like pan/zoom
      this.updateAction.yBounds = this.configBounds.y;
    }
    const newSeriesKeysByTopic = new Map<string, Set<SeriesConfigKey>>();
    const newCurrentValuesByConfigIndex: unknown[] = [];
    this.series = filterMap(config.paths, (path, idx): Immutable<SeriesItem> | undefined => {
      if (isReferenceLinePlotPathType(path)) {
        return;
      }

      const parsed = parseMessagePathExpression(path.value);
      if (!parsed) {
        return;
      }

      const filledParsed = fillInGlobalVariablesInExpression(parsed, globalVariables);

      // When global variables change the path.value is still the original value with the variable
      // names But we need to consider this as a new series (new block cursor) so we compute new
      // values when variables cause the resolved path value to update.
      //
      // We also want to re-compute values when the timestamp method changes. So we use a _key_ that
      // is the filled path and the timestamp method. If either change, we consider this a new
      // series.
      //
      // This key lets us treat series with the same name but different timestamp methods as distinct
      // using a key instead of the path index lets us preserve loaded data when a path is removed
      const legacySuffix = extractLegacyModifierPath(filledParsed) != undefined ? ":legacy" : "";
      const key = `${idx}:${path.timestampMethod}:${stringifyMessagePathExpression(
        filledParsed,
      )}${legacySuffix}` as SeriesConfigKey;

      // Keep current values for paths that match existing ones
      const existingSeries = this.series.find((series) => series.key === key);
      if (existingSeries != undefined) {
        newCurrentValuesByConfigIndex[idx] =
          this.currentValuesByConfigIndex[existingSeries.configIndex];
      }

      const color = getLineColor(path.color, idx);

      if (
        pathToSubscribePayload(filledParsed, "full") != undefined &&
        filledParsed.topicName != undefined
      ) {
        const keys = newSeriesKeysByTopic.get(filledParsed.topicName) ?? new Set<SeriesConfigKey>();
        keys.add(key);
        newSeriesKeysByTopic.set(filledParsed.topicName, keys);
      }

      return {
        key,
        configIndex: idx,
        messagePath: path.value,
        parsed: filledParsed,
        color,
        contrastColor: getContrastColor(colorScheme, color),
        lineSize: path.lineSize ?? 1.0,
        timestampMethod: path.timestampMethod,
        showLine: path.showLine ?? true,
        enabled: path.enabled,
      };
    });

    // If the builder uses a separate x-axis topic (e.g. custom x-axis), subscribe to it too.
    const xTopic = this.datasetsBuilder.getXTopic?.();
    if (xTopic && !newSeriesKeysByTopic.has(xTopic)) {
      newSeriesKeysByTopic.set(xTopic, new Set<SeriesConfigKey>());
    }

    this.seriesKeysByTopic = newSeriesKeysByTopic;

    this.currentValuesByConfigIndex = newCurrentValuesByConfigIndex;
    this.emit("currentValuesChanged", this.currentValuesByConfigIndex);

    // Dispatch because bounds changed
    this.queueDispatchRender();

    // Dispatch since we might have series changes
    this.datasetsBuilder.setSeries(this.series);
    this.queueDispatchDownsample();
  }

  public setGlobalBounds(bounds: Immutable<GlobalBounds> | undefined): void {
    const wasFollowingGlobalBounds = this.getActiveGlobalBounds() != undefined;
    this.globalBounds = bounds;
    if (bounds != undefined && !this.followsGlobalBounds(bounds)) {
      if (wasFollowingGlobalBounds) {
        // Return to the sliding window
        this.queueDispatchRender();
      }
      return;
    }

    this.interactionBounds = undefined;
    if (bounds == undefined) {
      // This happens when "reset view" is clicked in a different panel or otherwise cleared the global bounds
      this.shouldResetY = true;
    }
    this.queueDispatchRender();
  }

  public setZoomMode(mode: "x" | "xy" | "y"): void {
    this.updateAction.zoomMode = mode;
    this.queueDispatchRender();
  }

  public resetBounds(): void {
    this.interactionBounds = undefined;
    this.globalBounds = undefined;
    this.shouldResetY = true;
    this.queueDispatchRender();
  }

  public setSize(size: { width: number; height: number }): void {
    this.viewport.size = size;
    this.updateAction.size = size;
    this.queueDispatchRender();
    this.queueDispatchDownsample();
  }

  public addInteractionEvent(ev: InteractionEvent): void {
    this.updateAction.interactionEvents ??= [];
    this.updateAction.interactionEvents.push(ev);
    this.queueDispatchRender();
  }

  /** Get the plot x value at the canvas pixel x location */
  public getXValueAtPixel(pixelX: number): number {
    if (!this.latestXScale) {
      return -1;
    }

    const pixelRange = this.latestXScale.right - this.latestXScale.left;
    if (pixelRange <= 0) {
      return -1;
    }

    // Linear interpolation to place the pixelX value within min/max
    return (
      this.latestXScale.min +
      ((pixelX - this.latestXScale.left) / pixelRange) *
        (this.latestXScale.max - this.latestXScale.min)
    );
  }

  /** Get the entire data for all series */
  public async getCsvData(): Promise<CsvDataset[]> {
    if (this.isDestroyed()) {
      return [];
    }
    return await this.datasetsBuilder.getCsvData();
  }

  private updateCurrentSeconds(secondsSinceStart: number): boolean {
    const moved = secondsSinceStart !== this.currentSeconds;
    this.currentSeconds = secondsSinceStart;
    // A sliding window is placed at the current time. A source with a fixed range (file playback)
    // never changes the dataset range, so nothing else would re-render the axis and it would stay
    // where the panel was first drawn. A zoomed/panned or synced x-axis does not follow the time,
    // so there is nothing to re-render then.
    return (
      this.slidingWindow != undefined &&
      moved &&
      !this.interactionBounds &&
      !this.getActiveGlobalBounds()
    );
  }

  /**
   * A sliding window follows the playback time. Only another panel's zoom/pan takes it over, not
   * another panel's auto-fit data range (e.g. a live source growing it every frame).
   */
  private followsGlobalBounds(bounds: Immutable<GlobalBounds>): boolean {
    return this.slidingWindow == undefined || bounds.userInteraction === true;
  }

  private getActiveGlobalBounds(): Immutable<GlobalBounds> | undefined {
    if (this.globalBounds == undefined || !this.followsGlobalBounds(this.globalBounds)) {
      return undefined;
    }
    return this.globalBounds;
  }

  private canReset(): boolean {
    if (this.interactionBounds) {
      return true;
    }

    const globalBounds = this.getActiveGlobalBounds();
    if (globalBounds) {
      const resetBounds = this.getXResetBounds();
      return globalBounds.min !== resetBounds.min || globalBounds.max !== resetBounds.max;
    }

    return false;
  }

  private getXResetBounds(): Partial<Bounds1D> {
    if (this.slidingWindow && this.currentSeconds != undefined) {
      return getSlidingWindowBounds(this.currentSeconds, this.slidingWindow);
    }

    return {
      min: this.configBounds.x.min ?? this.datasetRange?.min,
      max: this.configBounds.x.max ?? this.datasetRange?.max,
    };
  }

  private getXBounds(): Partial<Bounds1D> {
    const resetBounds = this.getXResetBounds();
    const globalBounds = this.getActiveGlobalBounds();
    return {
      min: this.interactionBounds?.x.min ?? globalBounds?.min ?? resetBounds.min,
      max: this.interactionBounds?.x.max ?? globalBounds?.max ?? resetBounds.max,
    };
  }

  private async dispatchRender(): Promise<void> {
    if (this.isDestroyed()) {
      return;
    }
    this.updateAction.xBounds = this.getXBounds();

    if (this.shouldResetY) {
      const yMin = this.interactionBounds?.y.min ?? this.configBounds.y.min;
      const yMax = this.interactionBounds?.y.max ?? this.configBounds.y.max;
      this.updateAction.yBounds = { min: yMin, max: yMax };
      this.shouldResetY = false;
    }

    const haveInteractionEvents = (this.updateAction.interactionEvents?.length ?? 0) > 0;

    const action = this.updateAction;
    this.updateAction = { type: "update" };

    const bounds = await this.renderer.update(action);
    if (this.isDestroyed()) {
      return;
    }

    if (haveInteractionEvents) {
      this.interactionBounds = bounds;
    }

    if (haveInteractionEvents && bounds && this.shouldSync) {
      this.emit("timeseriesBounds", bounds.x);
    }

    this.emit("viewportChange", this.canReset());

    // The viewport has changed from some render interactions so we need to consider new datasets
    const x = this.getXBounds();
    const y = this.interactionBounds?.y ?? this.configBounds.y;
    if (!_.isEqual(this.viewport.bounds.x, x) || !_.isEqual(this.viewport.bounds.y, y)) {
      this.viewport.bounds.x = x;
      this.viewport.bounds.y = y;
      this.queueDispatchDownsample();
    }
  }

  /** Dispatch getting the latest downsampled datasets and then queue rendering them */
  private async dispatchDownsample(): Promise<void> {
    if (this.isDestroyed()) {
      return;
    }

    const result = await this.datasetsBuilder.getViewportDatasets(this.viewport);
    if (this.isDestroyed()) {
      return;
    }
    this.emit("pathsWithMismatchedDataLengthsChanged", [...result.pathsWithMismatchedDataLengths]);

    // Use Array.from to fill in any `undefined` entries with an empty dataset (`map` would not
    // work for sparse arrays)
    const datasets = Array.from(result.datasetsByConfigIndex, replaceUndefinedWithEmptyDataset);
    this.queueDatasetsRender(datasets);
  }

  /** Render the provided datasets */
  private async dispatchDatasetsRender(datasets: Dataset[]): Promise<void> {
    if (this.isDestroyed()) {
      return;
    }

    const scales = await this.renderer.updateDatasets(datasets);
    if (this.isDestroyed()) {
      return;
    }
    this.latestXScale = scales.x;
    this.latestYScale = scales.y;
    this.emit("xScaleChanged", this.latestXScale);
    this.emit("yScaleChanged", this.latestYScale);
  }

  private cancelTopicSubscription(topic: string): void {
    this.rangeSubscriptionCancels.get(topic)?.cancel();
    this.rangeSubscriptionCancels.delete(topic);
  }

  private seriesKeysChanged(
    previousKeys: ReadonlySet<SeriesConfigKey>,
    currentKeys: ReadonlySet<SeriesConfigKey>,
  ): boolean {
    if (previousKeys.size !== currentKeys.size) {
      return true;
    }
    for (const key of currentKeys) {
      if (!previousKeys.has(key)) {
        return true;
      }
    }
    return false;
  }

  private subscribeTopicRanges(seriesKeysByTopic: Map<string, Set<SeriesConfigKey>>): void {
    const handleMessageRange = this.datasetsBuilder.handleMessageRange?.bind(this.datasetsBuilder);

    if (!handleMessageRange) {
      return;
    }

    // Cancel subscriptions for topics that are no longer needed
    for (const topic of this.rangeSubscriptionCancels.keys()) {
      if (!seriesKeysByTopic.has(topic)) {
        this.cancelTopicSubscription(topic);
      }
    }

    // Start subscriptions only for new or changed topics
    for (const [topic, currentKeys] of seriesKeysByTopic) {
      const existing = this.rangeSubscriptionCancels.get(topic);
      if (existing?.seriesKeys) {
        // Retry if previous subscription was inactive (no-op cancel from missing getBatchIterator)
        if (!this.seriesKeysChanged(existing.seriesKeys, currentKeys) && existing.active) {
          continue;
        }
        this.cancelTopicSubscription(topic);
      }

      // Use a mutable container so the async onNewRangeIterator callback can update `active`
      // after it fires. Without this, `active` would always be `false` because it's captured
      // synchronously before the async callback runs, causing every frame to cancel and
      // recreate all subscriptions.
      const entry: {
        cancel: () => void;
        seriesKeys: ReadonlySet<SeriesConfigKey>;
        active: boolean;
      } = {
        cancel: () => {},
        seriesKeys: new Set(currentKeys),
        active: false,
      };

      const cancel = this.subscribeMessageRange({
        topic,
        onNewRangeIterator: async (batchIterator) => {
          entry.active = true;
          let isReset = true;
          for await (const batch of batchIterator) {
            if (this.isDestroyed()) {
              return;
            }
            const startTime = this.startTime;
            if (!startTime) {
              continue;
            }
            handleMessageRange(batch, { isReset }, startTime);
            isReset = false;
            this.queueDispatchDownsample();
          }
        },
      });

      entry.cancel = cancel;
      this.rangeSubscriptionCancels.set(topic, entry);
    }
  }
}
