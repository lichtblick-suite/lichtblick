// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Stack, Typography, useTheme } from "@mui/material";
import { StoryObj } from "@storybook/react-webpack5";

export default {
  title: "Theme/Palette",
};

const swatchLabel = {
  display: "flex",
  width: 32,
  alignItems: "center",
  justifyContent: "center",
};
const swatch = { ...swatchLabel, height: 32 };

export const Palette: StoryObj = {
  render: function Story() {
    const theme = useTheme();
    return (
      <Stack
        spacing={6}
        useFlexGap
        style={{
          height: "100%",
          width: "100%",
          flexWrap: "wrap",
          padding: theme.spacing(2),
          backgroundColor: theme.palette.background.paper,
        }}
      >
        <Stack direction="row" spacing={6} useFlexGap>
          <Stack spacing={1} useFlexGap>
            <Typography variant="overline">Palette</Typography>
            <Stack direction="row" spacing={1} useFlexGap style={{ alignItems: "center" }}>
              {["dark", "main", "light"].map((variant) => (
                <div key={variant} style={swatchLabel}>
                  {variant}
                </div>
              ))}
            </Stack>
            {(["primary", "secondary", "error", "warning", "info", "success"] as const).map(
              (color) => (
                <Stack
                  key={color}
                  direction="row"
                  spacing={1}
                  useFlexGap
                  style={{ alignItems: "center" }}
                >
                  {(["dark", "main", "light"] as const).map((variant) => (
                    <div
                      key={`${color}.${variant}`}
                      style={{
                        ...swatch,
                        backgroundColor: theme.palette[color][variant],
                        color: theme.palette[color].contrastText,
                      }}
                    >
                      Aa
                    </div>
                  ))}
                  {color}
                </Stack>
              ),
            )}
          </Stack>

          <Stack spacing={1} useFlexGap>
            <Typography variant="overline">Action</Typography>
            {(["hover", "focus", "selected", "disabled", "active"] as const).map((color) => (
              <Stack
                direction="row"
                key={color}
                spacing={1}
                useFlexGap
                style={{ alignItems: "center" }}
              >
                <div style={{ ...swatch, backgroundColor: theme.palette.action[color] }}>Aa</div>
                {color}
              </Stack>
            ))}
          </Stack>

          <Stack spacing={1} useFlexGap>
            <Typography variant="overline">Background</Typography>
            {Object.entries(theme.palette.background).map(([key, backgroundColor]) => (
              <Stack
                key={key}
                direction="row"
                spacing={1}
                useFlexGap
                style={{ alignItems: "center" }}
              >
                <div
                  style={{
                    ...swatch,
                    backgroundColor,
                    border: `1px solid ${theme.palette.divider}`,
                  }}
                >
                  Aa
                </div>
                <div style={{ ...swatch, backgroundColor, boxShadow: theme.shadows[8] }}>Aa</div>
                {key}
              </Stack>
            ))}
          </Stack>
        </Stack>

        <Stack spacing={1} useFlexGap>
          <Typography variant="overline">Grey (with Divider border)</Typography>
          <Stack spacing={1} useFlexGap direction="row" style={{ alignItems: "center" }}>
            {Object.entries(theme.palette.grey).map(([key, backgroundColor]) => (
              <Stack key={key} spacing={1} useFlexGap style={{ alignItems: "center" }}>
                <div
                  style={{
                    ...swatch,
                    backgroundColor,
                    border: `1px solid ${theme.palette.divider}`,
                  }}
                >
                  Aa
                </div>
                {key}
              </Stack>
            ))}
          </Stack>
        </Stack>
      </Stack>
    );
  },
};
