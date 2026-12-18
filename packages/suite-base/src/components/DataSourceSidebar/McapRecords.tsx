// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import DownloadIcon from "@mui/icons-material/Download";
import { Divider, IconButton, Stack, Typography } from "@mui/material";
import { useSnackbar } from "notistack";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import { formatByteSize } from "@lichtblick/den/format";
import EmptyState from "@lichtblick/suite-base/components/EmptyState";
import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import { PlayerStateActiveData } from "@lichtblick/suite-base/players/types";
import { downloadFiles } from "@lichtblick/suite-base/util/download";
import { formatTimeRaw } from "@lichtblick/suite-base/util/time";

const useStyles = makeStyles()((theme) => ({
  record: { padding: theme.spacing(1.5), overflowWrap: "anywhere" },
  fields: { margin: 0 },
  field: { paddingTop: theme.spacing(0.5) },
  attachment: { minWidth: 0, overflowWrap: "anywhere" },
}));

// Records keep their object identity for the lifetime of the source, even when names repeat.
const recordKeys = new WeakMap<object, number>();
let nextRecordKey = 0;
function recordKey(record: object): number {
  let key = recordKeys.get(record);
  if (key == undefined) {
    key = nextRecordKey;
    nextRecordKey += 1;
    recordKeys.set(record, key);
  }
  return key;
}

const selectMetadata = (ctx: MessagePipelineContext) => ctx.getMetadata();
const selectAttachments = (ctx: MessagePipelineContext) => ctx.playerState.activeData?.attachments;

export function MetadataList(): React.JSX.Element {
  const { classes } = useStyles();
  const { t } = useTranslation("dataSourceInfo");
  const records = useMessagePipeline(selectMetadata);
  if (records.length === 0) {
    return <EmptyState>{t("noMetadata")}</EmptyState>;
  }
  return (
    <Stack divider={<Divider />}>
      {records.map((record) => (
        <section key={recordKey(record)} className={classes.record}>
          <Typography variant="subtitle2">{record.name}</Typography>
          <dl className={classes.fields}>
            {Object.entries(record.metadata).map(([key, value]) => (
              <div className={classes.field} key={key}>
                <Typography component="dt" variant="caption" color="text.secondary">
                  {key}
                </Typography>
                <Typography component="dd" variant="body2" margin={0} whiteSpace="pre-wrap">
                  {value}
                </Typography>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Stack>
  );
}

type Attachment = NonNullable<PlayerStateActiveData["attachments"]>[number];

function AttachmentRow({ attachment }: Readonly<{ attachment: Attachment }>): React.JSX.Element {
  const { classes } = useStyles();
  const { t } = useTranslation("dataSourceInfo");
  const { enqueueSnackbar } = useSnackbar();
  const [loading, setLoading] = useState(false);
  const download = async () => {
    setLoading(true);
    try {
      downloadFiles([{ blob: await attachment.getData(), fileName: attachment.name }]);
    } catch (error) {
      enqueueSnackbar(
        t("downloadAttachmentError", { fileName: attachment.name, error: String(error) }),
        { variant: "error" },
      );
    } finally {
      setLoading(false);
    }
  };
  return (
    <Stack direction="row" alignItems="flex-start" justifyContent="space-between" padding={1.5}>
      <Stack className={classes.attachment}>
        <Typography variant="subtitle2">{attachment.name}</Typography>
        <Typography variant="body2">
          {[attachment.mediaType, formatByteSize(attachment.size)].filter(Boolean).join(" · ")}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {t("attachmentLogTime", { time: formatTimeRaw(attachment.logTime) })}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {t("attachmentCreationTime", { time: formatTimeRaw(attachment.createTime) })}
        </Typography>
      </Stack>
      <IconButton
        size="small"
        aria-label={t("downloadAttachment", { fileName: attachment.name })}
        disabled={loading}
        onClick={() => void download()}
      >
        <DownloadIcon fontSize="small" />
      </IconButton>
    </Stack>
  );
}

export function AttachmentList(): React.JSX.Element {
  const { t } = useTranslation("dataSourceInfo");
  const attachments = useMessagePipeline(selectAttachments);
  if (attachments == undefined || attachments.length === 0) {
    return <EmptyState>{t("noAttachments")}</EmptyState>;
  }
  return (
    <Stack divider={<Divider />}>
      {attachments.map((attachment) => (
        <AttachmentRow key={recordKey(attachment)} attachment={attachment} />
      ))}
    </Stack>
  );
}
