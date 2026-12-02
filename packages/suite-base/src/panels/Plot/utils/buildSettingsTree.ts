// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { TFunction } from "i18next";
import * as _ from "lodash-es";
import memoizeWeak from "memoize-weak";

import { SettingsTreeNode, SettingsTreeNodes } from "@lichtblick/suite";
import {
  DEFAULT_PLAYHEAD_POSITION,
  DEFAULT_PLOT_PATH,
  DEFAULT_SLIDING_WINDOW_SECONDS,
} from "@lichtblick/suite-base/panels/Plot/constants";
import { MakeRootSeriesNode, MakeSeriesNode } from "@lichtblick/suite-base/panels/Plot/types";
import { PlotConfig, plotPathDisplayName } from "@lichtblick/suite-base/panels/Plot/utils/config";
import {
  getTimeWindowMode,
  isValidWindowSize,
} from "@lichtblick/suite-base/panels/Plot/utils/timeWindow";
import { PLOTABLE_ROS_TYPES } from "@lichtblick/suite-base/panels/shared/constants";
import { lineColors } from "@lichtblick/suite-base/util/plotColors";

const makeSeriesNode = memoizeWeak(
  ({ canDelete, canReorder, index, path, t }: MakeSeriesNode): SettingsTreeNode => {
    const actions = [];

    if (canDelete) {
      actions.push({
        type: "action" as const,
        id: "delete-series",
        label: t("deleteSeries"),
        display: "inline" as const,
        icon: "Clear" as const,
      });
    }

    return {
      actions,
      label: plotPathDisplayName(path, index),
      visible: path.enabled,
      reorderable: canReorder,
      icon: canReorder ? ("DragHandle" as const) : undefined,
      fields: {
        value: {
          input: "messagepath",
          label: t("messagePath"),
          supportsMathModifiers: true,
          validTypes: PLOTABLE_ROS_TYPES,
          value: path.value,
        },
        label: {
          input: "string",
          label: t("label"),
          value: path.label,
        },
        color: {
          input: "rgb",
          label: t("color"),
          value: path.color ?? lineColors[index % lineColors.length],
        },
        lineSize: {
          input: "number",
          label: t("lineSize"),
          value: path.lineSize,
          step: 0.2,
          min: 0,
          placeholder: "auto",
        },
        showLine: {
          input: "boolean",
          label: t("showLine"),
          value: path.showLine ?? true,
        },
        timestampMethod: {
          input: "select",
          label: t("timestamp"),
          options: [
            { label: t("receiveTime"), value: "receiveTime" },
            { label: t("headerStamp"), value: "headerStamp" },
          ],
          value: path.timestampMethod,
        },
      },
    };
  },
);

const makeRootSeriesNode = memoizeWeak(({ paths, t }: MakeRootSeriesNode): SettingsTreeNode => {
  const children = Object.fromEntries(
    paths.length === 0
      ? [
          [
            "0",
            makeSeriesNode({
              canDelete: false,
              canReorder: false,
              path: DEFAULT_PLOT_PATH,
              index: 0,
              t,
            }),
          ],
        ]
      : paths.map((path, index) => [
          `${index}`,
          makeSeriesNode({ canDelete: true, canReorder: true, index, path, t }),
        ]),
  );
  return {
    label: t("series"),
    children,
    actions: [
      {
        type: "action",
        id: "add-series",
        display: "inline",
        icon: "Addchart",
        label: t("addSeries"),
      },
    ],
  };
});

export function buildSettingsTree(config: PlotConfig, t: TFunction<"plot">): SettingsTreeNodes {
  const maxYError =
    _.isNumber(config.minYValue) &&
    _.isNumber(config.maxYValue) &&
    config.minYValue >= config.maxYValue
      ? t("maxYError")
      : undefined;

  const maxXError =
    _.isNumber(config.minXValue) &&
    _.isNumber(config.maxXValue) &&
    config.minXValue >= config.maxXValue
      ? t("maxXError")
      : undefined;

  const windowSizeError =
    config.followingViewWidth != undefined && !isValidWindowSize(config.followingViewWidth)
      ? t("windowSizeError")
      : undefined;

  // The time window only applies to a timestamp x-axis; other x-axes always use min/max.
  const isTimestampXAxis = config.xAxisVal === "timestamp";
  const timeWindowMode = getTimeWindowMode(config);
  const isSlidingWindow = isTimestampXAxis && timeWindowMode === "sliding";

  return {
    general: {
      label: t("general"),
      fields: {
        isSynced: { label: t("syncWithOtherPlots"), input: "boolean", value: config.isSynced },
      },
    },
    legend: {
      label: t("legend"),
      fields: {
        legendDisplay: {
          label: t("position"),
          input: "select",
          value: config.legendDisplay,
          options: [
            { value: "floating", label: t("floating") },
            { value: "left", label: t("left") },
            { value: "top", label: t("top") },
            { value: "none", label: t("hidden") },
          ],
        },
        showPlotValuesInLegend: {
          label: t("showValues"),
          input: "boolean",
          value: config.showPlotValuesInLegend,
        },
      },
    },
    yAxis: {
      label: t("yAxis"),
      defaultExpansionState: "collapsed",
      fields: {
        yAxisLabel: {
          label: t("axisLabel"),
          input: "string",
          value: config.yAxisLabel,
        },
        showYAxisLabels: {
          label: t("showLabels"),
          input: "boolean",
          value: config.showYAxisLabels,
        },
        minYValue: {
          label: t("min"),
          input: "number",
          value: config.minYValue != undefined ? Number(config.minYValue) : undefined,
          placeholder: "auto",
        },
        maxYValue: {
          label: t("max"),
          input: "number",
          error: maxYError,
          value: config.maxYValue != undefined ? Number(config.maxYValue) : undefined,
          placeholder: "auto",
        },
      },
    },
    xAxis: {
      label: t("xAxis"),
      defaultExpansionState: "collapsed",
      fields: {
        xAxisLabel: {
          label: t("axisLabel"),
          input: "string",
          value: config.xAxisLabel,
        },
        xAxisVal: {
          label: t("value"),
          input: "select",
          value: config.xAxisVal,
          options: [
            { label: t("timestamp"), value: "timestamp" },
            { label: t("index"), value: "index" },
            { label: t("currentPath"), value: "currentCustom" },
            { label: t("accumulatedPath"), value: "custom" },
          ],
        },
        xAxisPath:
          config.xAxisVal === "currentCustom" || config.xAxisVal === "custom"
            ? {
                label: t("messagePath"),
                input: "messagepath",
                value: config.xAxisPath?.value ?? "",
                validTypes: PLOTABLE_ROS_TYPES,
              }
            : undefined,

        showXAxisLabels: {
          label: t("showLabels"),
          input: "boolean",
          value: config.showXAxisLabels,
        },
        timeWindowMode: isTimestampXAxis
          ? {
              label: t("timeWindow"),
              input: "select",
              value: timeWindowMode,
              options: [
                { label: t("fixed"), value: "fixed" },
                { label: t("sliding"), value: "sliding" },
              ],
            }
          : undefined,
        minXValue: isSlidingWindow
          ? undefined
          : {
              label: t("min"),
              input: "number",
              value: _.isNumber(config.minXValue) ? config.minXValue : undefined,
              placeholder: "auto",
            },
        maxXValue: isSlidingWindow
          ? undefined
          : {
              label: t("max"),
              input: "number",
              error: maxXError,
              value: _.isNumber(config.maxXValue) ? config.maxXValue : undefined,
              placeholder: "auto",
            },
        followingViewWidth: isSlidingWindow
          ? {
              label: t("windowSize"),
              input: "number",
              min: 0,
              placeholder: String(DEFAULT_SLIDING_WINDOW_SECONDS),
              error: windowSizeError,
              value: config.followingViewWidth,
            }
          : undefined,
        playheadPosition: isSlidingWindow
          ? {
              label: t("playheadPosition"),
              input: "toggle",
              value: config.playheadPosition ?? DEFAULT_PLAYHEAD_POSITION,
              options: [
                { label: t("center"), value: "center" },
                { label: t("right"), value: "right" },
              ],
            }
          : undefined,
      },
    },
    paths: makeRootSeriesNode({ paths: config.paths, t }),
  };
}
