// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import AddIcon from "@mui/icons-material/Add";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import { Button, Divider, Typography } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { toSec } from "@lichtblick/rostime";
import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import Stack from "@lichtblick/suite-base/components/Stack";
import { PlayerPresence, PlayerSourceFile } from "@lichtblick/suite-base/players/types";

import { SessionExtensionSlot } from "./SessionExtensionSlot";
import { SessionFileDetailsDialog } from "./SessionFileDetailsDialog";
import { SessionFileList, StatusFilter } from "./SessionFileList";
import { useStyles } from "./SessionSettings.style";
import { SessionSummaryCard } from "./SessionSummaryCard";
import { TimelineCoverageBar } from "./TimelineCoverageBar";
import { useSessionActions } from "./hooks/useSessionActions";
import { useSessionFileSelection } from "./hooks/useSessionFileSelection";
import { useTimelineZoom } from "./hooks/useTimelineZoom";
import {
  computeTimelineCoverage,
  formatBytes,
  formatCompactDuration,
  NormalizedSourceFile,
} from "./utils/computeTimelineCoverage";

const EMPTY_FILES: readonly PlayerSourceFile[] = Object.freeze([]);

const selectPlayerName = (ctx: MessagePipelineContext) => ctx.playerState.name;
const selectPlayerPresence = (ctx: MessagePipelineContext) => ctx.playerState.presence;
const selectPlayerProfile = (ctx: MessagePipelineContext) => ctx.playerState.profile;
const selectPlayerAlerts = (ctx: MessagePipelineContext) => ctx.playerState.alerts;
const selectPlayerSourceFiles = (ctx: MessagePipelineContext) => ctx.playerState.sourceFiles;
const selectStartTime = (ctx: MessagePipelineContext) => ctx.playerState.activeData?.startTime;
const selectEndTime = (ctx: MessagePipelineContext) => ctx.playerState.activeData?.endTime;
const selectTopicCount = (ctx: MessagePipelineContext) =>
  ctx.playerState.activeData?.topics.length ?? 0;
const selectSeek = (ctx: MessagePipelineContext) => ctx.seekPlayback;

export function SessionSettings(): React.JSX.Element {
  const { t } = useTranslation("appSettings");
  const { classes } = useStyles();

  const playerName = useMessagePipeline(selectPlayerName);
  const playerPresence = useMessagePipeline(selectPlayerPresence);
  const playerProfile = useMessagePipeline(selectPlayerProfile);
  const playerAlerts = useMessagePipeline(selectPlayerAlerts);
  const sourceFiles = useMessagePipeline(selectPlayerSourceFiles) ?? EMPTY_FILES;
  const startTime = useMessagePipeline(selectStartTime);
  const endTime = useMessagePipeline(selectEndTime);
  const topicCount = useMessagePipeline(selectTopicCount);
  const seek = useMessagePipeline(selectSeek);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [filterByZoom, setFilterByZoom] = useState(false);
  const [inspectedFileId, setInspectedFileId] = useState<string | undefined>(undefined);

  useEffect(() => {
    setSearch("");
    setStatusFilter("all");
    setFilterByZoom(false);
    setInspectedFileId(undefined);
  }, [sourceFiles]);

  const sessionStartSec = startTime ? toSec(startTime) : 0;
  const sessionEndSec = endTime ? toSec(endTime) : 0;
  const sessionSpanSec = Math.max(0, sessionEndSec - sessionStartSec);

  const zoom = useTimelineZoom(sessionStartSec, sessionEndSec, sourceFiles);
  const actions = useSessionActions(sourceFiles);

  useEffect(() => {
    if (!zoom.isZoomed) {
      setFilterByZoom(false);
    }
  }, [zoom.isZoomed]);

  const coverage = useMemo(
    () => computeTimelineCoverage(sourceFiles, startTime, endTime),
    [sourceFiles, startTime, endTime],
  );

  const totalSizeLabel = useMemo(() => {
    let totalBytes = 0;
    let hasSize = false;
    for (const file of sourceFiles) {
      if (file.sizeBytes != undefined) {
        totalBytes += file.sizeBytes;
        hasSize = true;
      }
    }
    return hasSize ? formatBytes(totalBytes) : "—";
  }, [sourceFiles]);

  const filesInZoom = useMemo(() => {
    if (!zoom.isZoomed) {
      return coverage.normalizedFiles;
    }
    const result: NormalizedSourceFile[] = [];
    for (const item of coverage.normalizedFiles) {
      if (item.normEnd >= zoom.zoomStart && item.normStart <= zoom.zoomEnd) {
        result.push(item);
      }
    }
    return result;
  }, [coverage.normalizedFiles, zoom.isZoomed, zoom.zoomStart, zoom.zoomEnd]);

  const listBaseFiles = zoom.isZoomed && filterByZoom ? filesInZoom : coverage.normalizedFiles;

  const statusCounts = useMemo(() => {
    let ready = 0;
    let loading = 0;
    let error = 0;
    for (const item of listBaseFiles) {
      if (item.file.status === "ready") {
        ready += 1;
      } else if (item.file.status === "loading") {
        loading += 1;
      } else {
        error += 1;
      }
    }
    return { ready, loading, error };
  }, [listBaseFiles]);

  const filteredFiles = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (statusFilter === "all" && query.length === 0) {
      return listBaseFiles;
    }
    const result: NormalizedSourceFile[] = [];
    for (const item of listBaseFiles) {
      if (statusFilter !== "all" && item.file.status !== statusFilter) {
        continue;
      }
      if (
        query.length > 0 &&
        !item.file.name.toLowerCase().includes(query) &&
        !(item.file.location?.toLowerCase().includes(query) ?? false)
      ) {
        continue;
      }
      result.push(item);
    }
    return result;
  }, [listBaseFiles, search, statusFilter]);

  const selection = useSessionFileSelection(filteredFiles, sourceFiles);

  const inspectedItem = useMemo(() => {
    if (inspectedFileId == undefined) {
      return undefined;
    }
    for (const item of coverage.normalizedFiles) {
      if (item.file.id === inspectedFileId) {
        return item;
      }
    }
    return undefined;
  }, [coverage.normalizedFiles, inspectedFileId]);

  if (playerPresence === PlayerPresence.NOT_PRESENT) {
    return (
      <div className={classes.emptyState} data-testid="session-empty-state">
        <FolderOpenIcon fontSize="large" color="disabled" />
        <Typography variant="subtitle1" fontWeight={600}>
          {t("sessionNoActive")}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t("sessionNoActiveDescription")}
        </Typography>
        <Button
          variant="contained"
          size="small"
          startIcon={<AddIcon />}
          onClick={actions.openDataSourceDialog}
        >
          {t("sessionOpenFiles")}
        </Button>
        <SessionExtensionSlot
          slot="emptyState"
          sourceFiles={sourceFiles}
          startTime={startTime}
          endTime={endTime}
          profile={playerProfile}
          presence={playerPresence}
        />
      </div>
    );
  }

  const isLoading =
    playerPresence === PlayerPresence.INITIALIZING ||
    playerPresence === PlayerPresence.RECONNECTING ||
    playerPresence === PlayerPresence.BUFFERING;
  const hasError =
    playerPresence === PlayerPresence.ERROR ||
    (playerAlerts?.some((alert) => alert.severity === "error") ?? false);

  const isOfflineSession = seek != undefined;
  const slotStartTime = isOfflineSession ? startTime : undefined;
  const slotEndTime = isOfflineSession ? endTime : undefined;

  return (
    <Stack gap={2} data-testid="session-settings">
      <SessionSummaryCard
        title={
          sourceFiles.length > 0
            ? (sourceFiles[0]?.format ?? t("sessionFiles"))
            : (playerName ?? t("sessionActive"))
        }
        profile={playerProfile}
        alertCount={playerAlerts?.length ?? 0}
        hasError={hasError}
        isLoading={isLoading}
        fileCount={sourceFiles.length}
        totalSizeLabel={totalSizeLabel}
        durationLabel={
          isOfflineSession && sessionSpanSec > 0 ? formatCompactDuration(sessionSpanSec) : "—"
        }
        topicCount={topicCount}
        actions={actions}
      />

      <SessionExtensionSlot
        slot="summary"
        sourceFiles={sourceFiles}
        startTime={slotStartTime}
        endTime={slotEndTime}
        profile={playerProfile}
        presence={playerPresence}
      />

      {sourceFiles.length > 1 && sessionSpanSec > 0 && (
        <TimelineCoverageBar
          coverage={coverage}
          filesInZoom={filesInZoom}
          selectedIds={selection.selectedIds}
          errorCountInZoom={statusCounts.error}
          zoom={zoom}
        />
      )}

      {sourceFiles.length > 0 && (
        <>
          <Divider />
          <SessionFileList
            totalFileCount={sourceFiles.length}
            filesInZoomCount={filesInZoom.length}
            listBaseCount={listBaseFiles.length}
            filteredFiles={filteredFiles}
            statusCounts={statusCounts}
            search={search}
            onSearchChange={setSearch}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            isZoomed={zoom.isZoomed}
            filterByZoom={filterByZoom}
            onToggleFilterByZoom={() => {
              setFilterByZoom((prev) => !prev);
            }}
            fromInput={zoom.fromInput}
            toInput={zoom.toInput}
            onResetZoom={zoom.resetZoom}
            onZoomToSelection={
              sourceFiles.length > 1 && sessionSpanSec > 0
                ? () => {
                    let minStart = 1;
                    let maxEnd = 0;
                    for (const item of coverage.normalizedFiles) {
                      if (selection.selectedIds.has(item.file.id)) {
                        if (item.normStart < minStart) {
                          minStart = item.normStart;
                        }
                        if (item.normEnd > maxEnd) {
                          maxEnd = item.normEnd;
                        }
                      }
                    }
                    if (maxEnd > minStart) {
                      zoom.zoomToRange(minStart, maxEnd);
                    }
                  }
                : undefined
            }
            onInspectFile={(item) => {
              setInspectedFileId(item.file.id);
            }}
            selection={selection}
            actions={actions}
          />
        </>
      )}

      <SessionExtensionSlot
        slot="content"
        sourceFiles={sourceFiles}
        startTime={slotStartTime}
        endTime={slotEndTime}
        profile={playerProfile}
        presence={playerPresence}
      />

      <SessionFileDetailsDialog
        item={inspectedItem}
        sourceFiles={sourceFiles}
        startTime={startTime}
        endTime={endTime}
        profile={playerProfile}
        presence={playerPresence}
        onClose={() => {
          setInspectedFileId(undefined);
        }}
        onOpenInNewTab={(fileId) => {
          actions.openAsNewSession(new Set([fileId]));
        }}
      />
    </Stack>
  );
}
