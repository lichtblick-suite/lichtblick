// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";

import {
  Immutable,
  MessageStreamDescriptor,
  SettingsTree,
  SettingsTreeAction,
  SettingsTreeNode,
  SettingsTreeNodes,
} from "@lichtblick/suite";
import { getTopicToSchemaNameMap } from "@lichtblick/suite-base/components/MessagePipeline/selectors";
import { BuildSettingsTreeProps } from "@lichtblick/suite-base/components/PanelSettings/types";
import {
  getConverterId,
  outputSettingsPath,
  withSettingsPath,
} from "@lichtblick/suite-base/util/channelSettings";
import { channelCatalog } from "@lichtblick/suite-base/util/channels";
import { maybeCast } from "@lichtblick/suite-base/util/maybeCast";
import { ConversionSettingsConflict } from "@lichtblick/suite-base/util/sharedConversionSettings";

const conflictActionId = ({ panelId, topic }: ConversionSettingsConflict) =>
  `share-conversion:${JSON.stringify([panelId, topic ?? ""])}`;

export const buildSettingsTree = ({
  config,
  extensionSettings,
  messagePipelineState,
  panelType,
  settingsTree,
  messageConverters,
  conversionSettings,
  conversionConflicts,
  setConversionSettings,
  legacyTopicPaths,
}: BuildSettingsTreeProps): Immutable<SettingsTree> | undefined => {
  if (panelType == undefined || settingsTree == undefined) {
    return undefined;
  }

  if (settingsTree.messageStreams != undefined) {
    const nodes = _.cloneDeep(settingsTree.nodes) as SettingsTreeNodes;
    const handlers: ((action: SettingsTreeAction) => boolean)[] = [];
    for (const descriptor of settingsTree.messageStreams) {
      if (descriptor.origin.kind !== "converted" || descriptor.channelId == undefined) {
        continue;
      }
      const converterId = descriptor.origin.converterId;
      const settings = messageConverters?.find(
        (converter) => getConverterId(converter) === converterId,
      )?.panelSettings?.[panelType];
      if (settings == undefined) {
        continue;
      }
      const path =
        legacyTopicPaths === true ? ["topics", descriptor.topic] : outputSettingsPath(descriptor);
      const topicNode = nodes.topics?.children?.[descriptor.topic];
      const outputNode = path.length === 2 ? topicNode : topicNode?.children?.[path[2]!];
      if (outputNode != undefined) {
        const effectiveConfig: Record<string, unknown> = _.merge(
          {},
          settings.defaultConfig,
          conversionSettings?.[descriptor.channelId],
        );
        const converterNode = _.cloneDeep(settings.settings(effectiveConfig));
        const annotateFields = (node: SettingsTreeNode) => {
          for (const field of Object.values(node.fields ?? {})) {
            if (field != undefined) {
              field.help =
                `${field.help ?? ""}\nShared conversion setting. Changes affect all panels subscribed to this channel.`.trim();
            }
          }
          for (const child of Object.values(node.children ?? {})) {
            if (child != undefined) {
              annotateFields(child);
            }
          }
        };
        annotateFields(converterNode);
        _.merge(outputNode, converterNode);
        const conflicts = conversionConflicts?.[descriptor.channelId];
        if (conflicts != undefined) {
          outputNode.error =
            "Panels have different conversion settings. Choose which settings to share.";
          outputNode.actions = [
            ...(outputNode.actions ?? []),
            ...conflicts.map((candidate) => ({
              type: "action" as const,
              id: conflictActionId(candidate),
              label: `Use settings from ${candidate.panelId}${candidate.topic == undefined ? "" : ` (${candidate.topic})`} for all panels`,
            })),
          ];
        }
        handlers.push((action) => {
          const actionPath = action.payload.path;
          if (
            setConversionSettings == undefined ||
            !path.every((part, i) => actionPath[i] === part)
          ) {
            return false;
          }
          if (
            action.action === "perform-node-action" &&
            action.payload.id.startsWith("share-conversion:")
          ) {
            const candidate = conflicts?.find(
              (entry) => action.payload.id === conflictActionId(entry),
            );
            if (candidate == undefined) {
              return false;
            }
            setConversionSettings({
              channelId: descriptor.channelId!,
              config: _.cloneDeep(candidate.config),
            });
            return true;
          }
          const relativePath = actionPath.slice(path.length);
          let node: SettingsTreeNode | undefined = converterNode;
          const nodePath = action.action === "update" ? relativePath.slice(0, -1) : relativePath;
          for (const segment of nodePath) {
            node = node?.children?.[segment];
          }
          const ownsAction =
            action.action === "update"
              ? node?.fields?.[relativePath.at(-1)!] != undefined
              : action.action === "perform-node-action" &&
                node?.actions?.some(
                  (entry) => entry.type === "action" && entry.id === action.payload.id,
                ) === true;
          if (!ownsAction) {
            return false;
          }
          const updatedConfig = _.cloneDeep(effectiveConfig);
          settings.handler(
            withSettingsPath(action, ["topics", descriptor.topic, ...relativePath]),
            updatedConfig,
          );
          setConversionSettings({
            channelId: descriptor.channelId!,
            config: updatedConfig,
          });
          return true;
        });
      }
    }
    return {
      ...settingsTree,
      nodes,
      actionHandler: (action) => {
        if (!handlers.some((handler) => handler(action))) {
          settingsTree.actionHandler(action);
        }
      },
    };
  }

  const topicToSchemaNameMap = getTopicToSchemaNameMap(messagePipelineState());
  const topics = Object.keys(settingsTree.nodes.topics?.children ?? {});
  const topicsConfig = maybeCast<{ topics: Record<string, unknown> }>(config)?.topics;
  const topicsSettings = topics.reduce<Record<string, SettingsTreeNode | undefined>>(
    (acc, topic) => {
      const schemaName = topicToSchemaNameMap[topic];
      if (schemaName != undefined) {
        acc[topic] = extensionSettings[panelType]?.[schemaName]?.settings(topicsConfig?.[topic]);
      }
      return acc;
    },
    {},
  );

  const legacyTree: Immutable<SettingsTree> = {
    ...settingsTree,
    nodes: {
      ...settingsTree.nodes,
      topics: {
        ...settingsTree.nodes.topics,
        children: _.merge({}, settingsTree.nodes.topics?.children, topicsSettings),
      },
    },
  };
  const convertedChannels = channelCatalog(
    messagePipelineState().sortedTopics,
    messageConverters,
  ).filter((channel) => channel.source.kind === "converted");
  const legacyStreams: MessageStreamDescriptor[] = [];
  for (const channel of convertedChannels) {
    if (
      channel.source.kind !== "converted" ||
      convertedChannels.filter((other) => other.topic === channel.topic).length !== 1
    ) {
      continue;
    }
    const converterId = channel.source.converterId;
    const converter = messageConverters?.find((entry) => getConverterId(entry) === converterId);
    legacyStreams.push({
      channelId: channel.id,
      topic: channel.topic,
      schemaName: channel.schemaName,
      origin: {
        kind: "converted",
        converterId,
        sourceSchemaName: converter?.fromSchemaName ?? "",
      },
    });
  }
  if (legacyStreams.length === 0) {
    return legacyTree;
  }
  return buildSettingsTree({
    config,
    extensionSettings,
    messagePipelineState,
    panelType,
    settingsTree: { ...legacyTree, messageStreams: legacyStreams },
    messageConverters,
    conversionSettings,
    conversionConflicts,
    setConversionSettings,
    legacyTopicPaths: true,
  });
};
