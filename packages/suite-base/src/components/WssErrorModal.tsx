// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import CloseIcon from "@mui/icons-material/Close";
import { Dialog, DialogContent, DialogTitle, IconButton, Typography } from "@mui/material";
import { useState } from "react";
import { makeStyles } from "tss-react/mui";

import { Immutable } from "@lichtblick/suite";
import Stack from "@lichtblick/suite-base/components/Stack";
import { PlayerAlert } from "@lichtblick/suite-base/players/types";

import WssErrorModalScreenshot from "./WssErrorModal.png";

const useStyles = makeStyles()({
  image: {
    maxWidth: "24rem",
  },
  dialogTitle: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
});

export default function WssErrorModal(
  props: Readonly<Immutable<{ playerAlerts?: PlayerAlert[] }>>,
): React.JSX.Element {
  const { playerAlerts } = props;
  const { classes } = useStyles();

  const [open, setOpen] = useState(true);
  const [hasDismissedWssErrorModal, setHasDismissedWssErrorModal] = useState(false);

  const handleClose = () => {
    setOpen(false);
    setHasDismissedWssErrorModal(true);
  };

  const hasWssConnectionProblem = playerAlerts?.find(
    (alert) => alert.severity === "error" && alert.message === "Insecure WebSocket connection",
  );

  if (hasDismissedWssErrorModal || !hasWssConnectionProblem) {
    return <></>;
  }

  return (
    <Dialog open={open} onClose={handleClose}>
      <DialogTitle className={classes.dialogTitle}>
        WebSocket SSL Error
        <IconButton
          onClick={() => {
            setOpen(false);
          }}
          edge="end"
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        <Stack gap={2}>
          <Typography variant="body1" color="text.secondary">
            By default, Chrome prevents a secure <code>https://</code> page from connecting to an
            insecure <code>ws://</code> WebSocket server. To allow the connection, enable
            &quot;Unsafe Scripts&quot; for this page.
          </Typography>
          <Typography variant="body1" color="text.secondary">
            Click the shield icon at the end of your address bar, and then click &quot;Load Unsafe
            Scripts.&quot;
          </Typography>
          <img src={WssErrorModalScreenshot} alt="WSS screenshot" className={classes.image} />
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
