// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { MessageDefinition } from "@lichtblick/message-definition";
import { Time } from "@lichtblick/rostime";
import type { MessageEvent, Metadata, ParameterValue } from "@lichtblick/suite";
import { Immutable } from "@lichtblick/suite";
import { Asset } from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import {
  GetBackfillMessagesArgs,
  IteratorResult,
} from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import { Range } from "@lichtblick/suite-base/util/ranges";
import { NotificationSeverity } from "@lichtblick/suite-base/util/sendNotification";

// re-exported until other import sites are updated from players/types to @lichtblick/suite
export type { MessageEvent };

export type MessageDefinitionsByTopic = {
  [topic: string]: string;
};

export type ParsedMessageDefinitionsByTopic = {
  [topic: string]: MessageDefinition[];
};

export type TopicSelection = Map<string, SubscribePayload>;

// A `Player` is a class that manages playback state. It manages subscriptions,
// current time, which topics and datatypes are available, and so on.
// For more details, see the types below.

export interface Player {
  // The main way to get information out the player is to set a listener. This listener will be
  // called whenever the PlayerState changes, so that we can render the new state to the UI. Users
  // should return a promise from the listener that resolves when the UI has finished updating, so
  // that we don't get overwhelmed with new state that we can't keep up with. The Player is
  // responsible for appropriately throttling based on when we resolve this promise.
  setListener(listener: (playerState: PlayerState) => Promise<void>): void;
  // Close the player; i.e. terminate any connections it might have open.
  close(): void;
  // Set a new set of subscriptions/advertisers. This might trigger fetching
  // new data, which might in turn trigger a backfill of messages.
  setSubscriptions(subscriptions: Immutable<SubscribePayload[]>): void;
  setPublishers(publishers: AdvertiseOptions[]): void;
  // Modify a remote parameter such as a rosparam.
  setParameter(key: string, value: ParameterValue): void;
  // If the Player supports publishing (i.e. PlayerState#capabilities contains
  // PlayerCapabilities.advertise), publish a message.
  publish(request: PublishPayload): void;
  // If the player support service calls (i.e. PlayerState#capabilities contains PlayerCapabilities.callServices)
  // this will make a service call to the named service with the request payload.
  callService(service: string, request: unknown): Promise<unknown>;
  // Asset fetching. Available if `capabilities` contains PlayerCapabilities.assets.
  fetchAsset?(uri: string): Promise<Asset>;
  // Basic playback controls. Available if `capabilities` contains PlayerCapabilities.playbackControl.
  startPlayback?(): void;
  pausePlayback?(): void;
  seekPlayback?(time: Time): void;
  playUntil?(time: Time): void;
  // Seek to a particular time. Might trigger backfilling.
  // If the Player supports non-real-time speeds (i.e. PlayerState#capabilities contains
  // PlayerCapabilities.setSpeed), set that speed. E.g. 1.0 is real time, 0.2 is 20% of real time.
  setPlaybackSpeed?(speedFraction: number): void;
  setGlobalVariables(globalVariables: GlobalVariables): void;
  getMetadata?: () => ReadonlyArray<Readonly<Metadata>>;
  // Create a batch iterator for streaming messages. Available for data source players that support message iteration.
  // `abort` stops the iterator from starting further reads; a read already in flight completes.
  getBatchIterator: (
    topic: string,
    options?: { start?: Time; end?: Time; abort?: AbortSignal },
  ) => AsyncIterableIterator<Readonly<IteratorResult>> | undefined;
  // Read the most recent message per topic at or before a given time, independent of the current
  // playback position. Not available for live/real-time data sources.
  getBackfillMessages?(args: GetBackfillMessagesArgs): Promise<MessageEvent[]>;
}

export enum PlayerPresence {
  NOT_PRESENT = "NOT_PRESENT",
  INITIALIZING = "INITIALIZING",
  RECONNECTING = "RECONNECTING",
  BUFFERING = "BUFFERING",
  PRESENT = "PRESENT",
  ERROR = "ERROR",
}

export type PlayerAlert = {
  severity: NotificationSeverity;
  message: string;
  error?: Error;
  tip?: string;
};

export type PlayerURLState = Immutable<{
  sourceId: string;
  parameters?: Record<string, string | string[]>;
}>;

export type PlayerSourceFileStatus = "ready" | "loading" | "error";

export type PlayerSourceFileMcapInfo = {
  readonly profile?: string;
  readonly library?: string;
  readonly messageCount?: number;
  readonly topicCount: number;
  readonly chunkCount: number;
  readonly schemaCount: number;
  readonly attachmentCount?: number;
  readonly metadataCount?: number;
  readonly compressions: readonly string[];
};

export type PlayerSourceFile = {
  id: string;
  name: string;
  location?: string;
  sizeBytes?: number;
  startTime?: Time;
  endTime?: Time;
  format?: string;
  status: PlayerSourceFileStatus;
  errorMessage?: string;
  mcapInfo?: PlayerSourceFileMcapInfo;
  metadata?: readonly Metadata[];
};

export type PlayerState = {
  // Information about the player's presence or connection status, for the UI to show a loading indicator.
  presence: PlayerPresence;

  // Show some sort of progress indication in the playback bar; see `type Progress` for more details.
  progress: Progress;

  // Capabilities of this particular `Player`, which are not shared across all players.
  // See `const PlayerCapabilities` for more details.
  capabilities: (typeof PLAYER_CAPABILITIES)[keyof typeof PLAYER_CAPABILITIES][];

  /**
   * Identifies the semantics of the data being played back, such as which topics or parameters are
   * semantically meaningful or normalization conventions to use. This typically maps to a shorthand
   * identifier for a robotics framework such as "ros1", "ros2", or "ulog". See the MCAP profiles
   * concept at <https://github.com/foxglove/mcap/blob/main/docs/specification/appendix.md#well-known-profiles>.
   */
  profile: string | undefined;

  // A unique id for this player (typically a UUID generated on construction). This is used to clear
  // out any data when switching to a new player.
  playerId: string;

  // String name for the player
  // The player could set this value to represent the current connection, name, ports, etc.
  name?: string;

  // Number of files opened by this player, when applicable (e.g. local or remote file sources).
  fileCount?: number;

  // Per-file metadata for file-backed sessions (populated by MCAP local/remote sources).
  sourceFiles?: readonly PlayerSourceFile[];

  // Surface issues during playback or player initialization
  alerts?: PlayerAlert[];

  // The actual data to render panels with. Can be empty during initialization, until all this data
  // is known. See `type PlayerStateActiveData` for more details.
  activeData?: PlayerStateActiveData;

  /** State to serialize into the active URL. */
  urlState?: PlayerURLState;
};

export type PlayerStateActiveData = {
  // An array of (ROS-like) messages that should be rendered. Should be ordered by `receiveTime`,
  // and should be immediately following the previous array of messages that was emitted as part of
  // this state. If there is a discontinuity in messages, `lastSeekTime` should be different than
  // the previous state. Panels collect these messages using the `PanelAPI`.
  messages: readonly MessageEvent[];
  totalBytesReceived: number; // always-increasing

  // The current playback position, which will be shown in the playback bar. This time should be
  // equal to or later than the latest `receiveTime` in `messages`. Why not just use
  // `last(messages).receiveTime`? The reason is that the data source (e.g. ROS bag) might have
  // empty sections, i.e. `messages` can be empty, but we still want to be able to show a playback
  // cursor moving forward during these regions.
  currentTime: Time;

  // The start time to show in the playback bar. Every `message.receiveTime` (and therefore
  // `currentTime`) has to later than or equal to `startTime`.
  startTime: Time;

  // The end time to show in the playback bar. Every `message.receiveTime` (and therefore
  // `currentTime`) has to before than or equal to `endTime`.
  endTime: Time;

  // Whether or not we're currently playing back. Controls the play/pause icon in the playback bar.
  // It's still allowed to emit `messages` even when not playing (e.g. when doing a backfill after
  // a seek).
  isPlaying: boolean;

  // If the Player supports non-real-time speeds (i.e. PlayerState#capabilities contains
  // PlayerCapabilities.setSpeed), this represents that speed as a fraction of real time.
  // E.g. 1.0 is real time, 0.2 is 20% of real time.
  speed: number;

  // The last time a seek / discontinuity in messages happened. This will clear out data within
  // `PanelAPI` so we're not looking at stale data.
  lastSeekTime: number;

  // A list of topics that panels can subscribe to. This list may change across states,
  // but when a topic is removed from the list we should treat it as a seek (i.e. lastSeekTime
  // should be bumped). Also, no messages are allowed to be emitted which have a `topic` field that
  // isn't represented in this list. Finally, every topic must have a `datatype` which is actually
  // present in the `datatypes` field (see below).
  topics: Topic[];

  // A map of topic names to topic statistics, such as message count. This should be treated as a
  // sparse list that may be missing some or all topics, depending on the active data source and its
  // current state.
  topicStats: Map<string, TopicStats>;

  // A complete list of ROS datatypes. Allowed to change. But it must always be "complete" (every
  // topic must refer to a datatype that is present in this list, every datatypes that refers to
  // another datatype must refer to a datatype that is present in this list).
  datatypes: RosDatatypes;

  // A map of topic names to the set of publisher IDs publishing each topic.
  publishedTopics?: Map<string, Set<string>>;

  // A map of topic names to the set of subscriber IDs subscribed to each topic.
  subscribedTopics?: Map<string, Set<string>>;

  // A map of service names to service provider IDs that provide each service.
  services?: Map<string, Set<string>>;

  // A map of parameter names to parameter values, used to describe remote parameters such as
  // rosparams.
  parameters?: Map<string, ParameterValue>;
};

// Represents a ROS topic, though the actual data does not need to come from a ROS system.
export type Topic = {
  // Of ROS topic format, i.e. "/some/topic". We currently depend on this slashes format a bit in
  // `<MessageHistroy>`, though we could relax this and support arbitrary strings. It's nice to have
  // a consistent representation for topics that people recognize though.
  name: string;
  // Name of the datatype (see `type PlayerStateActiveData` for details).
  schemaName: string | undefined;
  // Name of the topic before topic aliasing, if any.
  aliasedFromName?: string;
};

export type TopicWithSchemaName = Topic & { schemaName: string };

export type TopicStats = {
  // The number of messages observed on the topic.
  numMessages: number;
  // Timestamp of the first observed message on this topic. Only set for static data sources such as
  // local files or servers that provide a fixed set of data.
  firstMessageTime?: Time;
  // Timestamp of the last observed message on this topic. Only set for static data sources such as
  // local files or servers that provide a fixed set of data.
  lastMessageTime?: Time;
};

type RosTypedArray =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

type RosSingularField = number | string | boolean | RosObject | undefined; // No time -- consider it a message.
export type RosValue = RosSingularField | readonly RosSingularField[] | RosTypedArray | null;

export type RosObject = Readonly<{
  [property: string]: RosValue;
}>;

// For each memory block we store the actual messages (grouped by topic), and a total byte size of
// the underlying ArrayBuffers.
export type MessageBlock = {
  readonly messagesByTopic: {
    readonly [topic: string]: MessageEvent[];
  };
  /**
   * Indicates which topics are yet to be fully loaded for this block. Can be used to track the
   * progress of block loading. For a fully loaded block this will be empty or undefined.
   */
  needTopics?: TopicSelection;
  readonly sizeInBytes: number;
};

export type BlockCache = {
  blocks: readonly (MessageBlock | undefined)[];
  startTime: Time;
};

// Contains different kinds of progress indications
export type Progress = Readonly<{
  // Indicate which ranges are loaded
  fullyLoadedFractionRanges?: Range[];

  // A raw view into the cached binary data stored by the MemoryCacheDataProvider. Only present when
  // using the RandomAccessPlayer.
  readonly messageCache?: BlockCache;

  /** Memory usage information, e.g. the memory size occupied by preloaded or buffered messages. */
  readonly memoryInfo?: Record<string, number>;
}>;

export type SubscriptionPreloadType =
  | "full" // Fetch messages for the entire content range.
  | "partial"; // Fetch messages as needed.

/**
 * Represents a subscription to a single topic, for use in `setSubscriptions`.
 */
export type SubscribePayload = {
  /**
   * The name of the topic to subscribe to.
   */
  topic: string;
  /**
   * If defined the source will return only these fields from messages.
   * Otherwise entire messages will be returned.
   */
  fields?: string[];
  /**
   * Defines the range of messages to subscribe to.
   */
  preloadType?: SubscriptionPreloadType;

  /**
   * Optional sampling request for message delivery.
   * This describes subscriber compatibility only.
   *
   * Important: This is only a request. MessagePipeline may strip this at merge time unless
   * the merged internal subscription is explicitly authorized.
   */
  samplingRequest?: {
    mode: "latest-per-render-tick";
  };
};

/**
 * Internal MessagePipeline variant of SubscribePayload.
 *
 * `samplingAuthorized` is intentionally not available on public SubscribePayload.
 * Trusted pipeline code may set this flag to indicate that at least one subscriber path is
 * verified as safe for sampling.
 *
 * During merge, MessagePipeline removes sampling requests unless this flag is present on the
 * merged subscription.
 */
export type InternalSubscribePayload = SubscribePayload & {
  samplingAuthorized?: true;
};

// Represents a single topic publisher, for use in `setPublishers`.
export type AdvertiseOptions = {
  /** The topic name */
  topic: string;

  /** The schema name */
  schemaName: string;

  /** Additional player-specific advertise options */
  options?: Record<string, unknown>;
};

// The actual message to publish.
export type PublishPayload = { topic: string; msg: Record<string, unknown> };

// A metrics collector is an interface passed into a `Player`, which will get called when certain
// events happen, so we can track those events in some metrics system.
export interface PlayerMetricsCollectorInterface {
  setProperty(key: string, value: string | number | boolean): void;
  playerConstructed(): void;
}
