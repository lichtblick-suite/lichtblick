// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { IterablePlayer } from "@lichtblick/suite-base/players/IterablePlayer";
import { WorkerSerializedIterableSource } from "@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import { BasicBuilder } from "@lichtblick/test-builders";

import Ros2LocalBagDataSourceFactory from "./Ros2LocalBagDataSourceFactory";

jest.mock("@lichtblick/suite-base/players/IterablePlayer/WorkerSerializedIterableSource");
jest.mock("@lichtblick/suite-base/players/IterablePlayer");

describe("Ros2LocalBagDataSourceFactory", () => {
  const metricsCollector = new NoopMetricsCollector();
  let factory: Ros2LocalBagDataSourceFactory;

  beforeEach(() => {
    jest.clearAllMocks();
    factory = new Ros2LocalBagDataSourceFactory();
  });

  it("returns undefined when no file or files are provided", () => {
    // Given / When
    const result = factory.initialize({ metricsCollector });

    // Then
    expect(result).toBeUndefined();
  });

  it("creates an IterablePlayer with fileCount=1 for a single file", () => {
    // Given
    const file = new File([BasicBuilder.string()], `${BasicBuilder.string()}.db3`);

    // When
    const player = factory.initialize({ file, metricsCollector });

    // Then
    expect(player).toBeInstanceOf(IterablePlayer);
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector,
      source: expect.any(WorkerSerializedIterableSource),
      name: file.name,
      fileCount: 1,
      sourceId: factory.id,
      readAheadDuration: { sec: 120, nsec: 0 },
    });
  });

  it("creates an IterablePlayer with fileCount matching files.length for multiple files", () => {
    // Given
    const files = [
      new File([BasicBuilder.string()], `${BasicBuilder.string()}.db3`),
      new File([BasicBuilder.string()], `${BasicBuilder.string()}.db3`),
    ];

    // When
    const player = factory.initialize({ files, metricsCollector });

    // Then
    expect(player).toBeInstanceOf(IterablePlayer);
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector,
      source: expect.any(WorkerSerializedIterableSource),
      name: files.map((file) => file.name).join(", "),
      fileCount: 2,
      sourceId: factory.id,
      readAheadDuration: { sec: 120, nsec: 0 },
    });
  });
});
