// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as Comlink from "@lichtblick/comlink";
import { ComlinkWrap } from "@lichtblick/den/worker";
import { MessagePathExpression } from "@lichtblick/message-path";
import { Immutable, MessageEvent } from "@lichtblick/suite";
import { evaluateMessagePathScalar } from "@lichtblick/suite-base/components/MessagePathSyntax/evaluateMessagePathExpression";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { stringifyMessagePathExpression } from "@lichtblick/suite-base/components/MessagePathSyntax/stringifyRosPath";
import { Bounds1D } from "@lichtblick/suite-base/components/TimeBasedChart/types";
import { PlayerState } from "@lichtblick/suite-base/players/types";
import { extendBounds1D, unionBounds1D } from "@lichtblick/suite-base/types/Bounds";

import {
  CustomDatasetsBuilderImpl,
  UpdateDataAction,
  ValueItem,
} from "./CustomDatasetsBuilderImpl";
import {
  CsvDataset,
  GetViewportDatasetsResult,
  HandlePlayerStateResult,
  IDatasetsBuilder,
  SeriesItem,
  Viewport,
} from "./IDatasetsBuilder";
import { buildCurrentSeriesActions, buildFullSeriesActions } from "./utils";
import { extractLegacyModifierPath, resolveChartDatum } from "../utils/datum";

type CustomDatasetsSeriesItem = {
  config: Immutable<SeriesItem>;
};

// If the datasets builder is garbage collected we also need to cleanup the worker
// This registry ensures the worker is cleaned up when the builder is garbage collected
const registry = new FinalizationRegistry<() => void>((dispose) => {
  dispose();
});

export class CustomDatasetsBuilder implements IDatasetsBuilder {
  readonly #datasetsBuilderRemote: Comlink.Remote<Comlink.RemoteObject<CustomDatasetsBuilderImpl>>;
  #xParsedPath?: Immutable<MessagePathExpression>;

  #pendingDispatch: Immutable<UpdateDataAction>[] = [];

  #lastSeekTime = 0;

  #series: Immutable<CustomDatasetsSeriesItem[]> = [];

  #xCurrentBounds?: Bounds1D;
  #xFullBounds?: Bounds1D;

  #hasRangeSource: boolean = false;

  public getXTopic(): string | undefined {
    return this.#xParsedPath?.topicName;
  }

  public constructor() {
    const worker = new Worker(
      // foxglove-depcheck-used: babel-plugin-transform-import-meta
      new URL("./CustomDatasetsBuilderImpl.worker", import.meta.url),
    );
    const { remote, dispose } =
      ComlinkWrap<Comlink.RemoteObject<CustomDatasetsBuilderImpl>>(worker);

    this.#datasetsBuilderRemote = remote;
    registry.register(this, dispose);
  }

  public handlePlayerState(state: Immutable<PlayerState>): HandlePlayerStateResult | undefined {
    const activeData = state.activeData;
    if (!activeData) {
      return;
    }

    const didSeek = activeData.lastSeekTime !== this.#lastSeekTime;
    this.#lastSeekTime = activeData.lastSeekTime;

    let datasetsChanged = false;

    const msgEvents = activeData.messages;
    if (!this.#hasRangeSource && msgEvents.length > 0) {
      // Read the x-axis values.
      // No reset on seek: without a range source, accumulated x-axis data is irrecoverable
      // (same reasoning as y-axis series in buildCurrentSeriesActions).
      if (this.#xParsedPath) {
        const pathItems = readMessagePathItems(msgEvents, this.#xParsedPath);

        this.#pendingDispatch.push({
          type: "append-current-x",
          items: pathItems,
        });

        if (pathItems.length > 0) {
          datasetsChanged = true;
          this.#xCurrentBounds = computeBounds(this.#xCurrentBounds, pathItems);
        }
      }

      const { actions: seriesActions, datasetsChanged: seriesChanged } = buildCurrentSeriesActions(
        this.#series,
        { didSeek, hasRangeSource: this.#hasRangeSource },
        (config) => readMessagePathItems(msgEvents, config.parsed),
      );
      this.#pendingDispatch.push(...(seriesActions as UpdateDataAction[]));
      datasetsChanged ||= seriesChanged;
    }

    if (!this.#xCurrentBounds) {
      return {
        range: this.#xFullBounds ?? { min: 0, max: 1 },
        datasetsChanged,
      };
    }

    if (!this.#xFullBounds) {
      return {
        range: this.#xCurrentBounds,
        datasetsChanged,
      };
    }

    return {
      range: unionBounds1D(this.#xCurrentBounds, this.#xFullBounds),
      datasetsChanged,
    };
  }

  public handleMessageRange(
    messages: Immutable<MessageEvent[]>,
    options: { isReset: boolean },
  ): void {
    this.#hasRangeSource = true;
    const topic = messages[0]?.topic;
    if (!topic) {
      return;
    }

    const isXBatch = topic === this.#xParsedPath?.topicName;

    if (isXBatch) {
      if (options.isReset) {
        this.#pendingDispatch.push({ type: "reset-full-x" });
        this.#xFullBounds = undefined;
      }
      if (this.#xParsedPath) {
        const pathItems = readMessagePathItems(messages, this.#xParsedPath);
        if (pathItems.length > 0) {
          this.#xFullBounds = computeBounds(this.#xFullBounds, pathItems);
          this.#pendingDispatch.push({ type: "append-full-x", items: pathItems });
        }
      }
      return;
    }

    const actions = buildFullSeriesActions(this.#series, topic, options, (config) =>
      readMessagePathItems(messages, config.parsed),
    );
    this.#pendingDispatch.push(...(actions as UpdateDataAction[]));
  }

  public setXPath(path: Immutable<MessagePathExpression> | undefined): void {
    const nextKey = path ? stringifyMessagePathExpression(path) : undefined;
    const prevKey = this.#xParsedPath
      ? stringifyMessagePathExpression(this.#xParsedPath)
      : undefined;
    if (nextKey === prevKey) {
      return;
    }

    this.#xParsedPath = path;
    this.#xFullBounds = undefined;
    this.#xCurrentBounds = undefined;

    this.#pendingDispatch.push({
      type: "reset-current-x",
    });

    this.#pendingDispatch.push({
      type: "reset-full-x",
    });
  }

  public setSeries(series: Immutable<SeriesItem[]>): void {
    this.#series = series.map((item) => ({ config: item }));

    this.#pendingDispatch.push({
      type: "update-series-config",
      seriesItems: series,
    });
  }

  public async getViewportDatasets(
    viewport: Immutable<Viewport>,
  ): Promise<GetViewportDatasetsResult> {
    const dispatch = this.#pendingDispatch;
    if (dispatch.length > 0) {
      this.#pendingDispatch = [];
      await this.#datasetsBuilderRemote.updateData(dispatch);
    }

    return await this.#datasetsBuilderRemote.getViewportDatasets(viewport);
  }

  public async getCsvData(): Promise<CsvDataset[]> {
    return await this.#datasetsBuilderRemote.getCsvData();
  }
}

function pushValueItem(
  out: ValueItem[],
  item: unknown,
  event: Immutable<MessageEvent>,
  mathFn?: (value: number | bigint) => number | bigint,
): void {
  const datum = resolveChartDatum(item, mathFn);
  if (!datum) {
    return;
  }
  out.push({
    value: datum.y,
    originalValue: datum.value,
    receiveTime: event.receiveTime,
  });
}

function readMessagePathItems(
  events: Immutable<MessageEvent[]>,
  path: Immutable<MessagePathExpression>,
): ValueItem[] {
  if (path.topicName == undefined) {
    return [];
  }

  const out: ValueItem[] = [];
  const legacyModifier = extractLegacyModifierPath(path);
  const plainPath = path.ast.type === "path" ? path.ast.path : legacyModifier?.path;
  const mathFn = legacyModifier?.fn;

  for (const event of events) {
    if (event.topic !== path.topicName) {
      continue;
    }

    if (plainPath == undefined) {
      const scalar = evaluateMessagePathScalar(event, path);
      if (scalar != undefined) {
        pushValueItem(out, scalar, event);
      }
      continue;
    }

    const items = simpleGetMessagePathDataItems(event, plainPath);
    for (const item of items) {
      pushValueItem(out, item, event, mathFn);
    }
  }

  return out;
}

function accumulateBounds(acc: Bounds1D, item: Immutable<ValueItem>) {
  extendBounds1D(acc, item.value);
  return acc;
}

function computeBounds(
  currentBounds: Immutable<Bounds1D> | undefined,
  items: Immutable<ValueItem[]>,
): Bounds1D {
  const itemBounds = items.reduce(accumulateBounds, {
    min: Number.MAX_VALUE,
    max: Number.MIN_VALUE,
  });

  return unionBounds1D(
    currentBounds ?? { min: Number.MAX_VALUE, max: Number.MIN_VALUE },
    itemBounds,
  );
}
