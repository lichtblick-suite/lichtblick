// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  IterablePlayer,
  WorkerIterableSource,
} from "@lichtblick/suite-base/players/IterablePlayer";
import NoopMetricsCollector from "@lichtblick/suite-base/players/NoopMetricsCollector";
import { BasicBuilder } from "@lichtblick/test-builders";

import UlogLocalDataSourceFactory from "./UlogLocalDataSourceFactory";

jest.mock("@lichtblick/suite-base/players/IterablePlayer");

describe("UlogLocalDataSourceFactory", () => {
  const metricsCollector = new NoopMetricsCollector();
  let factory: UlogLocalDataSourceFactory;

  beforeEach(() => {
    jest.clearAllMocks();
    factory = new UlogLocalDataSourceFactory();
  });

  it("returns undefined when no file is provided", () => {
    // Given / When
    const result = factory.initialize({ metricsCollector });

    // Then
    expect(result).toBeUndefined();
  });

  it("creates an IterablePlayer with fileCount=1 for a ulog file", () => {
    // Given
    const file = new File([BasicBuilder.string()], `${BasicBuilder.string()}.ulg`);

    // When
    const player = factory.initialize({ file, metricsCollector });

    // Then
    expect(player).toBeInstanceOf(IterablePlayer);
    expect(IterablePlayer).toHaveBeenCalledWith({
      metricsCollector,
      source: expect.any(WorkerIterableSource),
      name: file.name,
      fileCount: 1,
      sourceId: factory.id,
    });
  });
});
