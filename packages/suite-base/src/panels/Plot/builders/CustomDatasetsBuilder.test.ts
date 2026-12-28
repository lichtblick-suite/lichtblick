// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";

import { unwrap } from "@lichtblick/den/monads";
import { makeComlinkWorkerMock } from "@lichtblick/den/testing";
import { parseMessagePathExpression } from "@lichtblick/message-path";
import { MessageEvent } from "@lichtblick/suite";
import {
  MessageBlock,
  PlayerPresence,
  PlayerState,
  PlayerStateActiveData,
} from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

import { CustomDatasetsBuilder } from "./CustomDatasetsBuilder";
import { CustomDatasetsBuilderImpl } from "./CustomDatasetsBuilderImpl";
import { SeriesConfigKey, SeriesItem } from "./IDatasetsBuilder";
import { PlotPath } from "../utils/config";

Object.defineProperty(global, "Worker", {
  writable: true,
  value: makeComlinkWorkerMock(() => new CustomDatasetsBuilderImpl()),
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
      lineSize: item.lineSize ?? 1,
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

describe("CustomDatasetsBuilder", () => {
  it("should render a gap by mapping a null value to NaN", async () => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.val[:]"));
    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/bar.val[:]",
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
            message: { val: [0, 1, 2] },
          },
          {
            topic: "/bar",
            schemaName: "bar",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: { val: [0, null, 2] },
          },
        ],
      }),
    );

    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    expect(result).toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 1, y: NaN, value: null },
            { x: 2, y: 2, value: 2 },
          ],
        }),
      ],
    });
  });

  it("should dataset from current messages", async () => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.val"));
    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/bar.val",
        },
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/baz.val.@negative",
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
              val: 0,
            },
          },
        ],
      }),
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
              val: 2,
            },
          },
          {
            topic: "/bar",
            schemaName: "bar",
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
          {
            topic: "/baz",
            schemaName: "baz",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {
              val: 4,
            },
          },
        ],
      }),
    );

    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    expect(result).toEqual({
      pathsWithMismatchedDataLengths: new Set(["/baz.val.@negative"]),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 1, y: 1, value: 1 },
            { x: 2, y: 2, value: 2 },
          ],
          showLine: true,
          pointRadius: 1.2,
          fill: false,
        }),
        expect.objectContaining({
          data: [{ x: 0, y: -4, value: -4 }],
        }),
      ],
    });
  });

  it("should build updates from message ranges", async () => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.val"));
    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/bar.val",
          lineSize: 1.0,
        },
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/baz.val.@negative",
          lineSize: 1.0,
        },
      ]),
    );

    // First range batch: x(0,1), bar(0)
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
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 1 },
        },
      ],
      { isReset: false },
    );
    builder.handleMessageRange(
      [
        {
          topic: "/bar",
          schemaName: "bar",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 0 },
        },
      ],
      { isReset: false },
    );

    // Second range batch: x(2), bar(1,2), baz(4)
    builder.handleMessageRange(
      [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 2 },
        },
      ],
      { isReset: false },
    );
    builder.handleMessageRange(
      [
        {
          topic: "/bar",
          schemaName: "bar",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 1 },
        },
        {
          topic: "/bar",
          schemaName: "bar",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 2 },
        },
      ],
      { isReset: false },
    );
    builder.handleMessageRange(
      [
        {
          topic: "/baz",
          schemaName: "baz",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 4 },
        },
      ],
      { isReset: false },
    );

    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    expect(result).toEqual({
      pathsWithMismatchedDataLengths: new Set(["/baz.val.@negative"]),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 0, value: 0 },
            { x: 1, y: 1, value: 1 },
            { x: 2, y: 2, value: 2 },
          ],
          showLine: true,
          pointRadius: 1.2,
          fill: false,
        }),
        expect.objectContaining({
          data: [{ x: 0, y: -4, value: -4 }],
          showLine: true,
          pointRadius: 1.2,
          fill: false,
        }),
      ],
    });
  });

  it("should reset full data when isReset is true", async () => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.val"));
    builder.setSeries(
      buildSeriesItems([{ enabled: true, timestampMethod: "receiveTime", value: "/bar.val" }]),
    );

    // Initial data
    builder.handleMessageRange(
      [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 0 },
        },
      ],
      { isReset: false },
    );
    builder.handleMessageRange(
      [
        {
          topic: "/bar",
          schemaName: "bar",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 10 },
        },
      ],
      { isReset: false },
    );

    // Reset replaces all previous data
    builder.handleMessageRange(
      [
        {
          topic: "/foo",
          schemaName: "foo",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 1 },
        },
      ],
      { isReset: true },
    );
    builder.handleMessageRange(
      [
        {
          topic: "/bar",
          schemaName: "bar",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: { val: 99 },
        },
      ],
      { isReset: true },
    );

    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    expect(result).toEqual({
      pathsWithMismatchedDataLengths: new Set(),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [{ x: 1, y: 99, value: 99 }],
        }),
      ],
    });
  });

  it.each([
    "current",
    "message range",
  ] as const)("combines all values from arrays (%s)", async (type) => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.values[:].val"));
    builder.setSeries(
      buildSeriesItems([
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/bar.values[:].val",
        },
        {
          enabled: true,
          timestampMethod: "receiveTime",
          value: "/baz.values[:].val",
        },
      ]),
    );

    const sendMessages = (messages: MessageEvent[]) => {
      if (type === "current") {
        builder.handlePlayerState(buildPlayerState({ messages }));
      } else {
        const byTopic = _.groupBy(messages, (item) => item.topic);
        for (const topicMessages of Object.values(byTopic)) {
          builder.handleMessageRange(topicMessages, { isReset: false });
        }
      }
    };

    sendMessages([
      {
        topic: "/foo",
        schemaName: "foo",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 0,
        message: {
          values: [{ val: 0 }, { val: 1 }, { val: 2 }],
        },
      },
      {
        topic: "/foo",
        schemaName: "foo",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 0,
        message: {
          values: [{ val: 3 }],
        },
      },
      {
        topic: "/bar",
        schemaName: "bar",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 0,
        message: {
          values: [{ val: 10 }, { val: 11 }],
        },
      },
    ]);

    sendMessages([
      {
        topic: "/foo",
        schemaName: "foo",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 0,
        message: {
          values: [{ val: 4 }],
        },
      },
      {
        topic: "/bar",
        schemaName: "bar",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 0,
        message: {
          values: [{ val: 12 }, { val: 13 }, { val: 14 }],
        },
      },
      {
        topic: "/baz",
        schemaName: "baz",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 0,
        message: {
          values: [{ val: 20 }, { val: 21 }],
        },
      },
    ]);

    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    expect(result).toEqual({
      pathsWithMismatchedDataLengths: new Set(["/baz.values[:].val"]),
      datasetsByConfigIndex: [
        expect.objectContaining({
          data: [
            { x: 0, y: 10, value: 10 },
            { x: 1, y: 11, value: 11 },
            { x: 2, y: 12, value: 12 },
            { x: 3, y: 13, value: 13 },
            { x: 4, y: 14, value: 14 },
          ],
          showLine: true,
          pointRadius: 1.2,
          fill: false,
        }),
        expect.objectContaining({
          data: [
            { x: 0, y: 20, value: 20 },
            { x: 1, y: 21, value: 21 },
          ],
        }),
      ],
    });
  });

  it("supports toggling series enabled state", async () => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.val"));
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
          data: [{ x: 1, y: 1, value: 1 }],
        }),
        expect.objectContaining({
          data: [{ x: 1, y: 2, value: 2 }],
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
          data: [{ x: 1, y: 2, value: 2 }],
        }),
      ],
    });
  });

  it("leaves gaps in datasetsByConfigIndex for missing series", async () => {
    const builder = new CustomDatasetsBuilder();

    builder.setXPath(parseMessagePathExpression("/foo.val"));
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
          data: [{ x: 1, y: 1, value: 1 }],
        }),
      ],
    });
  });

  it("should support bigint integer literals in custom X-axis math expressions without serialization errors", async () => {
    // Given
    const builder = new CustomDatasetsBuilder();
    builder.setXPath(parseMessagePathExpression("/foo.val * 2"));
    builder.setXPath(parseMessagePathExpression("/foo.val  *  2"));
    builder.setSeries(buildSeriesItems([{ value: "/bar.val + 10" }]));

    // When
    builder.handlePlayerState(
      buildPlayerState({
        messages: [
          MessageEventBuilder.messageEvent({
            topic: "/foo",
            receiveTime: { sec: 0, nsec: 0 },
            message: { val: 5 },
          }),
          MessageEventBuilder.messageEvent({
            topic: "/bar",
            receiveTime: { sec: 0, nsec: 0 },
            message: { val: 7 },
          }),
        ],
      }),
    );
    const result = await builder.getViewportDatasets({
      size: { width: 1_000, height: 1_000 },
      bounds: {},
    });

    // Then
    expect(result.datasetsByConfigIndex[0]?.data).toEqual([{ x: 10, y: 17, value: 17 }]);
  });
});
