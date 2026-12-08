// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";

import { compare, Time } from "@lichtblick/rostime";
import { Immutable, MessageEvent, ParameterValue } from "@lichtblick/suite";
import { mergeSubscriptions } from "@lichtblick/suite-base/components/MessagePipeline/subscriptions";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import {
  GetBackfillMessagesArgs,
  IteratorResult,
} from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";
import {
  Player,
  PlayerAlert,
  PlayerState,
  SubscribePayload,
  Topic,
  MessageBlock,
  InternalSubscribePayload,
} from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { getConverterId } from "@lichtblick/suite-base/util/channelSettings";
import {
  channelCatalog,
  convertedChannelId,
  matchesChannel,
  messageChannelId,
  nativeChannelId,
} from "@lichtblick/suite-base/util/channels";
import { resolveSharedConversionSettings } from "@lichtblick/suite-base/util/sharedConversionSettings";

import { ChannelExecution, ConversionChannel } from "./ChannelExecution";

type RangeOptions = NonNullable<Parameters<Player["getBatchIterator"]>[1]>;
type History = {
  results: Readonly<IteratorResult>[];
  iterator: AsyncIterableIterator<Readonly<IteratorResult>>;
  pending?: Promise<void>;
  done: boolean;
  readers: number;
};

/** Publishes converted channels before the message pipeline distributes events to panels. */
export class ConversionPlayer implements Player {
  readonly #player: Player;
  #converters: readonly Immutable<InstalledMessageConverter>[] = [];
  #topics: readonly Topic[] = [];
  #layout?: Immutable<LayoutData>;
  #variables: GlobalVariables = {};
  #channels: ConversionChannel[] = [];
  #subscriptions: Immutable<InternalSubscribePayload[]> = [];
  #upstream: Immutable<InternalSubscribePayload[]> = [];
  #settings: Record<string, Record<string, unknown>> = {};
  #conflicts: string[] = [];
  #alerts: PlayerAlert[] = [];
  #execution = this.#newExecution();
  #listener?: (state: PlayerState) => Promise<void>;
  #lastState?: PlayerState;
  #sourceSeekTime?: number;
  #sourcePlayerId?: string;
  #generation = 0;
  #historyRevision = 0;
  #snapshots = new Map<string, MessageEvent[]>();
  #history = new Map<string, History>();
  #preload?: {
    inputs: readonly (MessageBlock | undefined)[];
    outputs: (MessageBlock | undefined)[];
    execution: ChannelExecution;
    selection: string;
  };
  #queue: Promise<void> = Promise.resolve();
  #closed = false;

  public constructor(player: Player) {
    this.#player = player;
  }

  public setConverters(converters: readonly Immutable<InstalledMessageConverter>[]): void {
    if (this.#converters === converters) {
      return;
    }
    this.#converters = converters;
    this.#updateChannels();
    this.#invalidate();
    this.#reemit();
  }

  public setLayout(layout: Immutable<LayoutData> | undefined): void {
    this.#layout = layout;
    if (this.#updateChannels()) {
      this.#invalidate();
      this.#reemit();
    }
  }

  #newExecution(): ChannelExecution {
    return new ChannelExecution(this.#variables, (alert) => {
      this.#alerts.push(alert);
    });
  }

  #updateChannels(): boolean {
    const catalog = channelCatalog(this.#topics, this.#converters);
    const { settings, conflicts } = resolveSharedConversionSettings(
      this.#layout,
      catalog,
      this.#converters,
    );
    const changed =
      !_.isEqual(settings, this.#settings) || !_.isEqual(Object.keys(conflicts), this.#conflicts);
    this.#settings = changed ? settings : this.#settings;
    this.#conflicts = Object.keys(conflicts);
    const definitions = new Map<string, ConversionChannel>();
    for (const topic of this.#topics) {
      const inputId =
        topic.channelId ?? nativeChannelId(topic.aliasedFromName ?? topic.name, topic.schemaName);
      for (const converter of this.#converters) {
        if (converter.fromSchemaName !== topic.schemaName) {
          continue;
        }
        const id = convertedChannelId(inputId, getConverterId(converter));
        if (this.#conflicts.includes(id)) {
          continue;
        }
        const existing = definitions.get(id);
        if (existing != undefined) {
          existing.topics.push(topic.name);
        } else {
          definitions.set(id, {
            id,
            inputId,
            inputTopic: topic.aliasedFromName ?? topic.name,
            topics: [topic.name],
            converter,
            config: this.#settings[id] ?? {},
          });
        }
      }
    }
    this.#channels = [...definitions.values()];
    this.#updateUpstream();
    return changed;
  }

  #activeChannels(): ConversionChannel[] {
    return this.#channels.filter((channel) =>
      this.#subscriptions.some(
        (subscription) =>
          channel.topics.includes(subscription.topic) &&
          subscription.channelIds?.includes(channel.id) === true,
      ),
    );
  }

  #updateUpstream(): void {
    const resolved: InternalSubscribePayload[] = [];
    for (const subscription of this.#subscriptions) {
      if (subscription.channelIds == undefined) {
        resolved.push({
          ...subscription,
          channelIds: undefined,
          fields: subscription.fields == undefined ? undefined : [...subscription.fields],
        });
        continue;
      }
      const nativeIds = new Set(
        this.#topics
          .filter((topic) => topic.name === subscription.topic)
          .map((topic) => topic.channelId ?? nativeChannelId(topic.name, topic.schemaName)),
      );
      const ids = subscription.channelIds.filter((id) => nativeIds.has(id));
      if (ids.length > 0) {
        resolved.push({
          ...subscription,
          channelIds: ids,
          fields: subscription.fields == undefined ? undefined : [...subscription.fields],
        });
      }
      for (const channel of this.#channels) {
        if (
          !channel.topics.includes(subscription.topic) ||
          !subscription.channelIds.includes(channel.id)
        ) {
          continue;
        }
        const samplingRequest =
          channel.converter.supportsLatestPerRenderTick === true
            ? subscription.samplingRequest
            : undefined;
        resolved.push({
          topic: channel.inputTopic,
          channelIds: [channel.inputId],
          preloadType: subscription.preloadType ?? "partial",
          samplingRequest,
          samplingAuthorized:
            samplingRequest == undefined ? undefined : subscription.samplingAuthorized,
        });
      }
    }
    const next = mergeSubscriptions(resolved);
    if (!_.isEqual(next, this.#upstream)) {
      this.#upstream = next;
      this.#player.setSubscriptions(next);
    }
  }

  #invalidate(): void {
    this.#execution = this.#newExecution();
    this.#preload = undefined;
    for (const history of this.#history.values()) {
      void history.iterator.return?.();
    }
    this.#history.clear();
    this.#snapshots.clear();
    this.#historyRevision++;
    this.#generation = Math.max(Date.now(), this.#generation + 1);
  }

  #reemit(): void {
    const state = this.#lastState;
    if (state?.activeData?.isPlaying === false) {
      this.#enqueue(state);
    }
  }

  #enqueue(state: PlayerState): void {
    this.#queue = this.#queue.then(async () => {
      if (!this.#closed) {
        await this.#emit(state);
      }
    });
  }

  public setListener(listener: (state: PlayerState) => Promise<void>): void {
    this.#listener = listener;
    this.#player.setListener(async (state) => {
      this.#enqueue(state);
      await this.#queue;
    });
  }

  public setSubscriptions(subscriptions: Immutable<SubscribePayload[]>): void {
    if (_.isEqual(subscriptions, this.#subscriptions)) {
      return;
    }
    const previous = this.#activeChannels();
    this.#subscriptions = subscriptions;
    const active = new Set(this.#activeChannels().map((channel) => channel.id));
    for (const channel of previous) {
      if (!active.has(channel.id)) {
        this.#execution.remove(channel.id);
        this.#snapshots.delete(channel.id);
      }
    }
    this.#updateUpstream();
    this.#reemit();
  }

  async #emit(state: PlayerState): Promise<void> {
    const active = state.activeData;
    this.#lastState = state;
    if (active == undefined) {
      await this.#listener?.(state);
      return;
    }
    if (
      this.#sourceSeekTime !== active.lastSeekTime ||
      this.#sourcePlayerId !== state.playerId ||
      this.#topics !== active.topics
    ) {
      const sourceChanged = this.#sourcePlayerId !== state.playerId;
      const didSeek = this.#sourceSeekTime !== active.lastSeekTime;
      this.#sourceSeekTime = active.lastSeekTime;
      this.#sourcePlayerId = state.playerId;
      this.#topics = active.topics;
      const changed = this.#updateChannels();
      if (sourceChanged || changed) {
        this.#invalidate();
      } else if (didSeek) {
        this.#snapshots.clear();
        this.#generation = Math.max(Date.now(), this.#generation + 1);
      }
    }
    const channels = this.#activeChannels();
    const converted: MessageEvent[] = [];
    for (const event of active.messages) {
      converted.push(...this.#execution.process(event, channels));
    }
    this.#remember(converted);
    const messages = [...active.messages, ...converted].sort((a, b) =>
      compare(a.receiveTime, b.receiveTime),
    );
    const progress = this.#convertProgress(state, channels);
    const conflicts = this.#conflicts.map((id): PlayerAlert => ({
      severity: "error",
      message: `Converted channel ${id} has conflicting legacy settings. Choose shared conversion settings before using it.`,
    }));
    await this.#listener?.({
      ...state,
      alerts: [...(state.alerts ?? []), ...conflicts, ...this.#alerts.splice(0)],
      progress,
      activeData: {
        ...active,
        messages,
        lastSeekTime: this.#generation !== 0 ? this.#generation : active.lastSeekTime,
      },
    });
  }

  #convertProgress(
    state: PlayerState,
    channels: readonly ConversionChannel[],
  ): PlayerState["progress"] {
    const cache = state.progress.messageCache;
    if (cache == undefined || channels.length === 0) {
      return state.progress;
    }
    const inputs = cache.blocks;
    const selection = JSON.stringify(channels.map((channel) => channel.id))!;
    let preload = this.#preload;
    if (
      preload?.selection !== selection ||
      preload.inputs.some((block, index) => block !== inputs[index])
    ) {
      preload = {
        inputs: [],
        outputs: [],
        execution: this.#newExecution(),
        selection,
      };
    }
    for (let index = preload.inputs.length; index < inputs.length; index++) {
      const block = inputs[index];
      if (block == undefined) {
        preload.outputs.push(undefined);
        continue;
      }
      const messagesByTopic: Record<string, MessageEvent[]> = {};
      const messages = Object.values(block.messagesByTopic)
        .flat()
        .sort((a, b) => compare(a.receiveTime, b.receiveTime));
      for (const event of messages) {
        for (const output of [event, ...preload.execution.process(event, channels)]) {
          (messagesByTopic[output.topic] ??= []).push(output);
        }
      }
      preload.outputs.push({ ...block, messagesByTopic });
    }
    preload.inputs = inputs;
    this.#preload = preload;
    return {
      ...state.progress,
      messageCache: { ...cache, blocks: [...preload.outputs] },
    };
  }

  #remember(events: readonly MessageEvent[]): void {
    const batches = new Map<string, MessageEvent[]>();
    for (const event of events) {
      const id = messageChannelId(event);
      const batch = batches.get(id) ?? [];
      batch.push(event);
      batches.set(id, batch);
    }
    for (const [id, batch] of batches) {
      this.#snapshots.set(id, batch);
    }
  }

  public getSubscriptionSnapshot(
    subscription: Immutable<SubscribePayload>,
  ): readonly MessageEvent[] | undefined {
    const ids = subscription.channelIds;
    if (
      ids == undefined ||
      ids.length === 0 ||
      !ids.every((id) => this.#channels.some((channel) => channel.id === id))
    ) {
      return undefined;
    }
    if (!ids.every((id) => this.#snapshots.has(id))) {
      return undefined;
    }
    return ids
      .flatMap((id) => this.#snapshots.get(id) ?? [])
      .filter((event) => event.topic === subscription.topic)
      .sort((a, b) => compare(a.receiveTime, b.receiveTime));
  }

  public getBatchIterator(
    topic: string,
    options?: RangeOptions,
  ): AsyncIterableIterator<Readonly<IteratorResult>> | undefined {
    const requestedIds =
      options?.channelIds ?? (options?.channelId == undefined ? undefined : [options.channelId]);
    const channels = this.#channels.filter(
      (channel) => channel.topics.includes(topic) && requestedIds?.includes(channel.id) === true,
    );
    if (channels.length === 0) {
      if (requestedIds != undefined && requestedIds.length !== 1) {
        const iterator = this.#player.getBatchIterator(topic, options);
        if (iterator == undefined) {
          return undefined;
        }
        return (async function* () {
          for await (const result of iterator) {
            if (
              result.type !== "message-event" ||
              matchesChannel(result.msgEvent, {
                topic,
                channelIds: requestedIds,
              })
            ) {
              yield result;
            }
          }
        })();
      }
      const id = requestedIds?.[0];
      if (
        id != undefined &&
        !this.#topics.some(
          (entry) =>
            entry.name === topic &&
            (entry.channelId ?? nativeChannelId(entry.name, entry.schemaName)) === id,
        )
      ) {
        return undefined;
      }
      return this.#player.getBatchIterator(topic, {
        ...options,
        channelId: id,
      });
    }
    const key = JSON.stringify([
      topic,
      requestedIds,
      options?.start,
      options?.end,
      this.#historyRevision,
    ])!;
    let history = this.#history.get(key);
    if (history == undefined) {
      const iterator = this.#iterateConverted(topic, channels, options, requestedIds ?? []);
      history = { results: [], iterator, done: false, readers: 0 };
      this.#history.set(key, history);
      // Completed queries can be reconstructed later without retaining their output indefinitely.
      if (this.#history.size > 8) {
        const oldest = [...this.#history].find(
          ([, entry]) => entry.readers === 0 && entry !== history,
        );
        if (oldest != undefined) {
          this.#history.delete(oldest[0]);
          void oldest[1].iterator.return?.();
        }
      }
    }
    const shared = history;
    const revision = this.#historyRevision;
    const isCurrent = () => revision === this.#historyRevision;
    return (async function* () {
      shared.readers++;
      try {
        let index = 0;
        for (;;) {
          if (!isCurrent()) {
            return;
          }
          if (index < shared.results.length) {
            yield shared.results[index++]!;
            continue;
          }
          if (shared.done) {
            return;
          }
          shared.pending ??= shared.iterator
            .next()
            .then((next) => {
              if (next.done === true) {
                shared.done = true;
              } else {
                shared.results.push(next.value);
              }
            })
            .finally(() => {
              shared.pending = undefined;
            });
          await shared.pending;
        }
      } finally {
        shared.readers--;
      }
    })();
  }

  async *#iterateConverted(
    topic: string,
    channels: readonly ConversionChannel[],
    options: RangeOptions | undefined,
    requestedIds: readonly string[],
  ): AsyncIterableIterator<Readonly<IteratorResult>> {
    const execution = this.#newExecution();
    const inputMap = new Map<string, Pick<ConversionChannel, "inputId" | "inputTopic">>(
      channels.map((channel) => [channel.inputId, channel]),
    );
    for (const native of this.#topics) {
      const inputId =
        native.channelId ??
        nativeChannelId(native.aliasedFromName ?? native.name, native.schemaName);
      if (native.name === topic && requestedIds.includes(inputId)) {
        inputMap.set(inputId, {
          inputId,
          inputTopic: native.aliasedFromName ?? native.name,
        });
      }
    }
    const inputs = [...inputMap.values()];
    const iterators = inputs.map((channel) =>
      this.#player.getBatchIterator(channel.inputTopic, {
        channelId: channel.inputId,
        end: options?.end,
      }),
    );
    try {
      const pending = await Promise.all(iterators.map(async (iterator) => await iterator?.next()));
      for (;;) {
        let selected = -1;
        for (let index = 0; index < pending.length; index++) {
          const entry = pending[index];
          if (entry == undefined || entry.done === true) {
            continue;
          }
          const previous = selected < 0 ? undefined : pending[selected];
          if (
            previous?.done !== false ||
            entry.value.type !== "message-event" ||
            (previous.value.type === "message-event" &&
              compare(entry.value.msgEvent.receiveTime, previous.value.msgEvent.receiveTime) < 0)
          ) {
            selected = index;
          }
        }
        if (selected < 0) {
          return;
        }
        const next = pending[selected]!;
        if (next.done === true) {
          return;
        }
        const result = next.value;
        if (result.type === "message-event") {
          const outputs = execution.process(result.msgEvent, channels);
          if (
            options?.start == undefined ||
            compare(result.msgEvent.receiveTime, options.start) >= 0
          ) {
            for (const event of [result.msgEvent, ...outputs]) {
              if (matchesChannel(event, { topic, channelIds: requestedIds })) {
                yield { type: "message-event", msgEvent: event };
              }
            }
          }
        } else {
          yield result;
        }
        pending[selected] = await iterators[selected]?.next();
      }
    } finally {
      await Promise.all(iterators.map(async (iterator) => await iterator?.return?.()));
    }
  }

  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<MessageEvent[]> {
    const messages: MessageEvent[] = [];
    for (const [topic, subscription] of args.topics) {
      const channels = this.#channels.filter(
        (channel) =>
          channel.topics.includes(topic) && subscription.channelIds?.includes(channel.id) === true,
      );
      if (channels.length === 0) {
        messages.push(
          ...((await this.#player.getBackfillMessages?.({
            ...args,
            topics: new Map([[topic, subscription]]),
          })) ?? []),
        );
        continue;
      }
      const latest = new Map<string, MessageEvent>();
      const iterator = this.getBatchIterator(topic, {
        channelIds: subscription.channelIds,
        end: args.time,
      });
      if (iterator == undefined) {
        continue;
      }
      for await (const result of iterator) {
        if (args.abortSignal?.aborted === true) {
          break;
        }
        if (
          result.type === "message-event" &&
          compare(result.msgEvent.receiveTime, args.time) <= 0
        ) {
          latest.set(messageChannelId(result.msgEvent), result.msgEvent);
        }
      }
      messages.push(...latest.values());
    }
    return messages.sort((a, b) => compare(a.receiveTime, b.receiveTime));
  }

  public setGlobalVariables(variables: GlobalVariables): void {
    if (!_.isEqual(variables, this.#variables)) {
      this.#variables = variables;
      this.#invalidate();
      this.#reemit();
    }
    this.#player.setGlobalVariables(variables);
  }

  public close(): void {
    this.#closed = true;
    this.#invalidate();
    this.#player.close();
  }
  public getMetadata: NonNullable<Player["getMetadata"]> = () => this.#player.getMetadata?.() ?? [];
  public setPublishers: Player["setPublishers"] = (publishers) => {
    this.#player.setPublishers(publishers);
  };
  public setParameter = (key: string, value: ParameterValue): void => {
    this.#player.setParameter(key, value);
  };
  public publish: Player["publish"] = (request) => {
    this.#player.publish(request);
  };
  public callService: Player["callService"] = async (service, request) =>
    await this.#player.callService(service, request);
  public fetchAsset: NonNullable<Player["fetchAsset"]> = async (uri) => {
    if (this.#player.fetchAsset == undefined) {
      throw new Error("This source does not support asset fetching");
    }
    return await this.#player.fetchAsset(uri);
  };
  public startPlayback = (): void => this.#player.startPlayback?.();
  public pausePlayback = (): void => this.#player.pausePlayback?.();
  public seekPlayback = (time: Time): void => this.#player.seekPlayback?.(time);
  public playUntil = (time: Time): void => {
    if (this.#player.playUntil != undefined) {
      this.#player.playUntil(time);
    } else {
      this.#player.seekPlayback?.(time);
    }
  };
  public setPlaybackSpeed = (speed: number): void => this.#player.setPlaybackSpeed?.(speed);
}
