// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { produce } from "immer";
import * as _ from "lodash-es";
import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";

import { SettingsTreeAction } from "@lichtblick/suite";
import { DEFAULT_PLOT_PATH } from "@lichtblick/suite-base/panels/Plot/constants";
import {
  HandleAction,
  HandleDeleteSeriesAction,
  HandleMoveSeriesAction,
  HandleUpdateAction,
} from "@lichtblick/suite-base/panels/Plot/types";
import { buildSettingsTree } from "@lichtblick/suite-base/panels/Plot/utils/buildSettingsTree";
import { getTimeWindowMode } from "@lichtblick/suite-base/panels/Plot/utils/timeWindow";
import {
  assignDefaultColorsToSeries,
  handleReorderSeriesAction,
} from "@lichtblick/suite-base/panels/utils";
import { usePanelSettingsTreeUpdate } from "@lichtblick/suite-base/providers/PanelStateContextProvider";
import { SaveConfig } from "@lichtblick/suite-base/types/panels";
import { lineColors } from "@lichtblick/suite-base/util/plotColors";

import { PlotConfig, PlotLegendDisplay } from "../utils/config";

export function handleUpdateAction({ draft, path, value }: HandleUpdateAction): void {
  if (path[0] === "paths") {
    if (draft.paths.length === 0) {
      draft.paths.push({ ...DEFAULT_PLOT_PATH });
    }

    if (path[2] === "visible") {
      _.set(draft, [...path.slice(0, 2), "enabled"], value);
    } else {
      _.set(draft, path, value);
    }
  } else if (_.isEqual(path, ["legend", "legendDisplay"])) {
    draft.legendDisplay = value as PlotLegendDisplay;
    draft.showLegend = true;
  } else if (_.isEqual(path, ["xAxis", "xAxisPath"])) {
    _.set(draft, ["xAxisPath", "value"], value);
  } else {
    // Older layouts infer the sliding mode from the window size, so pin it before the size changes;
    // otherwise clearing the size would silently switch the x-axis to the fixed mode.
    if (path[1] === "followingViewWidth") {
      draft.timeWindowMode ??= getTimeWindowMode(draft);
    }
    _.set(draft, path.slice(1), value);
  }
}

export function handleAddSeriesAction({ draft }: HandleAction): void {
  if (draft.paths.length === 0) {
    draft.paths.push({ ...DEFAULT_PLOT_PATH });
  }
  const newIndex = draft.paths.length;
  draft.paths.push({
    ...DEFAULT_PLOT_PATH,
    color: lineColors[newIndex % lineColors.length],
  });
}

export function handleDeleteSeriesAction({ draft, index }: HandleDeleteSeriesAction): void {
  draft.paths.splice(index, 1);
}

export function handleMoveSeriesAction({ draft, index, direction }: HandleMoveSeriesAction): void {
  const targetIndex = direction === "up" ? index - 1 : index + 1;

  if (targetIndex >= 0 && targetIndex < draft.paths.length) {
    [draft.paths[index], draft.paths[targetIndex]] = [
      draft.paths[targetIndex]!,
      draft.paths[index]!,
    ];
  }
}

export default function usePlotPanelSettings(
  config: PlotConfig,
  saveConfig: SaveConfig<PlotConfig>,
  focusedPath?: readonly string[],
): void {
  const updatePanelSettingsTree = usePanelSettingsTreeUpdate();
  const { t } = useTranslation("plot");

  const actionHandler = useCallback(
    ({ action, payload }: SettingsTreeAction) => {
      if (action === "update") {
        const { path, value } = payload;
        saveConfig(
          produce((draft: PlotConfig) => {
            handleUpdateAction({ draft, path, value });
          }),
        );
      } else if (action === "reorder-node") {
        const sourceIndex = Number(payload.path[1]);
        const targetIndex = Number(payload.targetPath[1]);
        saveConfig(
          produce<PlotConfig>((draft) => {
            assignDefaultColorsToSeries(draft.paths);
            handleReorderSeriesAction(draft, sourceIndex, targetIndex);
          }),
        );
      } else if (payload.id === "add-series") {
        saveConfig(
          produce<PlotConfig>((draft: PlotConfig) => {
            handleAddSeriesAction({ draft });
          }),
        );
      } else if (payload.id === "delete-series") {
        saveConfig(
          produce<PlotConfig>((draft) => {
            handleDeleteSeriesAction({ draft, index: Number(payload.path[1]) });
          }),
        );
      } else if (payload.id === "move-series-up") {
        saveConfig(
          produce<PlotConfig>((draft) => {
            handleMoveSeriesAction({ draft, index: Number(payload.path[1]), direction: "up" });
          }),
        );
      } else if (payload.id === "move-series-down") {
        saveConfig(
          produce<PlotConfig>((draft) => {
            handleMoveSeriesAction({ draft, index: Number(payload.path[1]), direction: "down" });
          }),
        );
      }
    },
    [saveConfig],
  );

  useEffect(() => {
    updatePanelSettingsTree({
      actionHandler,
      focusedPath,
      nodes: buildSettingsTree(config, t),
    });
  }, [actionHandler, config, focusedPath, updatePanelSettingsTree, t]);
}
