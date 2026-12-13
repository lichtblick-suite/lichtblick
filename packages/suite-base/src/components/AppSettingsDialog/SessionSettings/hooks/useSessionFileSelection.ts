// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useEffect, useMemo, useState } from "react";

import { NormalizedSourceFile } from "../utils/computeTimelineCoverage";

export type SessionFileSelection = {
  selectedIds: ReadonlySet<string>;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  toggleFile: (id: string) => void;
  toggleAllVisible: () => void;
  clearSelection: () => void;
};

export function useSessionFileSelection(
  visibleFiles: readonly NormalizedSourceFile[],
  resetKey: unknown,
): SessionFileSelection {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setSelectedIds(new Set());
  }, [resetKey]);

  const visibleSelectedCount = useMemo(() => {
    let count = 0;
    for (const item of visibleFiles) {
      if (selectedIds.has(item.file.id)) {
        count += 1;
      }
    }
    return count;
  }, [selectedIds, visibleFiles]);

  const allVisibleSelected =
    visibleFiles.length > 0 && visibleSelectedCount === visibleFiles.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleFiles.length;

  const toggleFile = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const item of visibleFiles) {
          next.delete(item.file.id);
        }
      } else {
        for (const item of visibleFiles) {
          next.add(item.file.id);
        }
      }
      return next;
    });
  }, [allVisibleSelected, visibleFiles]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  return {
    selectedIds,
    allVisibleSelected,
    someVisibleSelected,
    toggleFile,
    toggleAllVisible,
    clearSelection,
  };
}
