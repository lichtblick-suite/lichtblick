// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";

import { Channel, MessageOrigin, MessageStreamDescriptor, Topic } from "@lichtblick/suite";

import { outputSettingsPath } from "./channelSettings";
import { advertisedChannels } from "./channels";

export type RenderStream = MessageStreamDescriptor & {
  channelId: string;
  /** Settings address shared by runtime actions and saved output overrides. */
  settingsPath: readonly string[];
  label: string;
  convertibleTo?: readonly string[];
  converterLabel?: string;
  defaultConfig?: unknown;
};

/** Runtime and persistence identity come from shared channel discovery. */
export function renderStreams(
  topics: readonly Topic[] | undefined,
  catalog?: readonly Channel[],
): RenderStream[] {
  const outputs: Omit<RenderStream, "settingsPath">[] = [];
  const channels = catalog ?? advertisedChannels(topics ?? []);
  for (const topic of topics ?? []) {
    const native = channels.find(
      (channel) =>
        channel.source.kind === "native" &&
        channel.topic === topic.name &&
        channel.schemaName === topic.schemaName &&
        (topic.channelId == undefined || channel.id === topic.channelId),
    );
    if (native == undefined) {
      continue;
    }
    const sameSchema = topics?.filter(
      (entry) => entry.name === topic.name && entry.schemaName === topic.schemaName,
    );
    const sourceChannelId = (sameSchema?.length ?? 0) > 1 ? topic.channelId : undefined;
    const channelIdentity = sourceChannelId == undefined ? {} : { sourceChannelId };
    const original: MessageOrigin = {
      kind: "original",
      sourceSchemaName: topic.schemaName,
      ...channelIdentity,
    };
    outputs.push({
      channelId: native.id,
      topic: topic.name,
      schemaName: topic.schemaName,
      origin: original,
      convertibleTo: topic.conversionOutputs == undefined ? topic.convertibleTo : undefined,
      label:
        sourceChannelId == undefined
          ? topic.schemaName
          : `${topic.schemaName} · channel ${sourceChannelId}`,
    });
    for (const conversion of topic.conversionOutputs ?? []) {
      const converted = channels.find(
        (channel) =>
          channel.topic === topic.name &&
          channel.source.kind === "converted" &&
          channel.source.inputChannelId === native.id &&
          channel.source.converterId === conversion.converterId,
      );
      if (converted == undefined) {
        continue;
      }
      const origin: MessageOrigin = {
        kind: "converted",
        sourceSchemaName: topic.schemaName,
        converterId: conversion.converterId,
        ...channelIdentity,
      };
      const converterName = conversion.displayName ?? conversion.converterId;
      const matchingConverters = new Set(
        topics
          ?.filter((entry) => entry.name === topic.name)
          .flatMap((entry) => entry.conversionOutputs ?? [])
          .filter((entry) => entry.schemaName === conversion.schemaName)
          .map((entry) => entry.converterId),
      );
      const converterSuffix = matchingConverters.size > 1 ? ` · ${converterName}` : "";
      const channelSuffix = sourceChannelId == undefined ? "" : ` · channel ${sourceChannelId}`;
      outputs.push({
        channelId: converted.id,
        topic: topic.name,
        schemaName: conversion.schemaName,
        origin,
        label: `${conversion.schemaName}${converterSuffix}${channelSuffix}`,
        converterLabel: `${converterName}${channelSuffix}`,
        defaultConfig: conversion.defaultConfig,
      });
    }
  }
  const unique = _.uniqBy(outputs, (output) => output.channelId);
  const counts = _.countBy(unique, (output) => output.topic);
  return unique.map((output) => ({
    ...output,
    settingsPath:
      output.origin.kind === "original" && counts[output.topic] === 1
        ? ["topics", output.topic]
        : outputSettingsPath(output),
  }));
}
