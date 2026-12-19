// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { AlertProps, AlertTitle, Alert as MuiAlert, Stack, useTheme } from "@mui/material";
import { Meta, StoryObj } from "@storybook/react-webpack5";

const severities = ["error", "info", "success", "warning", "primary"] as AlertProps["severity"][];

export default {
  component: MuiAlert,
  title: "Theme/Feedback/Alert",
  args: {
    showTitle: false,
  },
  decorators: [
    function Decorator(_, { args: { showTitle, ...args } }) {
      const { spacing } = useTheme();
      return (
        <Stack spacing={2} useFlexGap style={{ padding: spacing(2) }}>
          {severities.map((severity) => (
            <MuiAlert key={severity} variant={args.variant} severity={severity}>
              {showTitle === true && <AlertTitle>{severity}</AlertTitle>}
              This is a {severity} alert — check it out!
            </MuiAlert>
          ))}
        </Stack>
      );
    },
  ],
} as Meta<AlertProps & { showTitle?: boolean }>;

type Story = StoryObj<AlertProps & { showTitle?: boolean }>;

export const StandardVariant: Story = {
  args: { variant: "standard" },
};

export const OutlinedVariant: Story = {
  args: { variant: "outlined" },
};

export const FilledVariant: Story = {
  args: { variant: "filled" },
};

export const Description: Story = {
  args: { showTitle: true },
};
