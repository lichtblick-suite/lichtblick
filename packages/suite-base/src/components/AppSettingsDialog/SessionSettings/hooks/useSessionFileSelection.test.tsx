/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { act, renderHook } from "@testing-library/react";

import { useSessionFileSelection } from "./useSessionFileSelection";
import { NormalizedSourceFile } from "../utils/computeTimelineCoverage";

function makeItem(id: string): NormalizedSourceFile {
  return {
    file: { id, name: `${id}.mcap`, status: "ready" },
    normStart: 0,
    normEnd: 1,
    startLabel: "00:00:00.000",
    endLabel: "00:00:10.000",
    durationLabel: "10s",
  };
}

describe("useSessionFileSelection", () => {
  it("toggles individual and all-visible selection states and clears on resetKey change", () => {
    // Given
    const items = [makeItem("file-0"), makeItem("file-1"), makeItem("file-2")];
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useSessionFileSelection(items, key),
      { initialProps: { key: "s1" } },
    );

    // When: select one item
    act(() => {
      result.current.toggleFile("file-0");
    });

    // Then: partial selection
    expect(result.current.selectedIds.size).toBe(1);
    expect(result.current.someVisibleSelected).toBe(true);
    expect(result.current.allVisibleSelected).toBe(false);

    // When: toggleAllVisible selects all remaining
    act(() => {
      result.current.toggleAllVisible();
    });
    expect(result.current.selectedIds.size).toBe(3);
    expect(result.current.allVisibleSelected).toBe(true);
    expect(result.current.someVisibleSelected).toBe(false);

    // When: toggleAllVisible again deselects all visible
    act(() => {
      result.current.toggleAllVisible();
    });
    expect(result.current.selectedIds.size).toBe(0);

    // When: select and switch session resetKey
    act(() => {
      result.current.toggleFile("file-1");
    });
    rerender({ key: "s2" });
    expect(result.current.selectedIds.size).toBe(0);
  });
});
