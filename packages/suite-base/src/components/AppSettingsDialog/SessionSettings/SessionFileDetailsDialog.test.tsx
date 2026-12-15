/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";
import { createStore } from "zustand";

import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import {
  ExtensionCatalog,
  ExtensionCatalogContext,
  RegisteredSessionSection,
} from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import { initI18n } from "@lichtblick/suite-base/i18n";
import { PlayerPresence, PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";

import { SessionFileDetailsDialog } from "./SessionFileDetailsDialog";
import { NormalizedSourceFile } from "./utils/computeTimelineCoverage";

describe("<SessionFileDetailsDialog />", () => {
  beforeAll(async () => {
    await initI18n();
  });

  it("renders MCAP stats, metadata records, fileDetails extension slot, and open action", () => {
    // Given
    const file: PlayerSourceFile = {
      id: "url-0",
      name: "segment_0016.mcap",
      location: "https://example.com/segment_0016.mcap",
      sizeBytes: 248_000_000,
      startTime: { sec: 1_751_378_673, nsec: 0 },
      endTime: { sec: 1_751_378_693, nsec: 0 },
      format: "MCAP",
      status: "ready",
      mcapInfo: {
        profile: "ros2",
        library: "libmcap 1.3.1",
        messageCount: 184_920,
        topicCount: 408,
        chunkCount: 64,
        schemaCount: 142,
        attachmentCount: 2,
        metadataCount: 1,
        compressions: ["zstd"],
      },
      metadata: [{ name: "recording_info", metadata: { hostname: "ecu-logger-02" } }],
    };
    const item: NormalizedSourceFile = {
      file,
      normStart: 0,
      normEnd: 1,
      startLabel: "14:04:33.000",
      endLabel: "14:04:53.000",
      durationLabel: "20s",
    };
    const sections: RegisteredSessionSection[] = [
      {
        extensionId: "corp.fleet",
        extensionName: "corp.fleet",
        registration: {
          id: "vin-card",
          slot: "fileDetails",
          initSection: (ctx) => {
            const div = document.createElement("div");
            div.textContent = `Selected: ${ctx.selectedFile?.name}`;
            ctx.element.appendChild(div);
          },
        },
      },
    ];
    const catalogStore = createStore<ExtensionCatalog>(
      () =>
        ({
          installedSessionSections: sections,
        }) as unknown as ExtensionCatalog,
    );
    const onClose = jest.fn();
    const onOpenInNewTab = jest.fn();

    // When
    render(
      <MultiProvider
        providers={[
          /* eslint-disable react/jsx-key */
          <ExtensionCatalogContext.Provider value={catalogStore} />,
          <ThemeProvider isDark />,
          /* eslint-enable react/jsx-key */
        ]}
      >
        <SessionFileDetailsDialog
          item={item}
          sourceFiles={[file]}
          startTime={file.startTime}
          endTime={file.endTime}
          profile="ros2"
          presence={PlayerPresence.PRESENT}
          onClose={onClose}
          onOpenInNewTab={onOpenInNewTab}
        />
      </MultiProvider>,
    );

    // Then
    expect(screen.getByTestId("session-file-details-dialog")).toBeTruthy();
    expect(screen.getByText("248 MB")).toBeTruthy();
    expect(screen.getByText("184,920")).toBeTruthy();
    expect(screen.getByText("408")).toBeTruthy();
    expect(screen.getByText("libmcap 1.3.1")).toBeTruthy();
    expect(screen.getByText("recording_info")).toBeTruthy();
    expect(screen.getByText("ecu-logger-02")).toBeTruthy();
    expect(screen.getByText("Selected: segment_0016.mcap")).toBeTruthy();

    fireEvent.click(screen.getByText("Open file in new tab"));
    expect(onOpenInNewTab).toHaveBeenCalledWith("url-0");
  });

  it("renders error alert and fallback placeholders when optional MCAP fields are absent", () => {
    // Given
    const file: PlayerSourceFile = {
      id: "file-0",
      name: "broken.mcap",
      status: "error",
      errorMessage: "Corrupt footer",
    };
    const item: NormalizedSourceFile = {
      file,
      normStart: 0,
      normEnd: 1,
      startLabel: "—",
      endLabel: "—",
      durationLabel: "—",
    };

    // When
    render(
      <ThemeProvider isDark>
        <SessionFileDetailsDialog
          item={item}
          sourceFiles={[file]}
          startTime={undefined}
          endTime={undefined}
          profile={undefined}
          presence={PlayerPresence.ERROR}
          onClose={jest.fn()}
          onOpenInNewTab={jest.fn()}
        />
      </ThemeProvider>,
    );

    // Then
    expect(screen.getByText("Corrupt footer")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);
  });
});
