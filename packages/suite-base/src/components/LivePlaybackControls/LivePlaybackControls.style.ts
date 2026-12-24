// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { makeStyles } from "tss-react/mui";

export const useStyles = makeStyles()((theme) => ({
  root: {
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(1),
    padding: theme.spacing(0.5, 1),
    position: "relative",
    backgroundColor: theme.palette.background.paper,
    borderTop: `1px solid ${theme.palette.divider}`,
    zIndex: 100000,
  },
  side: {
    display: "flex",
    alignItems: "center",
    flex: 1,
    gap: theme.spacing(0.75),
  },
  indicator: {
    width: 8,
    height: 8,
    borderRadius: "50%",
    backgroundColor: theme.palette.success.main,
  },
  indicatorPaused: {
    backgroundColor: theme.palette.warning.main,
  },
  indicatorNotConnected: {
    backgroundColor: theme.palette.text.disabled,
  },
  label: {
    fontWeight: theme.typography.fontWeightMedium,
    textTransform: "uppercase",
  },
}));
