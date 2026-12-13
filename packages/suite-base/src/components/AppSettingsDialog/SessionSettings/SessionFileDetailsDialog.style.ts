// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { makeStyles } from "tss-react/mui";

import { customTypography } from "@lichtblick/theme";

export const useStyles = makeStyles()((theme) => ({
  dialogTitle: {
    "&&": {
      display: "flex",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: theme.spacing(1.5),
      padding: theme.spacing(2, 2.5, 1.5),
      borderBottom: `1px solid ${theme.palette.divider}`,
    },
  },
  titleText: {
    fontWeight: 600,
    fontSize: theme.typography.subtitle1.fontSize,
    minWidth: 0,
  },
  dialogContent: {
    "&&": {
      padding: theme.spacing(2, 2.5),
    },
  },
  dialogActions: {
    "&&": {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: theme.spacing(1.5, 2.5),
      borderTop: `1px solid ${theme.palette.divider}`,
    },
  },
  locationRow: {
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.5, 1),
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.background.default,
    border: `1px solid ${theme.palette.divider}`,
    fontSize: theme.typography.caption.fontSize,
    color: theme.palette.text.secondary,
    fontFamily: customTypography.fontMonospace,
  },
  locationText: {
    flex: 1,
    minWidth: 0,
  },
  statsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    gap: theme.spacing(1),
  },
  statBox: {
    padding: theme.spacing(1, 1.25),
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.background.default,
    border: `1px solid ${theme.palette.divider}`,
  },
  statLabel: {
    fontSize: theme.typography.caption.fontSize,
    color: theme.palette.text.secondary,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  statValue: {
    fontSize: theme.typography.subtitle2.fontSize,
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "150px minmax(0, 1fr)",
    rowGap: theme.spacing(0.75),
    columnGap: theme.spacing(1.5),
    alignItems: "baseline",
  },
  kvKey: {
    fontSize: theme.typography.caption.fontSize,
    color: theme.palette.text.secondary,
  },
  kvVal: {
    fontSize: theme.typography.body2.fontSize,
    fontFamily: customTypography.fontMonospace,
    overflowWrap: "anywhere",
    fontVariantNumeric: "tabular-nums",
  },
  accordion: {
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: `${theme.shape.borderRadius}px !important`,
    boxShadow: "none",
    "&::before": {
      display: "none",
    },
  },
}));
