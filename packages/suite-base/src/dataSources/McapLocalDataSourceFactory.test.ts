// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { DataSourceFactoryInitializeArgs } from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { FILE_ACCEPT_TYPE } from "@lichtblick/suite-base/context/Workspace/constants";
import { IterablePlayer } from "@lichtblick/suite-base/players/IterablePlayer";
import { WorkerSerializedIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource";
import { expandVideoSeekBackfill } from "@lichtblick/suite-base/players/IterablePlayer/videoSeekBackfill";
import { BasicBuilder } from "@lichtblick/test-builders";

import McapLocalDataSourceFactory from "./McapLocalDataSourceFactory";

const MCAP_LOCAL_FILE_ID = "mcap-local-file";

// Worker mock to avoid real execution in tests
global.Worker = jest.fn().mockImplementation(() => ({
  postMessage: jest.fn(),
  terminate: jest.fn(),
}));

jest.mock("@lichtblick/suite-base/players/IterablePlayer", () => ({
  IterablePlayer: jest.fn(),
}));

jest.mock("@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource", () => ({
  WorkerSerializedIterableSource: jest.fn(),
}));

describe("McapLocalDataSourceFactory", () => {
  let factory: McapLocalDataSourceFactory;

  beforeEach(() => {
    factory = new McapLocalDataSourceFactory();
    jest.clearAllMocks();
  });

  function buildMcapFile(): File {
    return new File([BasicBuilder.string()], `${BasicBuilder.string()}.mcap`, {
      type: FILE_ACCEPT_TYPE,
    });
  }

  function setup({ file, files }: Pick<DataSourceFactoryInitializeArgs, "files" | "file">) {
    const args: DataSourceFactoryInitializeArgs = {
      file,
      files,
      metricsCollector: jest.fn(),
    } as unknown as DataSourceFactoryInitializeArgs;

    return {
      args,
    };
  }

  it("should create a IterablePlayer with one file", () => {
    const files = [buildMcapFile()];
    const { args } = setup({ files });

    const player = factory.initialize(args);

    expect(WorkerSerializedIterableSource).toHaveBeenCalledWith({
      initWorker: expect.any(Function),
      initArgs: { files },
    });
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector: args.metricsCollector,
      source: expect.any(Object),
      name: files[0]!.name,
      fileCount: 1,
      sourceFiles: [
        {
          id: "file-0",
          name: files[0]!.name,
          sizeBytes: files[0]!.size,
          format: "MCAP",
          status: "loading",
        },
      ],
      sourceId: MCAP_LOCAL_FILE_ID,
      readAheadDuration: { sec: 120, nsec: 0 },
      expandBackfill: expandVideoSeekBackfill,
    });
    expect(player).toBeInstanceOf(IterablePlayer);
  });

  it("should create a IterablePlayer with multiple files", () => {
    const files = [buildMcapFile(), buildMcapFile()];
    const { args } = setup({ files });

    const player = factory.initialize(args);

    expect(WorkerSerializedIterableSource).toHaveBeenCalledWith({
      initWorker: expect.any(Function),
      initArgs: { files },
    });
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector: args.metricsCollector,
      source: expect.any(Object),
      name: `${files[0]!.name}, ${files[1]!.name}`,
      fileCount: 2,
      sourceFiles: [
        {
          id: "file-0",
          name: files[0]!.name,
          sizeBytes: files[0]!.size,
          format: "MCAP",
          status: "loading",
        },
        {
          id: "file-1",
          name: files[1]!.name,
          sizeBytes: files[1]!.size,
          format: "MCAP",
          status: "loading",
        },
      ],
      sourceId: MCAP_LOCAL_FILE_ID,
      readAheadDuration: { sec: 120, nsec: 0 },
      expandBackfill: expandVideoSeekBackfill,
    });
    expect(player).toBeInstanceOf(IterablePlayer);
  });

  it("should pass configured hydration overrides into initArgs", () => {
    const files = [buildMcapFile(), buildMcapFile()];
    const { args } = setup({ files });
    factory = new McapLocalDataSourceFactory({
      maxHydratedSources: 3,
      maxHydratedBytes: 1234,
      initConcurrency: 2,
    });

    factory.initialize(args);

    expect(WorkerSerializedIterableSource).toHaveBeenCalledWith({
      initWorker: expect.any(Function),
      initArgs: {
        files,
        maxHydratedSources: 3,
        maxHydratedBytes: 1234,
        initConcurrency: 2,
      },
    });
  });

  it("should return undefined when no files are provided", () => {
    const { args } = setup({ files: undefined });

    const player = factory.initialize(args);

    expect(player).toBeUndefined();
    expect(WorkerSerializedIterableSource).not.toHaveBeenCalled();
    expect(IterablePlayer).not.toHaveBeenCalled();
  });

  it("should handle one file", () => {
    const file = buildMcapFile();
    const { args } = setup({ file });

    const player = factory.initialize(args);

    expect(WorkerSerializedIterableSource).toHaveBeenCalledWith({
      initWorker: expect.any(Function),
      initArgs: { files: [file] },
    });
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector: args.metricsCollector,
      source: expect.any(Object),
      name: file.name,
      fileCount: 1,
      sourceFiles: [
        {
          id: "file-0",
          name: file.name,
          sizeBytes: file.size,
          format: "MCAP",
          status: "loading",
        },
      ],
      sourceId: MCAP_LOCAL_FILE_ID,
      readAheadDuration: { sec: 120, nsec: 0 },
      expandBackfill: expandVideoSeekBackfill,
    });
    expect(player).toBeInstanceOf(IterablePlayer);
  });

  it("should handle file and files", () => {
    const file = buildMcapFile();
    const files = [buildMcapFile()];
    const { args } = setup({ file, files });

    const player = factory.initialize(args);

    expect(WorkerSerializedIterableSource).toHaveBeenCalledWith({
      initWorker: expect.any(Function),
      initArgs: { files: [files[0], file] },
    });
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector: args.metricsCollector,
      source: expect.any(Object),
      name: `${files[0]?.name}, ${file.name}`,
      fileCount: 2,
      sourceFiles: [
        {
          id: "file-0",
          name: files[0]!.name,
          sizeBytes: files[0]!.size,
          format: "MCAP",
          status: "loading",
        },
        {
          id: "file-1",
          name: file.name,
          sizeBytes: file.size,
          format: "MCAP",
          status: "loading",
        },
      ],
      sourceId: MCAP_LOCAL_FILE_ID,
      readAheadDuration: { sec: 120, nsec: 0 },
      expandBackfill: expandVideoSeekBackfill,
    });
    expect(player).toBeInstanceOf(IterablePlayer);
  });
});
