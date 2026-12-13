/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";
import { createStore } from "zustand";

import MockMessagePipelineProvider, {
  MockMessagePipelineProps,
} from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import StudioToastProvider from "@lichtblick/suite-base/components/StudioToastProvider";
import AppConfigurationContext from "@lichtblick/suite-base/context/AppConfigurationContext";
import {
  ExtensionCatalog,
  ExtensionCatalogContext,
  RegisteredSessionSection,
} from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import PlayerSelectionContext, {
  PlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { initI18n } from "@lichtblick/suite-base/i18n";
import { PlayerPresence, PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";
import { makeMockAppConfiguration } from "@lichtblick/suite-base/util/makeMockAppConfiguration";

import { SessionSettings } from "./index";

function renderSessionSettings(
  props: MockMessagePipelineProps = {},
  playerSelection?: Partial<PlayerSelection>,
  sessionSections?: RegisteredSessionSection[],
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
  const catalogStore = sessionSections
    ? createStore<ExtensionCatalog>(
        () =>
          ({
            installedSessionSections: sessionSections,
          }) as unknown as ExtensionCatalog,
      )
    : undefined;
  const providers = [
    /* eslint-disable react/jsx-key */
    <WorkspaceContextProvider />,
    <AppConfigurationContext.Provider value={appConfiguration} />,
    <StudioToastProvider />,
    <PlayerSelectionContext.Provider value={selectionValue} />,
    ...(catalogStore ? [<ExtensionCatalogContext.Provider value={catalogStore} />] : []),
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

    // Then: list stays unlocked by default, and toggling "In timeline range (0)" shows empty range message
    fireEvent.click(screen.getByText("In timeline range (0)"));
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

    // When: user selects all visible files and clicks "Open as new session" while mcap-bundle is in URL
    window.history.replaceState(undefined, "", "/?mcap-bundle=bundle-999");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all visible files" }));
    expect(screen.getByTestId("session-selection-bar").textContent).toContain("2 selected");
    fireEvent.click(screen.getByText("Open as new session"));

    // Then: opens deep-link URL in new tab without stale mcap-bundle param
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining("ds=remote-file"),
      "_blank",
      "noopener",
    );
    expect(openSpy.mock.calls[0]?.[0]).toContain("a.mcap");
    expect(openSpy.mock.calls[0]?.[0]).toContain("b.mcap");
    expect(openSpy.mock.calls[0]?.[0]).not.toContain("mcap-bundle=");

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
    expect(writeText.mock.calls[0]?.[0]).not.toContain("mcap-bundle=");
    expect(await screen.findByText("Copied session link to clipboard (2)")).toBeTruthy();

    // When: user clicks Reload and Close
    fireEvent.click(screen.getByLabelText("Reload session"));
    expect(selectSource).toHaveBeenCalledWith("remote-file", selectedSourceArgs);

    fireEvent.click(screen.getByText("Close"));
    expect(clearSource).toHaveBeenCalledTimes(1);

    openSpy.mockRestore();
  });

  it("renders merged timeline, virtualized rows, search, status chips, and zoom buttons for >40 files", () => {
    // Given: jsdom scroll container height so @tanstack/react-virtual renders visible rows
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetHeight",
    );
    const originalClientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      value: 300,
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 300,
    });
    const rectSpy = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 500,
      height: 300,
      top: 0,
      left: 0,
      bottom: 300,
      right: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const sourceFiles: PlayerSourceFile[] = [];
    for (let i = 0; i < 45; i++) {
      const status = i === 0 ? "error" : i === 1 ? "loading" : "ready";
      // Create an overlap on i===2 and a gap before i===20
      const startSec = i === 2 ? 15 : i >= 20 ? i * 10 + 40 : i * 10;
      sourceFiles.push({
        id: `url-${i}`,
        name: `chunk_${String(i).padStart(3, "0")}.mcap`,
        location: `https://example.com/chunk_${String(i).padStart(3, "0")}.mcap`,
        sizeBytes: 1_000_000,
        startTime: { sec: startSec, nsec: 0 },
        endTime: { sec: startSec + 10, nsec: 0 },
        format: "MCAP",
        status,
        errorMessage: status === "error" ? "HTTP 503" : undefined,
      });
    }
    const selectSource = jest.fn();
    renderSessionSettings(
      {
        name: "45 files",
        fileCount: 45,
        sourceFiles,
        presence: PlayerPresence.PRESENT,
        startTime: { sec: 0, nsec: 0 },
        endTime: { sec: 500, nsec: 0 },
        seekPlayback: jest.fn(),
        alerts: [{ severity: "error", message: "HTTP 503" }],
      },
      {
        selectSource,
        selectedSource: {
          id: "remote-file",
          type: "connection",
          displayName: "Remote file",
          initialize: jest.fn(),
        },
        selectedSourceArgs: {
          type: "connection",
          params: { url: sourceFiles.map((f) => f.location).join(",") },
        },
      },
    );

    // Then: virtualized rows, search input, status chips, and merged timeline render
    expect(screen.getByText("HTTP 503")).toBeTruthy();
    expect(screen.getByText("Errors (1)")).toBeTruthy();
    expect(screen.getByText("Loading (1)")).toBeTruthy();
    expect(screen.getByText("Ready (43)")).toBeTruthy();

    // When: filter by Errors, Loading, Ready, All, and search query
    fireEvent.click(screen.getByText("Errors (1)"));
    expect(screen.getByText("Showing 1 of 45")).toBeTruthy();
    fireEvent.click(screen.getByText("Loading (1)"));
    expect(screen.getByText("Showing 1 of 45")).toBeTruthy();
    fireEvent.click(screen.getByText("Ready (43)"));
    expect(screen.getByText("Showing 43 of 45")).toBeTruthy();
    fireEvent.click(screen.getByText("All (45)"));

    const searchInput = screen.getByPlaceholderText("Filter files…");
    fireEvent.change(searchInput, { target: { value: "chunk_000" } });
    expect(screen.getByText("Showing 1 of 45")).toBeTruthy();

    // Open file details modal via row click and keyboard Enter
    fireEvent.click(screen.getByText("chunk_000.mcap"));
    expect(screen.getByTestId("session-file-details-dialog")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Close").at(-1)!);

    const firstRow = screen.getByText("chunk_000.mcap").closest("[role='button']")!;
    fireEvent.keyDown(firstRow, { key: "Enter" });
    expect(screen.getByTestId("session-file-details-dialog")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Close").at(-1)!);

    // Select multiple contiguous files in >40-file merged mode, zoom to selection, then remove
    fireEvent.click(screen.getByRole("checkbox", { name: "Select chunk_000.mcap" }));
    fireEvent.change(searchInput, { target: { value: "chunk_001" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select chunk_001.mcap" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom to selection" }));
    fireEvent.click(screen.getByText("Remove"));
    expect(selectSource).toHaveBeenCalled();

    // Zoom in and zoom out buttons
    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));

    rectSpy.mockRestore();
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
    }
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, "clientHeight", originalClientHeight);
    }
  });

  it("mounts registered .foxe session sections and isolates throwing extensions", () => {
    // Given
    const cleanup = jest.fn();
    const selectSource = jest.fn();
    const sections: RegisteredSessionSection[] = [
      {
        extensionId: "corp.fleet",
        extensionName: "corp.fleet",
        registration: {
          id: "fleet-card",
          slot: "content",
          initSection: (ctx) => {
            const btn = document.createElement("button");
            btn.textContent = `Fleet (${ctx.sourceFiles.length}, ${ctx.colorScheme})`;
            btn.onclick = () => {
              ctx.openSession({ urls: ["https://internal.example/run.mcap"] });
            };
            ctx.element.appendChild(btn);
            return cleanup;
          },
        },
      },
      {
        extensionId: "corp.broken",
        extensionName: "corp.broken",
        registration: {
          id: "broken-card",
          slot: "summary",
          initSection: () => {
            throw new Error("boom");
          },
        },
      },
    ];

    // When
    const { unmount } = renderSessionSettings(
      {
        name: "a.mcap",
        fileCount: 1,
        sourceFiles: [{ id: "file-0", name: "a.mcap", format: "MCAP", status: "ready" }],
        presence: PlayerPresence.PRESENT,
        seekPlayback: jest.fn(),
      },
      { selectSource },
      sections,
    );

    // Then: healthy extension mounts & works while throwing extension is isolated by ErrorBoundary
    const extBtn = screen.getByText("Fleet (1, dark)");
    fireEvent.click(extBtn);
    expect(selectSource).toHaveBeenCalledWith("remote-file", {
      type: "connection",
      params: { url: "https://internal.example/run.mcap" },
    });
    expect(screen.getByTestId("session-settings")).toBeTruthy();

    // Cleanup runs on unmount
    unmount();
    expect(cleanup).toHaveBeenCalledTimes(1);
    (console.error as jest.Mock).mockClear();
  });
});
