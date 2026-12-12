// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import AddIcon from "@mui/icons-material/Add";
import RefreshIcon from "@mui/icons-material/Refresh";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import { Button, Chip, IconButton, Tooltip, Typography } from "@mui/material";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import Stack from "@lichtblick/suite-base/components/Stack";

import { useStyles } from "./SessionSettings.style";
import { SessionActions } from "./hooks/useSessionActions";

type SessionSummaryCardProps = {
  title: string;
  profile: string | undefined;
  alertCount: number;
  hasError: boolean;
  isLoading: boolean;
  fileCount: number;
  totalSizeLabel: string;
  durationLabel: string;
  topicCount: number;
  actions: SessionActions;
};

export function SessionSummaryCard(props: SessionSummaryCardProps): React.JSX.Element {
  const {
    title,
    profile,
    alertCount,
    hasError,
    isLoading,
    fileCount,
    totalSizeLabel,
    durationLabel,
    topicCount,
    actions,
  } = props;

  const { t } = useTranslation("appSettings");
  const { classes, cx } = useStyles();
  const fileInputRef = useRef<HTMLInputElement | ReactNull>(ReactNull);

  const handleAddClick = () => {
    if (actions.canAddLocalFiles) {
      fileInputRef.current?.click();
    } else {
      actions.openDataSourceDialog();
    }
  };

  return (
    <div className={classes.summaryCard}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={actions.acceptedFileTypes}
        style={{ display: "none" }}
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) {
            actions.addLocalFiles(event.target.files);
          }
          event.target.value = "";
        }}
      />

      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        gap={1}
        flexWrap="wrap"
      >
        <Stack direction="row" alignItems="center" gap={1} style={{ minWidth: 0 }}>
          <span
            className={cx(classes.statusDot, {
              [classes.statusError]: hasError,
              [classes.statusLoading]: !hasError && isLoading,
              [classes.statusActive]: !hasError && !isLoading,
            })}
          />
          <Typography variant="subtitle2" fontWeight={600} noWrap>
            {title}
          </Typography>
          {profile != undefined && profile.length > 0 && (
            <Chip label={profile} size="small" variant="outlined" />
          )}
          {alertCount > 0 && (
            <Chip
              icon={<WarningAmberIcon />}
              label={`${alertCount} ${alertCount === 1 ? t("sessionAlert") : t("sessionAlerts")}`}
              size="small"
              color={hasError ? "error" : "warning"}
              variant="outlined"
            />
          )}
        </Stack>

        <Stack direction="row" alignItems="center" gap={0.75}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<AddIcon fontSize="small" />}
            onClick={handleAddClick}
          >
            {t("sessionAddFiles")}
          </Button>
          {actions.canReload && (
            <Tooltip title={t("sessionReload")}>
              <IconButton
                size="small"
                aria-label={t("sessionReload")}
                onClick={actions.reloadSession}
              >
                <RefreshIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {actions.canClose && (
            <Button size="small" color="error" onClick={actions.closeSession}>
              {t("sessionClose")}
            </Button>
          )}
        </Stack>
      </Stack>

      <div className={classes.kpiGrid}>
        {fileCount > 0 && (
          <div className={classes.kpiBox}>
            <div className={classes.kpiLabel}>{t("sessionFiles")}</div>
            <div className={classes.kpiValue}>{fileCount}</div>
          </div>
        )}
        {fileCount > 0 && (
          <div className={classes.kpiBox}>
            <div className={classes.kpiLabel}>{t("sessionTotalSize")}</div>
            <div className={classes.kpiValue}>{totalSizeLabel}</div>
          </div>
        )}
        <div className={classes.kpiBox}>
          <div className={classes.kpiLabel}>{t("sessionDuration")}</div>
          <div className={classes.kpiValue}>{durationLabel}</div>
        </div>
        <div className={classes.kpiBox}>
          <div className={classes.kpiLabel}>{t("sessionTopics")}</div>
          <div className={classes.kpiValue}>{topicCount}</div>
        </div>
      </div>
    </div>
  );
}
