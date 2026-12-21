// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";

import { Channel, Immutable, SettingsTreeNode } from "@lichtblick/suite";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { ChannelSettingsConfig, getConverterId } from "@lichtblick/suite-base/util/channelSettings";
import { getPanelTypeFromId } from "@lichtblick/suite-base/util/layout";

export type ConversionSettingsConflict = {
  panelId: string;
  topic?: string;
  config: Record<string, unknown>;
};

function fieldKeys(node: Immutable<SettingsTreeNode>): string[] {
  return [
    ...Object.keys(node.fields ?? {}),
    ...Object.values(node.children ?? {}).flatMap((child) =>
      child == undefined ? [] : fieldKeys(child),
    ),
  ];
}

/** Resolve old panel configuration without allowing panel order to choose shared behavior. */
export function resolveSharedConversionSettings(
  layout: Immutable<LayoutData> | undefined,
  channels: readonly Channel[],
  converters: readonly Immutable<InstalledMessageConverter>[],
): {
  settings: Record<string, Record<string, unknown>>;
  conflicts: Record<string, ConversionSettingsConflict[]>;
} {
  const settings = _.cloneDeep(layout?.conversionSettings ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const conflicts: Record<string, ConversionSettingsConflict[]> = {};
  for (const views of Object.values(_.groupBy(channels, (channel) => channel.id))) {
    const channel = views[0]!;
    if (channel.source.kind !== "converted") {
      continue;
    }
    const converterId = channel.source.converterId;
    const converter = converters.find((entry) => getConverterId(entry) === converterId);
    const defaults = _.merge(
      {},
      ...Object.values(converter?.panelSettings ?? {}).map(
        (definition) => definition.defaultConfig,
      ),
    );
    if (settings[channel.id] != undefined) {
      settings[channel.id] = _.merge({}, defaults, settings[channel.id]);
      continue;
    }
    const candidates: ConversionSettingsConflict[] = [];
    for (const [panelId, panelConfig] of Object.entries(layout?.configById ?? {})) {
      const definition = converter?.panelSettings?.[getPanelTypeFromId(panelId)];
      if (definition == undefined) {
        continue;
      }
      const keys = new Set([
        ...Object.keys(definition.defaultConfig ?? {}),
        ...fieldKeys(definition.settings(_.cloneDeep(definition.defaultConfig ?? {}))),
      ]);
      const config = panelConfig as ChannelSettingsConfig;
      for (const view of views) {
        const saved =
          config.channelSettings?.[view.topic]?.[channel.id] ?? config.topics?.[view.topic];
        if (!_.isPlainObject(saved)) {
          continue;
        }
        const values = _.pick(saved, [...keys]);
        if (Object.keys(values).length > 0) {
          candidates.push({
            panelId,
            ...(views.length > 1 ? { topic: view.topic } : {}),
            config: _.merge({}, defaults, values),
          });
        }
      }
    }
    if (candidates.some((candidate) => !_.isEqual(candidate.config, candidates[0]?.config))) {
      conflicts[channel.id] = candidates;
    } else {
      settings[channel.id] = _.cloneDeep(candidates[0]?.config ?? defaults);
    }
  }
  return { settings, conflicts };
}
