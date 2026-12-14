/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { render, screen } from "@testing-library/react";

import MockMessagePipelineProvider, {
  MockMessagePipelineProps,
} from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import AppConfigurationContext from "@lichtblick/suite-base/context/AppConfigurationContext";
import { initI18n } from "@lichtblick/suite-base/i18n";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";
import { makeMockAppConfiguration } from "@lichtblick/suite-base/util/makeMockAppConfiguration";

import { DataSource } from "./DataSource";
import DataSourceBuilder from "./builders/DataSourceBuilder";

function renderDataSource(props: MockMessagePipelineProps = {}) {
  const appConfiguration = makeMockAppConfiguration();
  const providers = [
    /* eslint-disable react/jsx-key */
    <WorkspaceContextProvider />,
    <AppConfigurationContext.Provider value={appConfiguration} />,
    <MockMessagePipelineProvider {...props} />,
    <ThemeProvider isDark />,
    /* eslint-enable react/jsx-key */
  ];
  return render(
    <MultiProvider providers={providers}>
      <DataSource />
    </MultiProvider>,
  );
}

describe("<DataSource />", () => {
  beforeAll(async () => {
    await initI18n();
  });

  it("renders a file count badge when multiple files are opened", () => {
    // Given
    const props = DataSourceBuilder.messagePipelineProps({
      name: "first.mcap, second.mcap, third.mcap",
      fileCount: 3,
      presence: PlayerPresence.PRESENT,
    });

    // When
    renderDataSource(props);

    // Then
    const badge = screen.getByTestId("app-bar-file-count");
    expect(badge.textContent).toBe("3 files");
  });

  it("does not render a file count badge when only one file is opened", () => {
    // Given
    const props = DataSourceBuilder.messagePipelineProps({
      name: "single.mcap",
      fileCount: 1,
      presence: PlayerPresence.PRESENT,
    });

    // When
    renderDataSource(props);

    // Then
    expect(screen.queryByTestId("app-bar-file-count")).toBeNull();
  });

  it("does not render a file count badge when fileCount is undefined", () => {
    // Given
    const props = DataSourceBuilder.messagePipelineProps({
      name: "ws://localhost:8765",
      fileCount: undefined,
      presence: PlayerPresence.PRESENT,
    });

    // When
    renderDataSource(props);

    // Then
    expect(screen.queryByTestId("app-bar-file-count")).toBeNull();
  });

  it("does not render a file count badge when no data source is present", () => {
    // Given
    const props = DataSourceBuilder.messagePipelineProps({
      fileCount: 3,
      presence: PlayerPresence.NOT_PRESENT,
    });

    // When
    renderDataSource(props);

    // Then
    expect(screen.queryByTestId("app-bar-file-count")).toBeNull();
  });
});
