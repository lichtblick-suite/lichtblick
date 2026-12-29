// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ClockAlarm20Regular,
  Delete12Regular,
  Delete16Regular,
  Delete20Regular,
  Delete28Regular,
  Fingerprint20Regular,
  ShoppingBag20Regular,
} from "@fluentui/react-icons";
import { IconButtonProps, IconButton as MuiIconButton, Stack, useTheme } from "@mui/material";
import { Meta, StoryObj } from "@storybook/react-webpack5";

const colors: IconButtonProps["color"][] = [
  "inherit",
  "primary",
  "secondary",
  "success",
  "error",
  "info",
  "warning",
];

export default {
  component: MuiIconButton,
  title: "Theme/Inputs/Icon Button",
  args: {},
  decorators: [
    function Decorator(Story) {
      const { spacing } = useTheme();
      return (
        <Stack
          direction="row"
          style={{ padding: spacing(2), justifyContent: "center", alignItems: "center" }}
        >
          <Story />
        </Stack>
      );
    },
  ],
} as Meta<typeof MuiIconButton>;

export const Default: StoryObj = {
  render: () => (
    <>
      <MuiIconButton aria-label="delete">
        <Delete20Regular />
      </MuiIconButton>
      <MuiIconButton aria-label="delete" disabled color="primary">
        <Delete20Regular />
      </MuiIconButton>
      <MuiIconButton color="secondary" aria-label="add an alarm">
        <ClockAlarm20Regular />
      </MuiIconButton>
      <MuiIconButton color="primary" aria-label="add to shopping cart">
        <ShoppingBag20Regular />
      </MuiIconButton>
    </>
  ),
};

export const Sizes: StoryObj = {
  render: () => (
    <>
      <MuiIconButton aria-label="delete" size="small">
        <Delete12Regular />
      </MuiIconButton>
      <MuiIconButton aria-label="delete" size="small">
        <Delete16Regular />
      </MuiIconButton>
      <MuiIconButton aria-label="delete" size="large">
        <Delete20Regular />
      </MuiIconButton>
      <MuiIconButton aria-label="delete" size="large">
        <Delete28Regular />
      </MuiIconButton>
    </>
  ),
};

export const Color: StoryObj = {
  render: () => (
    <>
      {colors.map((color) => (
        <MuiIconButton {...{ color }} key={color}>
          <Fingerprint20Regular />
        </MuiIconButton>
      ))}
    </>
  ),
};
