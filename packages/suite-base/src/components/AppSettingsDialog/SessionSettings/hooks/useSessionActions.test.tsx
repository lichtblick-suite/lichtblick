/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { act, renderHook } from "@testing-library/react";

import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import StudioToastProvider from "@lichtblick/suite-base/components/StudioToastProvider";
import PlayerSelectionContext, {
  PlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { initI18n } from "@lichtblick/suite-base/i18n";
import { PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import * as sessionTransfer from "@lichtblick/suite-base/util/sessionTransfer";

import { useSessionActions } from "./useSessionActions";

function createWrapper(selectionOverrides: Partial<PlayerSelection>) {
  const selectionValue: PlayerSelection = {
    selectSource: jest.fn(),
    selectRecent: jest.fn(),
    clearSource: jest.fn(),
    availableSources: [],
    recentSources: [],
    ...selectionOverrides,
  };
  const Wrapper = ({ children }: React.PropsWithChildren): React.JSX.Element => (
    <MultiProvider
      providers={[
        /* eslint-disable react/jsx-key */
        <WorkspaceContextProvider />,
        <StudioToastProvider />,
        <PlayerSelectionContext.Provider value={selectionValue} />,
        /* eslint-enable react/jsx-key */
      ]}
    >
      {children}
    </MultiProvider>
  );
  return { Wrapper, selectionValue };
}

describe("useSessionActions", () => {
  beforeAll(async () => {
    await initI18n();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("removes selected local files or clears session when all files are removed", () => {
    // Given
    const fileA = new File(["a"], "a.mcap");
    const fileB = new File(["b"], "b.mcap");
    const sourceFiles: PlayerSourceFile[] = [
      { id: "file-0", name: "a.mcap", status: "ready" },
      { id: "file-1", name: "b.mcap", status: "ready" },
    ];
    const { Wrapper, selectionValue } = createWrapper({
      selectedSource: {
        id: "mcap-local-file",
        type: "file",
        displayName: "MCAP",
        initialize: jest.fn(),
      },
      selectedSourceArgs: { type: "file", files: [fileA, fileB] },
    });

    const { result } = renderHook(() => useSessionActions(sourceFiles), { wrapper: Wrapper });

    // When: remove one file
    act(() => {
      result.current.removeFileIds(new Set(["file-0"]));
    });
    expect(selectionValue.selectSource).toHaveBeenCalledWith("mcap-local-file", {
      type: "file",
      files: [fileB],
    });

    // When: remove all files
    act(() => {
      result.current.removeFileIds(new Set(["file-0", "file-1"]));
    });
    expect(selectionValue.clearSource).toHaveBeenCalledTimes(1);
  });

  it("removes selected remote URLs and transfers selected local files to a new tab", () => {
    // Given: remote URL session
    const sourceFiles: PlayerSourceFile[] = [
      { id: "url-0", name: "a.mcap", location: "https://example.com/a.mcap", status: "ready" },
      { id: "url-1", name: "b.mcap", location: "https://example.com/b.mcap", status: "ready" },
    ];
    const { Wrapper, selectionValue } = createWrapper({
      selectedSource: {
        id: "remote-file",
        type: "connection",
        displayName: "Remote file",
        initialize: jest.fn(),
      },
      selectedSourceArgs: {
        type: "connection",
        params: { url: "https://example.com/a.mcap,https://example.com/b.mcap" },
      },
    });
    const { result } = renderHook(() => useSessionActions(sourceFiles), { wrapper: Wrapper });

    // When: remove url-0
    act(() => {
      result.current.removeFileIds(new Set(["url-0"]));
    });
    expect(selectionValue.selectSource).toHaveBeenCalledWith("remote-file", {
      type: "connection",
      params: { url: "https://example.com/b.mcap" },
      sourceMetadata: undefined,
    });

    // Given: local file session opening subset in new tab
    const transferSpy = jest.spyOn(sessionTransfer, "openLocalFilesInNewTab").mockReturnValue(true);
    const fileA = new File(["a"], "a.mcap");
    const fileB = new File(["b"], "b.mcap");
    const localFiles: PlayerSourceFile[] = [
      { id: "file-0", name: "a.mcap", status: "ready" },
      { id: "file-1", name: "b.mcap", status: "ready" },
    ];
    const local = createWrapper({
      selectedSource: {
        id: "mcap-local-file",
        type: "file",
        displayName: "MCAP",
        initialize: jest.fn(),
      },
      selectedSourceArgs: { type: "file", files: [fileA, fileB] },
    });
    const localHook = renderHook(() => useSessionActions(localFiles), { wrapper: local.Wrapper });

    // When
    act(() => {
      localHook.result.current.openAsNewSession(new Set(["file-1"]));
    });

    // Then
    expect(transferSpy).toHaveBeenCalledWith("mcap-local-file", [fileB]);
  });
});
