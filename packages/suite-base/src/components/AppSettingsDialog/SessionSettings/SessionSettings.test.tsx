/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";

import MockMessagePipelineProvider, {
  MockMessagePipelineProps,
} from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import StudioToastProvider from "@lichtblick/suite-base/components/StudioToastProvider";
import AppConfigurationContext from "@lichtblick/suite-base/context/AppConfigurationContext";
import PlayerSelectionContext, {
  PlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { initI18n } from "@lichtblick/suite-base/i18n";
import { PlayerPresence, PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";
import { makeMockAppConfiguration } from "@lichtblick/suite-base/util/makeMockAppConfiguration";

import { SessionSettings } from "./SessionSettings";

function renderSessionSettings(
  props: MockMessagePipelineProps = {},
  playerSelection?: Partial<PlayerSelection>,
) {
  const appConfiguration = makeMockAppConfiguration();
  const selectionValue: PlayerSelection = {
    selectSource: jest.fn(),
    selectRecent: jest.fn(),
    clearSource: jest.fn(),
    availableSources: [],
    recentSources: [],
    ...playerSelection,
  };
  const providers = [
    /* eslint-disable react/jsx-key */
    <WorkspaceContextProvider />,
    <AppConfigurationContext.Provider value={appConfiguration} />,
    <StudioToastProvider />,
    <PlayerSelectionContext.Provider value={selectionValue} />,
    <MockMessagePipelineProvider {...props} />,
    <ThemeProvider isDark />,
    /* eslint-enable react/jsx-key */
  ];
  return {
    selectionValue,
    ...render(
      <MultiProvider providers={providers}>
        <SessionSettings />
      </MultiProvider>,
    ),
  };
}

describe("<SessionSettings />", () => {
  beforeAll(async () => {
    await initI18n();
  });

  it("renders empty state when no data source is active", () => {
    // Given / When
    renderSessionSettings({ presence: PlayerPresence.NOT_PRESENT });

    // Then
    expect(screen.getByTestId("session-empty-state")).toBeTruthy();
    expect(screen.getByText("No active session")).toBeTruthy();
  });

  it("renders summary without timeline or file list for live connections", () => {
    // Given / When
    renderSessionSettings({
      name: "ws://localhost:8765",
      presence: PlayerPresence.PRESENT,
      profile: "ros2",
      topics: [{ name: "/odom", schemaName: "nav_msgs/Odometry" }],
    });

    // Then
    expect(screen.getByTestId("session-settings")).toBeTruthy();
    expect(screen.getByText("ws://localhost:8765")).toBeTruthy();
    expect(screen.queryByTestId("session-timeline-coverage")).toBeNull();
  });

  it("renders timeline coverage and shows explicit no-data message when zoomed into a gap", () => {
    // Given
    const sourceFiles: PlayerSourceFile[] = [
      {
        id: "file-0",
        name: "first.mcap",
        sizeBytes: 2_000_000,
        startTime: { sec: 3600, nsec: 0 }, // 01:00:00
        endTime: { sec: 3660, nsec: 0 }, // 01:01:00
        format: "MCAP",
        status: "ready",
      },
      {
        id: "file-1",
        name: "second.mcap",
        sizeBytes: 3_000_000,
        startTime: { sec: 3780, nsec: 0 }, // 01:03:00 (2-min gap)
        endTime: { sec: 3840, nsec: 0 }, // 01:04:00
        format: "MCAP",
        status: "ready",
      },
    ];

    renderSessionSettings({
      name: "first.mcap, second.mcap",
      fileCount: 2,
      sourceFiles,
      presence: PlayerPresence.PRESENT,
      startTime: { sec: 3600, nsec: 0 },
      endTime: { sec: 3840, nsec: 0 },
      seekPlayback: jest.fn(),
    });

    // Then: timeline is rendered with gap indicator
    expect(screen.getByTestId("session-timeline-coverage")).toBeTruthy();
    expect(screen.getByText("5 MB")).toBeTruthy();

    // When: user edits From/To inputs to zoom inside the 01:01:00..01:03:00 gap
    const startInput = screen.getByLabelText("Zoom start time");
    const endInput = screen.getByLabelText("Zoom end time");
    fireEvent.change(startInput, { target: { value: "01:01:30" } });
    fireEvent.change(endInput, { target: { value: "01:02:30" } });
    fireEvent.keyDown(endInput, { key: "Enter" });

    // Then: explicit no-data range message appears
    expect(screen.getByTestId("session-empty-range").textContent).toContain(
      "No data in range 01:01:30 → 01:02:30",
    );
  });

  it("opens selected remote files in a new browser tab and supports reload/close", async () => {
    // Given
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => ReactNull);
    const selectSource = jest.fn();
    const clearSource = jest.fn();
    const sourceFiles: PlayerSourceFile[] = [
      {
        id: "url-0",
        name: "a.mcap",
        location: "https://example.com/a.mcap",
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 10, nsec: 0 },
        format: "MCAP",
        status: "ready",
      },
      {
        id: "url-1",
        name: "b.mcap",
        location: "https://example.com/b.mcap",
        startTime: { sec: 10, nsec: 0 },
        endTime: { sec: 20, nsec: 0 },
        format: "MCAP",
        status: "ready",
      },
    ];
    const selectedSourceArgs = {
      type: "connection" as const,
      params: { url: "https://example.com/a.mcap,https://example.com/b.mcap" },
    };

    renderSessionSettings(
      {
        name: "https://example.com/a.mcap,https://example.com/b.mcap",
        fileCount: 2,
        sourceFiles,
        presence: PlayerPresence.PRESENT,
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 20, nsec: 0 },
        seekPlayback: jest.fn(),
      },
      {
        selectSource,
        clearSource,
        selectedSource: {
          id: "remote-file",
          type: "connection",
          displayName: "Remote file",
          initialize: jest.fn(),
        },
        selectedSourceArgs,
      },
    );

    // When: user selects all visible files and clicks "Open as new session"
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible files" }));
    expect(screen.getByTestId("session-selection-bar").textContent).toContain("2 selected");
    fireEvent.click(screen.getByText("Open as new session"));

    // Then: opens deep-link URL in new tab
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining("ds=remote-file"),
      "_blank",
      "noopener",
    );
    expect(openSpy.mock.calls[0]?.[0]).toContain("a.mcap");
    expect(openSpy.mock.calls[0]?.[0]).toContain("b.mcap");

    // When: user clicks "Copy session link"
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    fireEvent.click(screen.getByText("Copy session link"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("ds=remote-file"));
    expect(writeText.mock.calls[0]?.[0]).toContain("a.mcap");
    expect(writeText.mock.calls[0]?.[0]).toContain("b.mcap");
    expect(await screen.findByText("Copied session link to clipboard (2)")).toBeTruthy();

    // When: user clicks Reload and Close
    fireEvent.click(screen.getByLabelText("Reload session"));
    expect(selectSource).toHaveBeenCalledWith("remote-file", selectedSourceArgs);

    fireEvent.click(screen.getByText("Close"));
    expect(clearSource).toHaveBeenCalledTimes(1);

    openSpy.mockRestore();
  });
});
