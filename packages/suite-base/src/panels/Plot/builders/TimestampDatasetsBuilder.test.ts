// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { unwrap } from "@lichtblick/den/monads";
import { makeComlinkWorkerMock } from "@lichtblick/den/testing";
import { parseMessagePathExpression } from "@lichtblick/message-path";
import {
  MessageBlock,
  PlayerPresence,
  PlayerState,
  PlayerStateActiveData,
} from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

import { SeriesConfigKey, SeriesItem } from "./IDatasetsBuilder";
import { TimestampDatasetsBuilder } from "./TimestampDatasetsBuilder";
import { TimestampDatasetsBuilderImpl } from "./TimestampDatasetsBuilderImpl";
import { PlotPath } from "../utils/config";

Object.defineProperty(global, "Worker", {
  writable: true,
  value: makeComlinkWorkerMock(() => new TimestampDatasetsBuilderImpl()),
});

function buildSeriesItems(
  paths: (Partial<PlotPath> & { key?: string; value: string })[],
): SeriesItem[] {
  return paths.map((item, idx) => {
    const parsed = unwrap(parseMessagePathExpression(item.value));
    const key = (item.key ?? String(idx)) as SeriesConfigKey;

    return {
      configIndex: idx,
      parsed,
      color: "red",
      contrastColor: "blue",
      enabled: item.enabled ?? true,
      timestampMethod: item.timestampMethod ?? "receiveTime",
      key,
      lineSize: 1,
      messagePath: item.value,
      showLine: item.showLine ?? true,
    } satisfies SeriesItem;
  });
}

function buildPlayerState(
  activeDataOverride?: Partial<PlayerStateActiveData>,
  blocks?: readonly (MessageBlock | undefined)[],
): PlayerState {
  return {
    activeData: {
      messages: [],
      currentTime: { sec: 0, nsec: 0 },
      endTime: { sec: 0, nsec: 0 },
      lastSeekTime: 1,
      topics: [],
      speed: 1,
      isPlaying: false,
      topicStats: new Map(),
      startTime: { sec: 0, nsec: 0 },
      datatypes: new Map(),
      totalBytesReceived: 0,
      ...activeDataOverride,
    },
    capabilities: [],
    presence: PlayerPresence.PRESENT,
    profile: undefined,
    playerId: "1",
    progress: {
      fullyLoadedFractionRanges: [],
      messageCache: {
        blocks: blocks ?? [],
        startTime: { sec: 0, nsec: 0 },
      },
    },
  };
}

describe("TimestampDatasetsBuilder", () => {
  it("should process current messages into a dataset", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val",
        },
      ]),
    );

    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 0,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0.5, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 1, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1.5,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 2, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 2.5,
            },
          },
        ],
      }),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 0.5, y: 1, value: 1 },
            { x: 1, y: 1.5, value: 1.5 },
            { x: 2, y: 2.5, value: 2.5 },
          ],
        }),
      ],
    });
  });

  it("should render a gap by mapping a null value to NaN", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val",
        },
      ]),
    );

    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 0,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 1, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: null,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 2, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1,
            },
          },
        ],
      }),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 1, y: NaN, value: null },
            { x: 2, y: 1, value: 1 },
          ],
        }),
      ],
    });
  });

  it("resets the derivative segment after a gap instead of computing across it", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val.@derivative",
        },
      ]),
    );

    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: { val: 0 },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 1, nsec: 0 },
            sizeInBytes: 0,
            message: { val: 1 },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 2, nsec: 0 },
            sizeInBytes: 0,
            message: { val: null },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 3, nsec: 0 },
            sizeInBytes: 0,
            message: { val: 5 },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 4, nsec: 0 },
            sizeInBytes: 0,
            message: { val: 7 },
          },
        ],
      }),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          // t=0 is dropped (no previous datum to diff against). t=1 is a normal derivative.
          // t=2 is the gap itself, and t=3 is the first datum after it: both have nothing
          // valid to diff against, so both come out as NaN/null. t=4 resumes normally.
          data: [
            { x: 1, y: 1, value: 1 },
            { x: 2, y: NaN, value: null },
            { x: 3, y: NaN, value: null },
            { x: 4, y: 2, value: 2 },
          ],
        }),
      ],
    });
  });

  it("should create a discontinuity between current and full", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val",
        },
      ]),
    );

    const playerState = buildPlayerState({
      messages: [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 1, nsec: 0 },
          sizeInBytes: 0,
          message: {
            val: 1.5,
          },
        },
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 2, nsec: 0 },
          sizeInBytes: 0,
          message: {
            val: 2.5,
          },
        },
      ],
    });

    builder.handlePlayerState(playerState);
    builder.handleMessageRange(
      [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 0 },
        },
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 0.5, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 1 },
        },
      ],
      { isReset: false },
      { sec: 0, nsec: 0 },
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 0.5, y: 1, value: 1 },
            { x: NaN, y: NaN, value: NaN },
            { x: 1, y: 1.5, value: 1.5 },
            { x: 2, y: 2.5, value: 2.5 },
          ],
        }),
      ],
    });
  });

  it("should reset full data when isReset is true", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([{ enabled: true, timestampMethod: "receiveTime", value: "/foo.val" }]),
    );

    // Initial full data
    builder.handleMessageRange(
      [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 0 },
        },
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 1, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 1 },
        },
      ],
      { isReset: false },
      { sec: 0, nsec: 0 },
    );

    // Reset replaces all previous full data
    builder.handleMessageRange(
      [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 2, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 99 },
        },
      ],
      { isReset: true },
      { sec: 0, nsec: 0 },
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [{ x: 2, y: 99, value: 99 }],
        }),
      ],
    });
  });

  it("computes derivative inside and outside of viewport", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val",
        },
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val.@derivative",
        },
      ]),
    );

    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 0,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0.5, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 1, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1.5,
            },
          },
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 2, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 2.5,
            },
          },
        ],
      }),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 0.5, y: 1, value: 1 },
            { x: 1, y: 1.5, value: 1.5 },
            { x: 2, y: 2.5, value: 2.5 },
          ],
        }),
        expect.objectContaining({
          data: [
            { x: 0.5, y: 2, value: 2 },
            { x: 1, y: 1, value: 1 },
            { x: 2, y: 1, value: 1 },
          ],
        }),
      ],
    });

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {
          x: { min: 0.2 },
        },
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 0.5, y: 1, value: 1 },
            { x: 1, y: 1.5, value: 1.5 },
            { x: 2, y: 2.5, value: 2.5 },
          ],
        }),
        expect.objectContaining({
          data: [
            { x: 0.5, y: 2, value: 2 },
            { x: 1, y: 1, value: 1 },
            { x: 2, y: 1, value: 1 },
          ],
        }),
      ],
    });

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {
          x: { min: 0.75 },
        },
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0.5, y: 1, value: 1 },
            { x: 1, y: 1.5, value: 1.5 },
            { x: 2, y: 2.5, value: 2.5 },
          ],
        }),
        expect.objectContaining({
          data: [
            { x: 0.5, y: 2, value: 2 },
            { x: 1, y: 1, value: 1 },
            { x: 2, y: 1, value: 1 },
          ],
        }),
      ],
    });

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {
          x: { min: 1.2 },
        },
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 1, y: 1.5, value: 1.5 },
            { x: 2, y: 2.5, value: 2.5 },
          ],
        }),
        expect.objectContaining({
          data: [
            { x: 1, y: 1, value: 1 },
            { x: 2, y: 1, value: 1 },
          ],
        }),
      ],
    });
  });

  it("should cull current messages after threshold is reached", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val",
          showLine: false,
        },
      ]),
    );

    const messages = new Array(60_000).fill(1).map((_val, idx) => {
      return {
        topic: "/foo",
        schemaName: "foo",
        receiveTime: { sec: idx, nsec: 0 },
        sizeInBytes: 0,
        message: {
          val: idx,
        },
      };
    });

    // first batch of messages is under the limit
    {
      builder.handlePlayerState(
        buildPlayerState({
          messages: messages.slice(0, 40_000),
        }),
      );

      const result = await builder.getViewportDatasets({
        size: { width: 100_000, height: 100_000 },
        bounds: {},
      });

      expect(result.datasetsByConfigIndex[0]!.data.length).toEqual(40_000);
      expect(result.datasetsByConfigIndex[0]!.data[0]).toEqual({ x: 0, y: 0, value: 0 });
      expect(result.datasetsByConfigIndex[0]!.data[39_999]).toEqual({
        x: 39_999,
        y: 39_999,
        value: 39_999,
      });
    }

    // Next batch goes over the limit so some of the previous will be culled
    {
      builder.handlePlayerState(
        buildPlayerState({
          messages: messages.slice(40_000, 60_000),
        }),
      );

      const result = await builder.getViewportDatasets({
        size: { width: 100_000, height: 100_000 },
        bounds: {},
      });

      expect(result.datasetsByConfigIndex[0]!.data.length).toEqual(37500);
      expect(result.datasetsByConfigIndex[0]!.data[0]).toEqual({
        x: 22_500,
        y: 22_500,
        value: 22_500,
      });
      expect(result.datasetsByConfigIndex[0]!.data[37_499]).toEqual({
        x: 59_999,
        y: 59_999,
        value: 59_999,
      });
    }
  });

  it("supports toggling series enabled state", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/foo.val",
        },
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/bar.val",
        },
      ]),
    );

    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1,
            },
          },
          {
            topic: "/bar",
            schemaName: "bar",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 2,
            },
          },
        ],
      }),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [{ x: 0, y: 1, value: 1 }],
        }),
        expect.objectContaining({
          data: [{ x: 0, y: 2, value: 2 }],
        }),
      ],
    });

    builder.setSeries(
      buildSeriesItems([
        {
          enabled: false,
          timestampMethod: "receiveTime",
          value: "/foo.val",
        },
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/bar.val",
        },
      ]),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        undefined,
        expect.objectContaining({
          data: [{ x: 0, y: 2, value: 2 }],
        }),
      ],
    });
  });

  it("leaves gaps in datasetsByConfigIndex for missing series", async () => {
    const builder = new TimestampDatasetsBuilder();

    builder.setSeries([
      {
        configIndex: 3,
        parsed: parseMessagePathExpression("/foo.val")!,
        color: "red",
        contrastColor: "blue",
        enabled: true,
        timestampMethod: "receiveTime",
        key: "x" as SeriesConfigKey,
        lineSize: 1,
        messagePath: "/foo.val",
        showLine: true,
      },
    ]);

    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          {
            topic: "/foo",
            schemaName: "foo",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 1,
            },
          },
        ],
      }),
    );

    await expect(
      builder.getViewportDatasets({
        size: { width: 1_000, height: 1_000 },
        bounds: {},
      }),
    ).resolves.toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        undefined,
        undefined,
        undefined,
        expect.objectContaining({
          data: [{ x: 0, y: 1, value: 1 }],
        }),
      ],
    });
  });

  it("should evaluate inline arithmetic, derivative on expressions, and map division-by-zero Infinity to gaps", async () => {
    // Given
    const builder = new TimestampDatasetsBuilder();
    builder.setSeries(
      buildSeriesItems([
        { value: "/motor.cmd.abs() - /motor.meas" },
        { value: "(/motor.meas * 2).derivative()" },
        { value: "/motor.cmd / /motor.denom" },
      ]),
    );

    // When
    builder.handleMessageRange(
      [
        MessageEventBuilder.messageEvent({
          topic: "/motor",
          receiveTime: { sec: 0, nsec: 0 },
          message: { cmd: -10, meas: 3, denom: 2 },
        }),
        MessageEventBuilder.messageEvent({
          topic: "/motor",
          receiveTime: { sec: 1, nsec: 0 },
          message: { cmd: -12, meas: 5, denom: 0 },
        }),
        MessageEventBuilder.messageEvent({
          topic: "/motor",
          receiveTime: { sec: 2, nsec: 0 },
          message: { cmd: -20, meas: 8, denom: 4 },
        }),
      ],
      { isReset: true },
      { sec: 0, nsec: 0 },
    );

    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    // Then
    expect(result.datasetsByConfigIndex[0]?.data).toEqual([
      { x: 0, y: 7, value: 7 },
      { x: 1, y: 7, value: 7 },
      { x: 2, y: 12, value: 12 },
    ]);
    expect(result.datasetsByConfigIndex[1]?.data).toEqual([
      { x: 1, y: 4, value: 4 },
      { x: 2, y: 6, value: 6 },
    ]);
    expect(result.datasetsByConfigIndex[2]?.data).toEqual([
      { x: 0, y: -5, value: -5 },
      { x: 1, y: NaN, value: Number.NEGATIVE_INFINITY },
      { x: 2, y: -5, value: -5 },
    ]);
  });

  it("should coalesce long contiguous NaN runs during downsampling so MAX_POINTS is respected", async () => {
    // Given
    const builder = new TimestampDatasetsBuilder();
    builder.setSeries(buildSeriesItems([{ value: "/motor.num / /motor.denom" }]));
    const messages = Array.from({ length: 5_000 }, (_unused, idx) =>
      MessageEventBuilder.messageEvent({
        topic: "/motor",
        receiveTime: { sec: idx, nsec: 0 },
        message: { num: 10, denom: idx === 0 || idx === 4_999 ? 2 : 0 },
      }),
    );

    // When
    builder.handleMessageRange(messages, { isReset: true }, { sec: 0, nsec: 0 });
    const result = await builder.getViewportDatasets({
      size: { width: 100, height: 100 },
      bounds: {},
    });
    const data = result.datasetsByConfigIndex[0]?.data ?? [];
    const nanCount = data.filter((pt) => Number.isNaN(pt.y)).length;

    // Then
    expect(data.length).toBeLessThanOrEqual(200);
    expect(nanCount).toBe(1);
    expect(result.datasetsByConfigIndex[0]?.pointRadius).toBeGreaterThan(0);
  });

  it("should keep combined finite and gap points within MAX_POINTS for alternating finite/gap runs", async () => {
    // Given
    const builder = new TimestampDatasetsBuilder();
    builder.setSeries(buildSeriesItems([{ value: "/motor.num / /motor.denom" }]));
    const messages = Array.from({ length: 10_000 }, (_unused, idx) =>
      MessageEventBuilder.messageEvent({
        topic: "/motor",
        receiveTime: { sec: idx, nsec: 0 },
        message: { num: 10, denom: idx % 2 === 0 ? 2 : 0 },
      }),
    );

    // When
    builder.handleMessageRange(messages, { isReset: true }, { sec: 0, nsec: 0 });
    const result = await builder.getViewportDatasets({
      size: { width: 100, height: 100 },
      bounds: {},
    });
    const data = result.datasetsByConfigIndex[0]?.data ?? [];

    // Then
    const finitePoints = data.filter((pt) => Number.isFinite(pt.y));
    const gapPoints = data.filter((pt) => Number.isNaN(pt.y));
    expect(data.length).toBeLessThanOrEqual(5_000);
    expect(finitePoints.length).toBeGreaterThan(1);
    expect(gapPoints).toHaveLength(finitePoints.length - 1);
  });

  it("should preserve min/max extrema when reserving budget for gap markers in multi-series views", async () => {
    // Given: 5 configured series (budget = 1000 per series), 20,000 points, 1 gap at i=10, -10 spike at i=20
    const builder = new TimestampDatasetsBuilder();
    builder.setSeries(
      buildSeriesItems([
        { value: "/sig.val" },
        { value: "/other1.val" },
        { value: "/other2.val" },
        { value: "/other3.val" },
        { value: "/other4.val" },
      ]),
    );
    const messages = Array.from({ length: 20_000 }, (_unused, i) => {
      let val: number | null = 0;
      if (i === 20) {
        val = -10;
      } else if (i === 10) {
        val = null;
      } else if (i % 80 === 20) {
        val = -1;
      } else if (i % 80 === 40) {
        val = 1;
      } else if (i % 80 === 79) {
        val = 0.5;
      }
      return MessageEventBuilder.messageEvent({
        topic: "/sig",
        receiveTime: { sec: i, nsec: 0 },
        message: { val },
      });
    });

    // When
    builder.handleMessageRange(messages, { isReset: true }, { sec: 0, nsec: 0 });
    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 100 },
      bounds: {},
    });
    const data = result.datasetsByConfigIndex[0]?.data ?? [];
    const finiteY = data.map((pt) => pt.y).filter((y) => Number.isFinite(y));

    // Then
    expect(data.length).toBeLessThanOrEqual(1_000);
    expect(Math.min(...finiteY)).toBe(-10);
  });

  it("should preserve elementwise array evaluation, null gaps, and chart-value conversion for legacy modifiers", async () => {
    // Given
    const builder = new TimestampDatasetsBuilder();
    builder.setSeries(
      buildSeriesItems([
        { value: "/t.arr[:].@abs" },
        { value: "/t.val.@abs" },
        { value: "/t.str.@abs" },
      ]),
    );

    // When
    builder.handleMessageRange(
      [
        MessageEventBuilder.messageEvent({
          topic: "/t",
          receiveTime: { sec: 0, nsec: 0 },
          message: { arr: [-1, 2], val: -3, str: "-5" },
        }),
        MessageEventBuilder.messageEvent({
          topic: "/t",
          receiveTime: { sec: 1, nsec: 0 },
          message: { arr: [], val: null, str: true },
        }),
        MessageEventBuilder.messageEvent({
          topic: "/t",
          receiveTime: { sec: 2, nsec: 0 },
          message: { arr: [], val: -4, str: false },
        }),
      ],
      { isReset: true },
      { sec: 0, nsec: 0 },
    );
    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    // Then
    expect(result.datasetsByConfigIndex[0]?.data).toEqual([
      { x: 0, y: 1, value: 1 },
      { x: 0, y: 2, value: 2 },
    ]);
    expect(result.datasetsByConfigIndex[1]?.data).toEqual([
      { x: 0, y: 3, value: 3 },
      { x: 1, y: NaN, value: null },
      { x: 2, y: 4, value: 4 },
    ]);
    expect(result.datasetsByConfigIndex[2]?.data).toEqual([
      { x: 0, y: 5, value: 5 },
      { x: 1, y: 1, value: 1 },
      { x: 2, y: 0, value: 0 },
    ]);
  });

  it("should ignore topicless constant expressions instead of plotting them on unrelated topic messages", async () => {
    // Given
    const builder = new TimestampDatasetsBuilder();
    builder.setSeries(buildSeriesItems([{ value: "2 * 4" }]));

    // When
    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          MessageEventBuilder.messageEvent({
            topic: "/unrelated",
            receiveTime: { sec: 1, nsec: 0 },
            message: { val: 99 },
          }),
        ],
      }),
    );
    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    // Then
    expect(result.datasetsByConfigIndex[0]?.data).toEqual([]);
  });
});
