// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";

import { SettingsTreeAction } from "@lichtblick/suite";
import { usePanelSettingsTreeUpdate } from "@lichtblick/suite-base/providers/PanelStateContextProvider";
import { TabPanelConfig } from "@lichtblick/suite-base/types/layouts";
import { SaveConfig } from "@lichtblick/suite-base/types/panels";

export function useTabPanelSettings(
  config: TabPanelConfig,
  saveConfig: SaveConfig<TabPanelConfig>,
): void {
  const { t } = useTranslation("tabPanel");
  const updatePanelSettingsTree = usePanelSettingsTreeUpdate();
  const keepTabsMounted = config.keepTabsMounted ?? false;

  const actionHandler = useCallback(
    (action: SettingsTreeAction) => {
      if (action.action !== "update") {
        return;
      }
      const { path, input, value } = action.payload;
      if (path[0] === "general" && path[1] === "keepTabsMounted" && input === "boolean") {
        saveConfig({ keepTabsMounted: value === true });
      }
    },
    [saveConfig],
  );

  useEffect(() => {
    updatePanelSettingsTree({
      actionHandler,
      nodes: {
        general: {
          label: t("general"),
          fields: {
            keepTabsMounted: {
              label: t("keepTabsMounted"),
              help: t("keepTabsMountedHelp"),
              input: "boolean",
              value: keepTabsMounted,
            },
          },
        },
      },
    });
  }, [actionHandler, keepTabsMounted, t, updatePanelSettingsTree]);
}
