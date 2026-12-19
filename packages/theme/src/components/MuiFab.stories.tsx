// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Add20Filled, Edit20Filled, Heart20Filled, Toolbox20Filled } from "@fluentui/react-icons";
import { Fab, FabProps, Stack, useTheme } from "@mui/material";
import { Meta, StoryObj } from "@storybook/react-webpack5";

const variants: FabProps["variant"][] = ["circular", "extended"];
const sizes: FabProps["size"][] = ["small", "medium", "large"];
const colors: FabProps["color"][] = [
  "inherit",
  "primary",
  "secondary",
  "success",
  "error",
  "info",
  "warning",
];

export default {
  component: Fab,
  title: "Theme/Inputs/Floating Action Button",
  decorators: [
    function Decorator(Story) {
      const { spacing } = useTheme();
      return (
        <Stack
          direction="row"
          spacing={2}
          useFlexGap
          style={{ padding: spacing(2), justifyContent: "center", alignItems: "center" }}
        >
          <Story />
        </Stack>
      );
    },
  ],
  parameters: {
    colorScheme: "both-column",
  },
} satisfies Meta;

export const Default: StoryObj = {
  render: () => (
    <>
      <Fab color="primary" aria-label="add">
        <Add20Filled />
      </Fab>
      <Fab color="secondary" aria-label="edit">
        <Edit20Filled />
      </Fab>
      <Fab variant="extended">
        <Toolbox20Filled />
        Tools
      </Fab>
      <Fab disabled aria-label="like">
        <Heart20Filled />
      </Fab>
    </>
  ),
};

export const Colors: StoryObj = {
  render: () => (
    <>
      {colors.map((color) => (
        <Fab key={color} color={color} aria-label={color}>
          <Add20Filled />
        </Fab>
      ))}
    </>
  ),
};

export const SizesAndVariants: StoryObj = {
  render: () => (
    <Stack spacing={2} useFlexGap style={{ alignItems: "center" }}>
      {variants.map((variant) => (
        <Stack
          key={variant}
          direction="row"
          spacing={2}
          useFlexGap
          style={{ alignItems: "center" }}
        >
          {sizes.map((size) => (
            <Fab color="primary" key={size} {...{ size, variant }}>
              <Add20Filled />
              {variant === "extended" && "Extended"}
            </Fab>
          ))}
        </Stack>
      ))}
    </Stack>
  ),
};
