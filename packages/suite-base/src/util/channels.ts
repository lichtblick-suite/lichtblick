// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  Channel,
  Immutable,
  MessageEvent,
  Subscription,
  Topic as ExtensionTopic,
} from "@lichtblick/suite";
import { Topic } from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { getConverterId } from "@lichtblick/suite-base/util/channelSettings";

/** Legacy sources expose one logical channel per topic and schema. */
export function nativeChannelId(topic: string, schemaName: string | undefined): string {
  return JSON.stringify(["native", topic, schemaName ?? ""])!;
}

export function messageChannelId(
  event: Pick<MessageEvent, "topic" | "schemaName" | "channelId">,
): string {
  return event.channelId ?? nativeChannelId(event.topic, event.schemaName);
}

export function convertedChannelId(inputChannelId: string, converterId: string): string {
  return JSON.stringify(["converted", inputChannelId, converterId])!;
}

/** Logical identity for renderer events from hosts that omit channel IDs. */
export function logicalOutputChannelId(
  event: Pick<MessageEvent, "topic" | "schemaName" | "origin">,
): string {
  return event.origin?.kind === "converted"
    ? convertedChannelId(
        nativeChannelId(event.topic, event.origin.sourceSchemaName),
        event.origin.converterId,
      )
    : nativeChannelId(event.topic, event.schemaName);
}

/** Renderer grouping uses advertised IDs, including virtual outputs, before logical fallback. */
export function messageOutputChannelId(
  event: Pick<MessageEvent, "topic" | "schemaName" | "origin" | "channelId">,
): string {
  return event.channelId ?? logicalOutputChannelId(event);
}

/** Channel discovery from the conversion metadata advertised to panels. */
export function advertisedChannels(topics: readonly ExtensionTopic[]): Channel[] {
  return topics.flatMap((topic) => {
    const id = topic.channelId ?? nativeChannelId(topic.name, topic.schemaName);
    return [
      { id, topic: topic.name, schemaName: topic.schemaName, source: { kind: "native" as const } },
      ...(topic.conversionOutputs ?? []).map((output) => ({
        id: convertedChannelId(id, output.converterId),
        topic: topic.name,
        schemaName: output.schemaName,
        source: { kind: "converted" as const, inputChannelId: id, converterId: output.converterId },
      })),
    ];
  });
}

export function channelCatalog(
  topics: readonly Topic[],
  converters: readonly InstalledMessageConverter[] = [],
): Channel[] {
  const channels = advertisedChannels(
    topics.map((topic) => ({
      name: topic.name,
      schemaName: topic.schemaName ?? "",
      channelId: topic.channelId,
      conversionOutputs: converters
        .filter((converter) => converter.fromSchemaName === topic.schemaName)
        .map((converter) => ({
          converterId: getConverterId(converter),
          schemaName: converter.toSchemaName,
        })),
    })),
  );
  return [
    ...new Map(
      channels.map((channel) => [JSON.stringify([channel.topic, channel.id]), channel]),
    ).values(),
  ];
}

/** Resolve virtual selections to native input subscriptions. Unknown IDs never fall back. */
export function resolveChannelSubscription(
  subscription: Immutable<Subscription>,
  channels: readonly Channel[],
): Subscription | undefined {
  if (subscription.channelId == undefined) {
    return subscription;
  }
  const channel = channels.find(
    (entry) => entry.id === subscription.channelId && entry.topic === subscription.topic,
  );
  if (channel == undefined) {
    return undefined;
  }
  return channel.source.kind === "native"
    ? { ...subscription, convertTo: undefined, converterId: undefined }
    : {
        ...subscription,
        channelId: channel.source.inputChannelId,
        convertTo: channel.schemaName,
        converterId: channel.source.converterId,
      };
}

export function matchesChannel(
  event: Pick<MessageEvent, "topic" | "schemaName" | "channelId">,
  subscription: { topic: string; channelIds?: readonly string[] },
): boolean {
  return (
    event.topic === subscription.topic &&
    (subscription.channelIds == undefined ||
      subscription.channelIds.includes(messageChannelId(event)))
  );
}
