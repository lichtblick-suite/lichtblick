// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Immutable, MessageEvent } from "@lichtblick/suite";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { PlayerAlert } from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { getConverterId } from "@lichtblick/suite-base/util/channelSettings";
import { messageChannelId } from "@lichtblick/suite-base/util/channels";

export type ConversionChannel = {
  id: string;
  inputId: string;
  inputTopic: string;
  topics: string[];
  converter: Immutable<InstalledMessageConverter>;
  config: Record<string, unknown>;
};

/** Caches converted events for one timeline using the registered callbacks. */
export class ChannelExecution {
  readonly #results = new Map<string, WeakMap<Immutable<MessageEvent>, readonly MessageEvent[]>>();

  public constructor(
    public readonly variables: Readonly<GlobalVariables>,
    public readonly emitAlert: (alert: PlayerAlert) => void,
  ) {}

  public process(
    event: Immutable<MessageEvent>,
    channels: readonly ConversionChannel[],
  ): MessageEvent[] {
    const outputs: MessageEvent[] = [];
    for (const channel of channels) {
      // Aliases are views of one physical input. Convert its original view once.
      if (messageChannelId(event) !== channel.inputId || event.topic !== channel.inputTopic) {
        continue;
      }
      let results = this.#results.get(channel.id);
      const cached = results?.get(event);
      if (cached != undefined) {
        outputs.push(...cached);
        continue;
      }
      const converted: MessageEvent[] = [];
      try {
        if (results == undefined) {
          results = new WeakMap();
          this.#results.set(channel.id, results);
        }
        const value = channel.converter.converter(
          event.message,
          { ...event, topicConfig: channel.config },
          this.variables,
          {
            emitAlert: (alert) => {
              this.emitAlert(alert);
            },
          },
        );
        if (value != undefined) {
          for (const topic of channel.topics) {
            converted.push(
              Object.freeze({
                ...event,
                topic,
                channelId: channel.id,
                schemaName: channel.converter.toSchemaName,
                message: value,
                originalMessageEvent: event,
                topicConfig: channel.config,
                origin: {
                  kind: "converted" as const,
                  sourceSchemaName: event.schemaName,
                  converterId: getConverterId(channel.converter),
                },
              }),
            );
          }
        }
      } catch (error) {
        this.emitAlert({
          severity: "error",
          message: `Conversion failed for channel ${channel.id}`,
          error: error instanceof Error ? error : new Error(String(error)),
        });
      }
      results?.set(event, converted);
      outputs.push(...converted);
    }
    return outputs;
  }

  public remove(channelId: string): void {
    this.#results.delete(channelId);
  }
}
