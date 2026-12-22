/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { renderHook } from "@testing-library/react";

import { SettingsTreeAction } from "@lichtblick/suite";
import { usePanelSettingsTreeUpdate } from "@lichtblick/suite-base/providers/PanelStateContextProvider";
import { TabPanelConfig } from "@lichtblick/suite-base/types/layouts";

import { useTabPanelSettings } from "./useTabPanelSettings";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock("@lichtblick/suite-base/providers/PanelStateContextProvider", () => ({
  usePanelSettingsTreeUpdate: jest.fn(),
}));

type SettingsTreeUpdate = {
  actionHandler: (action: SettingsTreeAction) => void;
  nodes: Record<string, { fields?: Record<string, { value?: unknown; input: string }> }>;
};

describe("useTabPanelSettings", () => {
  const updatePanelSettingsTree = jest.fn();
  const saveConfig = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (usePanelSettingsTreeUpdate as jest.Mock).mockReturnValue(updatePanelSettingsTree);
  });

  function setup(config: Partial<TabPanelConfig> = {}): SettingsTreeUpdate {
    renderHook(() => {
      useTabPanelSettings({ activeTabIdx: 0, tabs: [], ...config }, saveConfig);
    });
    return updatePanelSettingsTree.mock.calls.at(-1)![0] as SettingsTreeUpdate;
  }

  it("Given no keepTabsMounted in config, When building the tree, Then the toggle is off", () => {
    // Given / When
    const { nodes } = setup();

    // Then
    expect(nodes.general?.fields?.keepTabsMounted).toMatchObject({
      input: "boolean",
      value: false,
    });
  });

  it("Given keepTabsMounted is on, When building the tree, Then the toggle is on", () => {
    // Given / When
    const { nodes } = setup({ keepTabsMounted: true });

    // Then
    expect(nodes.general?.fields?.keepTabsMounted?.value).toBe(true);
  });

  it("Given the settings tree, When the toggle is changed, Then the config is saved", () => {
    // Given
    const { actionHandler } = setup();

    // When
    actionHandler({
      action: "update",
      payload: { path: ["general", "keepTabsMounted"], input: "boolean", value: true },
    });

    // Then
    expect(saveConfig).toHaveBeenCalledWith({ keepTabsMounted: true });
  });

  it("Given the settings tree, When an unrelated action arrives, Then the config is not saved", () => {
    // Given
    const { actionHandler } = setup();

    // When
    actionHandler({ action: "perform-node-action", payload: { id: "x", path: ["general"] } });
    actionHandler({
      action: "update",
      payload: { path: ["general", "other"], input: "boolean", value: true },
    });

    // Then
    expect(saveConfig).not.toHaveBeenCalled();
  });
});
