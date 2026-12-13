// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import CloseIcon from "@mui/icons-material/Close";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Typography,
} from "@mui/material";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { Time, toDate } from "@lichtblick/rostime";
import CopyButton from "@lichtblick/suite-base/components/CopyButton";
import Stack from "@lichtblick/suite-base/components/Stack";
import TextMiddleTruncate from "@lichtblick/suite-base/components/TextMiddleTruncate";
import {
  PlayerPresence,
  PlayerSourceFile,
  PlayerSourceFileStatus,
} from "@lichtblick/suite-base/players/types";

import { SessionExtensionSlot } from "./SessionExtensionSlot";
import { useStyles } from "./SessionFileDetailsDialog.style";
import { formatBytes, NormalizedSourceFile } from "./utils/computeTimelineCoverage";

type SessionFileDetailsDialogProps = {
  item: NormalizedSourceFile | undefined;
  sourceFiles: readonly PlayerSourceFile[];
  startTime: Time | undefined;
  endTime: Time | undefined;
  profile: string | undefined;
  presence: PlayerPresence;
  onClose: () => void;
  onOpenInNewTab: (fileId: string) => void;
};

function statusColor(status: PlayerSourceFileStatus): "success" | "warning" | "error" {
  switch (status) {
    case "ready":
      return "success";
    case "loading":
      return "warning";
    case "error":
      return "error";
  }
}

function formatUtcTimestamp(time: Time | undefined): string {
  if (!time) {
    return "—";
  }
  return toDate(time).toISOString().replace("T", " ").replace("Z", " UTC");
}

export function SessionFileDetailsDialog(
  props: Readonly<SessionFileDetailsDialogProps>,
): React.JSX.Element | ReactNull {
  const { item, sourceFiles, startTime, endTime, profile, presence, onClose, onOpenInNewTab } =
    props;
  const { t } = useTranslation("appSettings");
  const { classes } = useStyles();

  if (!item) {
    return ReactNull;
  }

  const { file, durationLabel } = item;
  const { mcapInfo, metadata } = file;
  const copyLocation = file.location ?? file.name;

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={onClose}
      data-testid="session-file-details-dialog"
    >
      <DialogTitle className={classes.dialogTitle}>
        <Stack gap={0.75} style={{ minWidth: 0, flex: 1 }}>
          <Stack direction="row" alignItems="center" gap={0.75} flexWrap="wrap">
            <div className={classes.titleText}>
              <TextMiddleTruncate text={file.name} />
            </div>
            <Chip
              label={file.status}
              color={statusColor(file.status)}
              size="small"
              variant="outlined"
            />
            {file.format != undefined && (
              <Chip label={file.format} size="small" variant="outlined" />
            )}
            {mcapInfo?.profile != undefined && (
              <Chip label={mcapInfo.profile} size="small" variant="outlined" />
            )}
          </Stack>
          {file.location != undefined && (
            <div className={classes.locationRow}>
              <div className={classes.locationText}>
                <TextMiddleTruncate text={file.location} />
              </div>
              <CopyButton size="small" getText={() => copyLocation} />
            </div>
          )}
        </Stack>
        <IconButton size="small" aria-label={t("sessionClose")} onClick={onClose}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>

      <DialogContent className={classes.dialogContent}>
        <Stack gap={2}>
          {file.errorMessage != undefined && <Alert severity="error">{file.errorMessage}</Alert>}

          <div className={classes.statsGrid}>
            <div className={classes.statBox}>
              <div className={classes.statLabel}>{t("sessionFileSize")}</div>
              <div className={classes.statValue}>
                {file.sizeBytes != undefined ? formatBytes(file.sizeBytes) : "—"}
              </div>
            </div>
            <div className={classes.statBox}>
              <div className={classes.statLabel}>{t("sessionDuration")}</div>
              <div className={classes.statValue}>{durationLabel}</div>
            </div>
            <div className={classes.statBox}>
              <div className={classes.statLabel}>{t("sessionMessages")}</div>
              <div className={classes.statValue}>
                {mcapInfo?.messageCount != undefined ? mcapInfo.messageCount.toLocaleString() : "—"}
              </div>
            </div>
            <div className={classes.statBox}>
              <div className={classes.statLabel}>{t("sessionTopics")}</div>
              <div className={classes.statValue}>{mcapInfo ? mcapInfo.topicCount : "—"}</div>
            </div>
          </div>

          <Stack gap={1}>
            <Typography variant="caption" color="text.secondary" fontWeight={600}>
              {t("sessionRecordingDetails")}
            </Typography>
            <div className={classes.kvGrid}>
              <span className={classes.kvKey}>{t("sessionStartTime")}</span>
              <span className={classes.kvVal}>{formatUtcTimestamp(file.startTime)}</span>
              <span className={classes.kvKey}>{t("sessionEndTime")}</span>
              <span className={classes.kvVal}>{formatUtcTimestamp(file.endTime)}</span>
              {mcapInfo && (
                <>
                  <span className={classes.kvKey}>{t("sessionWriterLibrary")}</span>
                  <span className={classes.kvVal}>{mcapInfo.library ?? "—"}</span>
                  <span className={classes.kvKey}>{t("sessionChunksCompression")}</span>
                  <span className={classes.kvVal}>
                    {t("sessionChunksCount", { count: mcapInfo.chunkCount.toLocaleString() })} ·{" "}
                    {mcapInfo.compressions.length > 0
                      ? mcapInfo.compressions.join(", ")
                      : t("sessionUncompressed")}
                  </span>
                  <span className={classes.kvKey}>{t("sessionSchemasAttachments")}</span>
                  <span className={classes.kvVal}>
                    {t("sessionSchemasCount", { count: mcapInfo.schemaCount })} ·{" "}
                    {t("sessionAttachmentsCount", {
                      count: mcapInfo.attachmentCount ?? "—",
                    })}{" "}
                    ·{" "}
                    {t("sessionMetadataCount", {
                      count: mcapInfo.metadataCount ?? "—",
                    })}
                  </span>
                </>
              )}
            </div>
          </Stack>

          {metadata != undefined && metadata.length > 0 && (
            <>
              <Divider />
              <Stack gap={1}>
                <Typography variant="caption" color="text.secondary" fontWeight={600}>
                  {t("sessionMetadataRecords")} ({metadata.length})
                </Typography>
                {metadata.map((record, idx) => (
                  <Accordion
                    key={`${record.name}-${idx}`}
                    defaultExpanded={metadata.length <= 2}
                    className={classes.accordion}
                  >
                    <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                      <Typography variant="body2" fontWeight={600}>
                        {record.name}
                      </Typography>
                    </AccordionSummary>
                    <AccordionDetails>
                      <div className={classes.kvGrid}>
                        {Object.entries(record.metadata).map(([k, v]) => (
                          <Fragment key={k}>
                            <span className={classes.kvKey}>{k}</span>
                            <span className={classes.kvVal}>{v}</span>
                          </Fragment>
                        ))}
                      </div>
                    </AccordionDetails>
                  </Accordion>
                ))}
              </Stack>
            </>
          )}

          <SessionExtensionSlot
            slot="fileDetails"
            sourceFiles={sourceFiles}
            selectedFile={file}
            startTime={startTime}
            endTime={endTime}
            profile={profile}
            presence={presence}
          />
        </Stack>
      </DialogContent>

      <DialogActions className={classes.dialogActions}>
        <Button
          size="small"
          variant="outlined"
          startIcon={<OpenInNewIcon fontSize="small" />}
          onClick={() => {
            onOpenInNewTab(file.id);
          }}
        >
          {t("sessionOpenFileInNewTab")}
        </Button>
        <Button size="small" variant="contained" onClick={onClose}>
          {t("sessionClose")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
