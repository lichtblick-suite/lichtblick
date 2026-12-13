/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { act, render } from "@testing-library/react";

import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import StudioToastProvider from "@lichtblick/suite-base/components/StudioToastProvider";
import {
  IDataSourceFactory,
  PlayerSelection,
  usePlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { UserScriptStateProvider } from "@lichtblick/suite-base/context/UserScriptStateContext";
import { Player } from "@lichtblick/suite-base/players/types";
import MockCurrentLayoutProvider from "@lichtblick/suite-base/providers/CurrentLayoutProvider/MockCurrentLayoutProvider";
import * as sessionTransfer from "@lichtblick/suite-base/util/sessionTransfer";

import PlayerManager from "./PlayerManager";

jest.mock("@lichtblick/suite-base/components/MessagePipeline", () => ({
  MessagePipelineProvider: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

jest.mock("@lichtblick/suite-base/hooks/useIndexedDbRecents", () => ({
  __esModule: true,
  default: () => ({ recents: [], addRecent: jest.fn() }),
}));

jest.mock("@lichtblick/suite-base/players/UserScriptPlayer", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    setGlobalVariables: jest.fn(),
    setUserScripts: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
  })),
}));

function makeMockPlayer(): Player {
  return {
    setListener: jest.fn(),
    close: jest.fn(),
    setSubscriptions: jest.fn(),
    setPublishers: jest.fn(),
    setParameter: jest.fn(),
    publish: jest.fn(),
    callService: jest.fn(),
    setGlobalVariables: jest.fn(),
    getBatchIterator: jest.fn(),
  };
}

function renderPlayerManager(playerSources: readonly IDataSourceFactory[]) {
  let latestSelection: PlayerSelection | undefined;
  function Consumer(): ReactNull {
    latestSelection = usePlayerSelection();
    return ReactNull;
  }

  const view = render(
    <MultiProvider
      providers={[
        /* eslint-disable react/jsx-key */
        <StudioToastProvider />,
        <MockCurrentLayoutProvider />,
        <UserScriptStateProvider />,
        /* eslint-enable react/jsx-key */
      ]}
    >
      <PlayerManager playerSources={playerSources}>
        <Consumer />
      </PlayerManager>
    </MultiProvider>,
  );

  return {
    ...view,
    getSelection: () => latestSelection!,
  };
}

describe("<PlayerManager />", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("tracks selectedSourceArgs across connection, local files, sample, error, and clearSource", async () => {
    // Given
    const remoteSource: IDataSourceFactory = {
      id: "remote-file",
      type: "connection",
      displayName: "Remote",
      initialize: jest.fn().mockImplementation(() => makeMockPlayer()),
    };
    const localSource: IDataSourceFactory = {
      id: "mcap-local-file",
      type: "file",
      displayName: "MCAP",
      supportsMultiFile: true,
      initialize: jest.fn().mockImplementation(() => makeMockPlayer()),
    };
    const sampleSource: IDataSourceFactory = {
      id: "sample",
      type: "sample",
      displayName: "Sample",
      initialize: jest.fn().mockImplementation(() => makeMockPlayer()),
    };
    const throwingSource: IDataSourceFactory = {
      id: "broken",
      type: "connection",
      displayName: "Broken",
      initialize: jest.fn().mockImplementation(() => {
        throw new Error("init failed");
      }),
    };

    const { getSelection } = renderPlayerManager([
      remoteSource,
      localSource,
      sampleSource,
      throwingSource,
    ]);

    // When: select remote connection
    await act(async () => {
      getSelection().selectSource("remote-file", {
        type: "connection",
        params: { url: "https://example.com/a.mcap" },
      });
    });
    expect(getSelection().selectedSource?.id).toBe("remote-file");
    expect(getSelection().selectedSourceArgs).toEqual({
      type: "connection",
      params: { url: "https://example.com/a.mcap" },
    });

    // When: select local files
    const fileA = new File(["a"], "a.mcap");
    const fileB = new File(["b"], "b.mcap");
    await act(async () => {
      getSelection().selectSource("mcap-local-file", { type: "file", files: [fileA, fileB] });
    });
    expect(getSelection().selectedSourceArgs).toEqual({ type: "file", files: [fileA, fileB] });

    // When: select sample source (clears stale selectedSourceArgs)
    await act(async () => {
      getSelection().selectSource("sample");
    });
    expect(getSelection().selectedSource?.id).toBe("sample");
    expect(getSelection().selectedSourceArgs).toBeUndefined();

    // When: select without args or with throwing initializer
    await act(async () => {
      getSelection().selectSource("remote-file");
    });
    expect(getSelection().selectedSource).toBeUndefined();
    expect(getSelection().selectedSourceArgs).toBeUndefined();

    await act(async () => {
      getSelection().selectSource("broken", { type: "connection", params: { url: "x" } });
    });
    expect(getSelection().selectedSourceArgs).toBeUndefined();

    // When: clearSource is called with mcap-bundle in URL
    window.history.replaceState(undefined, "", "/?mcap-bundle=bundle-xyz&ds=remote-file");
    await act(async () => {
      getSelection().selectSource("mcap-local-file", { type: "file", files: [fileA] });
    });
    act(() => {
      getSelection().clearSource?.();
    });
    expect(getSelection().selectedSource).toBeUndefined();
    expect(getSelection().selectedSourceArgs).toBeUndefined();
    expect(window.location.href).not.toContain("mcap-bundle=");
    expect(window.location.href).not.toContain("ds=");
  });

  it("handles file handles, invalidates stale async handles on clearSource, and accepts transferred files", async () => {
    // Given
    let receiveCallback: ((sourceId: string, files: File[]) => void) | undefined;
    jest.spyOn(sessionTransfer, "receiveTransferredSessionFiles").mockImplementation((cb) => {
      receiveCallback = cb;
      return jest.fn();
    });

    const localSource: IDataSourceFactory = {
      id: "mcap-local-file",
      type: "file",
      displayName: "MCAP",
      supportsMultiFile: true,
      initialize: jest.fn().mockImplementation(() => makeMockPlayer()),
    };
    const { getSelection } = renderPlayerManager([localSource]);

    // When: transferred files arrive from BroadcastChannel handoff
    const transferredFile = new File(["t"], "transferred.mcap");
    await act(async () => {
      receiveCallback?.("mcap-local-file", [transferredFile]);
    });
    expect(getSelection().selectedSourceArgs).toEqual({ type: "file", files: [transferredFile] });

    // When: file handles resolve normally
    const handledFile = new File(["h"], "handled.mcap");
    const mockHandle = {
      name: "handled.mcap",
      queryPermission: jest.fn().mockResolvedValue("granted"),
      getFile: jest.fn().mockResolvedValue(handledFile),
    } as unknown as FileSystemFileHandle;

    await act(async () => {
      getSelection().selectSource("mcap-local-file", { type: "file", handles: [mockHandle] });
    });
    expect(getSelection().selectedSourceArgs).toEqual({
      type: "file",
      files: [handledFile],
      handles: [mockHandle],
    });

    // When: clearSource runs while handle.getFile() is still pending
    let resolveFile!: (f: File) => void;
    const pendingHandle = {
      name: "pending.mcap",
      queryPermission: jest.fn().mockResolvedValue("granted"),
      getFile: jest.fn().mockImplementation(
        async () =>
          await new Promise<File>((resolve) => {
            resolveFile = resolve;
          }),
      ),
    } as unknown as FileSystemFileHandle;

    await act(async () => {
      getSelection().selectSource("mcap-local-file", { type: "file", handles: [pendingHandle] });
    });
    act(() => {
      getSelection().clearSource?.();
    });
    await act(async () => {
      resolveFile(new File(["late"], "late.mcap"));
    });

    // Then: late async resolution does not restore stale selection
    expect(getSelection().selectedSource).toBeUndefined();
    expect(getSelection().selectedSourceArgs).toBeUndefined();
  });
});
