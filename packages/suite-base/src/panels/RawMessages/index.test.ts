// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
import { MessagePathDataItem } from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import getDiff, {
  diffLabelsByLabelText,
} from "@lichtblick/suite-base/panels/RawMessagesCommon/getDiff";
import { diffLabels } from "@lichtblick/suite-base/panels/RawMessagesCommon/types";
import { getSingleValue } from "@lichtblick/suite-base/panels/RawMessagesCommon/utils";
import { BasicBuilder } from "@lichtblick/test-builders";

describe("getSingleValue", () => {
  it("should return a string with value and constantName if data is a single-element array", () => {
    const data = BasicBuilder.strings({ count: 1 });
    const queriedData = [{ constantName: BasicBuilder.string() }] as MessagePathDataItem[];

    const result = getSingleValue(data, queriedData);

    expect(result).toBe(`${data[0]} (${queriedData[0]?.constantName})`);
  });

  it("should return the data unchanged if data is not a single-element array", () => {
    const data = BasicBuilder.strings();
    const queriedData = [{ constantName: BasicBuilder.string() }] as MessagePathDataItem[];

    const result = getSingleValue(data, queriedData);

    expect(result).toBe(data);
  });

  it("should not handle undefined constantName and return just the value", () => {
    const data = BasicBuilder.strings({ count: 1 });
    const queriedData = [{}] as MessagePathDataItem[];

    const result = getSingleValue(data, queriedData);

    expect(result).toBe(data[0]);
  });

  it("should return the data unchanged if data is not an array", () => {
    const data = BasicBuilder.string();
    const queriedData = [{ constantName: BasicBuilder.string() }] as MessagePathDataItem[];

    const result = getSingleValue(data, queriedData);

    expect(result).toBe(data);
  });

  it("should return the data unchanged if data is an empty array", () => {
    const data: unknown = [];
    const queriedData = [{ constantName: BasicBuilder.string() }] as MessagePathDataItem[];

    const result = getSingleValue(data, queriedData);

    expect(result).toBe(data);
  });

  it("should preserve computed bigint, NaN, and signed Infinity values and format non-finite diffs", () => {
    // Given
    const infQueried: MessagePathDataItem[] = [
      { path: "/t.a / 0", value: Number.POSITIVE_INFINITY },
    ];
    const bigQueried: MessagePathDataItem[] = [{ path: "/t.counter + 1", value: 42n }];

    // When
    const infVal = getSingleValue(Number.POSITIVE_INFINITY, infQueried);
    const bigVal = getSingleValue(42n, bigQueried);
    const diff = getDiff({
      before: 5,
      after: Number.NEGATIVE_INFINITY,
      idLabel: undefined,
      showFullMessageForDiff: false,
    });

    // Then
    expect(infVal).toBe(Number.POSITIVE_INFINITY);
    expect(bigVal).toBe(42n);
    expect(diffLabelsByLabelText).toBeDefined();
    expect(diff).toEqual({
      [diffLabels.CHANGED.labelText]: "5 -> -Infinity",
    });
  });
});
