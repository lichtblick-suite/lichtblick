// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import SearchIcon from "@mui/icons-material/Search";
import ZoomOutMapIcon from "@mui/icons-material/ZoomOutMap";
import {
  Button,
  Checkbox,
  Chip,
  IconButton,
  InputAdornment,
  Skeleton,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import CopyButton from "@lichtblick/suite-base/components/CopyButton";
import Stack from "@lichtblick/suite-base/components/Stack";
import TextMiddleTruncate from "@lichtblick/suite-base/components/TextMiddleTruncate";
import { PlayerSourceFileStatus } from "@lichtblick/suite-base/players/types";

import { useStyles } from "./SessionSettings.style";
import { SessionActions } from "./hooks/useSessionActions";
import { SessionFileSelection } from "./hooks/useSessionFileSelection";
import { formatBytes, NormalizedSourceFile } from "./utils/computeTimelineCoverage";

export type StatusFilter = "all" | PlayerSourceFileStatus;

type SessionFileListProps = {
  totalFileCount: number;
  filesInZoomCount: number;
  listBaseCount: number;
  filteredFiles: readonly NormalizedSourceFile[];
  statusCounts: { ready: number; loading: number; error: number };
  search: string;
  onSearchChange: (value: string) => void;
  statusFilter: StatusFilter;
  onStatusFilterChange: (value: StatusFilter) => void;
  isZoomed: boolean;
  filterByZoom: boolean;
  onToggleFilterByZoom: () => void;
  fromInput: string;
  toInput: string;
  onResetZoom: () => void;
  onZoomToSelection?: () => void;
  onInspectFile: (item: NormalizedSourceFile) => void;
  selection: SessionFileSelection;
  actions: SessionActions;
};

function statusChipColor(status: PlayerSourceFileStatus): "success" | "warning" | "error" {
  switch (status) {
    case "ready":
      return "success";
    case "loading":
      return "warning";
    case "error":
      return "error";
  }
}

export function SessionFileList(props: Readonly<SessionFileListProps>): React.JSX.Element {
  const {
    totalFileCount,
    filesInZoomCount,
    listBaseCount,
    filteredFiles,
    statusCounts,
    search,
    onSearchChange,
    statusFilter,
    onStatusFilterChange,
    isZoomed,
    filterByZoom,
    onToggleFilterByZoom,
    fromInput,
    toInput,
    onResetZoom,
    onZoomToSelection,
    onInspectFile,
    selection,
    actions,
  } = props;

  const { t } = useTranslation("appSettings");
  const { classes, cx } = useStyles();
  const listScrollRef = useRef<HTMLDivElement | ReactNull>(ReactNull);

  const virtualizer = useVirtualizer({
    count: filteredFiles.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 92,
    overscan: 6,
  });

  const showSelect = totalFileCount >= 1;
  const distinctStatusCount =
    (statusCounts.ready > 0 ? 1 : 0) +
    (statusCounts.loading > 0 ? 1 : 0) +
    (statusCounts.error > 0 ? 1 : 0);
  const showStatusChips = distinctStatusCount > 1 || statusFilter !== "all";
  const isNarrowed = filteredFiles.length !== totalFileCount || (isZoomed && filterByZoom);

  return (
    <Stack gap={1.25}>
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        gap={1.5}
        flexWrap="wrap"
      >
        <Stack direction="row" alignItems="center" gap={0.5}>
          {showSelect && filteredFiles.length > 0 && (
            <Tooltip
              title={selection.allVisibleSelected ? t("sessionDeselectAll") : t("sessionSelectAll")}
            >
              <Checkbox
                size="small"
                checked={selection.allVisibleSelected}
                indeterminate={selection.someVisibleSelected}
                onChange={selection.toggleAllVisible}
                slotProps={{ input: { "aria-label": t("sessionSelectAll") } }}
              />
            </Tooltip>
          )}
          <Typography variant="subtitle2" fontWeight={600}>
            {t("sessionFiles")}
          </Typography>
          {isNarrowed && (
            <Typography variant="caption" color="text.secondary">
              {t("sessionShowingFiles", { shown: filteredFiles.length, total: totalFileCount })}
            </Typography>
          )}
          {isZoomed && (
            <Chip
              label={`${t("sessionInTimelineRange")} (${filesInZoomCount})`}
              size="small"
              color={filterByZoom ? "primary" : "default"}
              variant={filterByZoom ? "filled" : "outlined"}
              onClick={onToggleFilterByZoom}
            />
          )}
        </Stack>

        {totalFileCount > 3 && (
          <TextField
            size="small"
            placeholder={t("sessionFilterFiles")}
            value={search}
            onChange={(e) => {
              onSearchChange(e.target.value);
            }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" />
                  </InputAdornment>
                ),
              },
            }}
          />
        )}
      </Stack>

      {showStatusChips && (
        <Stack direction="row" gap={0.75} flexWrap="wrap">
          <Chip
            label={`${t("sessionFilterAll")} (${listBaseCount})`}
            size="small"
            color={statusFilter === "all" ? "primary" : "default"}
            variant={statusFilter === "all" ? "filled" : "outlined"}
            onClick={() => {
              onStatusFilterChange("all");
            }}
          />
          {statusCounts.ready > 0 && (
            <Chip
              label={`${t("sessionStatusReady")} (${statusCounts.ready})`}
              size="small"
              color={statusFilter === "ready" ? "success" : "default"}
              variant={statusFilter === "ready" ? "filled" : "outlined"}
              onClick={() => {
                onStatusFilterChange("ready");
              }}
            />
          )}
          {statusCounts.loading > 0 && (
            <Chip
              label={`${t("sessionStatusLoading")} (${statusCounts.loading})`}
              size="small"
              color={statusFilter === "loading" ? "warning" : "default"}
              variant={statusFilter === "loading" ? "filled" : "outlined"}
              onClick={() => {
                onStatusFilterChange("loading");
              }}
            />
          )}
          {statusCounts.error > 0 && (
            <Chip
              label={`${t("sessionStatusError")} (${statusCounts.error})`}
              size="small"
              color="error"
              variant={statusFilter === "error" ? "filled" : "outlined"}
              onClick={() => {
                onStatusFilterChange("error");
              }}
            />
          )}
        </Stack>
      )}

      {selection.selectedIds.size > 0 && (
        <div className={classes.selectionBar} data-testid="session-selection-bar">
          <Stack direction="row" alignItems="center" gap={0.5}>
            <Tooltip title={t("sessionClear")}>
              <IconButton
                size="small"
                aria-label={t("sessionClear")}
                onClick={selection.clearSelection}
              >
                <CloseIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Typography variant="body2" fontWeight={600}>
              {selection.selectedIds.size} {t("sessionSelected")}
            </Typography>
          </Stack>
          <Stack direction="row" alignItems="center" gap={0.75} flexWrap="wrap">
            {onZoomToSelection != undefined && (
              <Tooltip title={t("sessionZoomToSelection")}>
                <IconButton
                  size="small"
                  aria-label={t("sessionZoomToSelection")}
                  onClick={onZoomToSelection}
                >
                  <FitScreenIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            <Button
              size="small"
              variant="contained"
              startIcon={<OpenInNewIcon fontSize="small" />}
              onClick={() => {
                actions.openAsNewSession(selection.selectedIds);
              }}
            >
              {t("sessionOpenAsNew")}
            </Button>
            {actions.canCopySessionLink && (
              <Button
                size="small"
                variant="outlined"
                startIcon={<ContentCopyIcon fontSize="small" />}
                onClick={() => {
                  actions.copySessionLink(selection.selectedIds);
                }}
              >
                {t("sessionCopySessionLink")}
              </Button>
            )}
            {actions.canMutateFiles && (
              <Button
                size="small"
                variant="outlined"
                color="error"
                startIcon={<DeleteOutlineIcon fontSize="small" />}
                onClick={() => {
                  actions.removeFileIds(selection.selectedIds);
                  selection.clearSelection();
                }}
              >
                {t("sessionRemove")}
              </Button>
            )}
          </Stack>
        </div>
      )}

      <div ref={listScrollRef} className={classes.fileListScroll}>
        {filteredFiles.length === 0 ? (
          <div className={classes.emptyRangeState} data-testid="session-empty-range">
            <Typography variant="body2" fontWeight={600}>
              {isZoomed && filterByZoom
                ? `${t("sessionNoDataInRange")} ${fromInput} → ${toInput}`
                : t("sessionNoMatchingFiles")}
            </Typography>
            {isZoomed && filterByZoom && (
              <Button
                size="small"
                variant="outlined"
                startIcon={<ZoomOutMapIcon fontSize="small" />}
                onClick={onResetZoom}
              >
                {t("sessionResetZoom")}
              </Button>
            )}
          </div>
        ) : (
          <div
            style={{
              height: virtualizer.getTotalSize(),
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const item = filteredFiles[virtualRow.index]!;
              const { file } = item;
              const isSelected = selection.selectedIds.has(file.id);
              const copyTarget = file.location ?? file.name;
              return (
                <div
                  key={file.id}
                  role="button"
                  tabIndex={0}
                  className={cx(classes.fileRow, { [classes.fileRowSelected]: isSelected })}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    transform: `translateY(${virtualRow.start}px)`,
                    height: virtualRow.size,
                    cursor: "pointer",
                  }}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("button, input")) {
                      return;
                    }
                    onInspectFile(item);
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) {
                      return;
                    }
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onInspectFile(item);
                    }
                  }}
                >
                  {showSelect ? (
                    <Checkbox
                      size="small"
                      checked={isSelected}
                      onChange={() => {
                        selection.toggleFile(file.id);
                      }}
                      slotProps={{
                        input: { "aria-label": t("sessionSelectFile", { name: file.name }) },
                      }}
                    />
                  ) : (
                    <span />
                  )}

                  <Stack gap={0.25} style={{ minWidth: 0 }}>
                    <Stack direction="row" alignItems="center" gap={1}>
                      <div className={classes.fileName}>
                        <TextMiddleTruncate text={file.name} />
                      </div>
                      <Chip
                        label={
                          file.status === "ready"
                            ? t("sessionStatusReady")
                            : file.status === "loading"
                              ? t("sessionStatusLoading")
                              : t("sessionError")
                        }
                        color={statusChipColor(file.status)}
                        size="small"
                        variant="outlined"
                      />
                    </Stack>

                    {file.location != undefined && (
                      <Stack direction="row" alignItems="center" gap={0.5}>
                        <div className={classes.fileLocation}>
                          <TextMiddleTruncate text={file.location} />
                        </div>
                        <CopyButton size="small" getText={() => copyTarget} />
                      </Stack>
                    )}

                    {file.status === "loading" && file.startTime == undefined ? (
                      <Skeleton variant="text" width={180} height={16} />
                    ) : (
                      <Typography className={classes.fileMeta}>
                        {file.startTime != undefined
                          ? `${item.startLabel} → ${item.endLabel} (${item.durationLabel})`
                          : undefined}
                        {file.sizeBytes != undefined &&
                          `${file.startTime != undefined ? " · " : ""}${formatBytes(file.sizeBytes)}`}
                        {file.format != undefined &&
                          `${file.startTime != undefined || file.sizeBytes != undefined ? " · " : ""}${file.format}`}
                      </Typography>
                    )}

                    {file.errorMessage != undefined && (
                      <Typography variant="caption" color="error">
                        {file.errorMessage}
                      </Typography>
                    )}
                  </Stack>

                  {actions.canMutateFiles ? (
                    <Tooltip title={t("sessionRemoveFile")}>
                      <IconButton
                        size="small"
                        aria-label={`${t("sessionRemoveFile")} ${file.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          actions.removeFileIds(new Set([file.id]));
                        }}
                      >
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  ) : (
                    <span />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Stack>
  );
}
