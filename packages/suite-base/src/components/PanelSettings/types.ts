// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { SvgIconProps } from "@mui/material";

import { PanelSettings } from "@lichtblick/suite";
import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import { ImmutableSettingsTree } from "@lichtblick/suite-base/context/PanelStateContext";
import { ConversionSettingsConflict } from "@lichtblick/suite-base/util/sharedConversionSettings";

export type ExtensionSettings = Record<string, Record<string, PanelSettings<unknown>>>;

export type BuildSettingsTreeProps = {
  config: Record<string, unknown> | undefined;
  extensionSettings: ExtensionSettings;
  messagePipelineState: () => MessagePipelineContext;
  panelType: string | undefined;
  settingsTree: ImmutableSettingsTree | undefined;
  messageConverters?: readonly import("@lichtblick/suite-base/types/messageConverters").InstalledMessageConverter[];
  conversionSettings?: Readonly<Record<string, Record<string, unknown>>>;
  conversionConflicts?: Readonly<Record<string, ConversionSettingsConflict[]>>;
  legacyTopicPaths?: boolean;
  setConversionSettings?: (payload: { channelId: string; config: Record<string, unknown> }) => void;
};

export type ActionMenuProps = {
  allowShare: boolean;
  onReset: () => void;
  onShare: () => void;
  fontSize?: SvgIconProps["fontSize"];
};
