// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";

import { Immutable, MessageStreamDescriptor, SettingsTreeAction } from "@lichtblick/suite";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";

export type ChannelSettingsConfig = {
  topics?: Readonly<Record<string, unknown>>;
  channelSettings?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

export function getConverterId(converter: Immutable<InstalledMessageConverter>): string {
  return (
    converter.converterId ??
    JSON.stringify([
      converter.extensionId ?? "",
      converter.id ?? [converter.fromSchemaName, converter.toSchemaName],
    ])!
  );
}

/** Preserve the action discriminator when adapting output paths for legacy handlers. */
export function withSettingsPath(
  action: SettingsTreeAction,
  path: readonly string[],
): SettingsTreeAction {
  switch (action.action) {
    case "update":
      return { ...action, payload: { ...action.payload, path } };
    case "perform-node-action":
      return { ...action, payload: { ...action.payload, path } };
    case "reorder-node":
      return { ...action, payload: { ...action.payload, path } };
  }
}

export function outputSettingsPath(descriptor: Immutable<MessageStreamDescriptor>): string[] {
  return descriptor.channelId == undefined
    ? ["topics", descriptor.topic]
    : ["topics", descriptor.topic, descriptor.channelId];
}

/** Always return independent mutable settings; reading never writes to the layout. */
export function resolveOutputConfig(
  config: ChannelSettingsConfig | undefined,
  descriptor: Immutable<MessageStreamDescriptor>,
  defaults?: unknown,
  panelDefaults?: unknown,
): Record<string, unknown> {
  const override =
    descriptor.channelId == undefined
      ? undefined
      : config?.channelSettings?.[descriptor.topic]?.[descriptor.channelId];
  return _.merge(
    {},
    panelDefaults,
    defaults,
    override == undefined ? config?.topics?.[descriptor.topic] : undefined,
    override,
  );
}
