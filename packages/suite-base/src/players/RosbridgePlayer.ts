// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2019-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import * as _ from "lodash-es";
import { v4 as uuidv4 } from "uuid";

import { debouncePromise } from "@lichtblick/den/async";
import { filterMap } from "@lichtblick/den/collection";
import Log from "@lichtblick/log";
import roslib from "@lichtblick/roslibjs";
import { parse as parseMessageDefinition } from "@lichtblick/rosmsg";
import { MessageReader as ROS1MessageReader } from "@lichtblick/rosmsg-serialization";
import { MessageReader as ROS2MessageReader } from "@lichtblick/rosmsg2-serialization";
import { Time, fromMillis, toSec } from "@lichtblick/rostime";
import { ParameterValue } from "@lichtblick/suite";
import PlayerAlertManager from "@lichtblick/suite-base/players/PlayerAlertManager";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import {
  AdvertiseOptions,
  MessageEvent,
  Player,
  PlayerState,
  PublishPayload,
  SubscribePayload,
  Topic,
  PlayerPresence,
  PlayerMetricsCollectorInterface,
  TopicStats,
  TopicWithSchemaName,
} from "@lichtblick/suite-base/players/types";
import { LivePause } from "@lichtblick/suite-base/players/utils/LivePause";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import { bagConnectionsToDatatypes } from "@lichtblick/suite-base/util/bagConnectionsHelper";

const log = Log.getLogger(__dirname);

const CAPABILITIES = [
  PLAYER_CAPABILITIES.advertise,
  PLAYER_CAPABILITIES.callServices,
  PLAYER_CAPABILITIES.pauseLive,
];

type RosNodeDetails = Record<
  "subscriptions" | "publications" | "services",
  { node: string; values: string[] }
>;

function collateNodeDetails(
  details: RosNodeDetails[],
  key: keyof RosNodeDetails,
): Map<string, Set<string>> {
  return _.transform(
    details,
    (acc, detail) => {
      const { node, values } = detail[key];
      for (const value of values) {
        if (!acc.has(value)) {
          acc.set(value, new Set());
        }
        acc.get(value)?.add(node);
      }
    },
    new Map<string, Set<string>>(),
  );
}

function isClockMessage(topic: string, msg: unknown): msg is { clock: Time } {
  const maybeClockMsg = msg as { clock?: Time };
  return topic === "/clock" && maybeClockMsg.clock != undefined && !isNaN(maybeClockMsg.clock.sec);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != undefined;
}

// Connects to `rosbridge_server` instance using `roslibjs`. Currently doesn't support seeking or
// showing simulated time, so current time from Date.now() is always used instead. Also doesn't yet
// support raw ROS messages; instead we use the CBOR compression provided by roslibjs, which
// unmarshalls into plain JS objects.
export default class RosbridgePlayer implements Player {
  #url: string; // WebSocket URL.
  #rosClient?: roslib.Ros; // The roslibjs client when we're connected.
  #id: string = uuidv4(); // Unique ID for this player.
  #isRefreshing = false; // True if currently refreshing the node graph.
  #listener?: (arg0: PlayerState) => Promise<void>; // Listener for _emitState().
  #closed: boolean = false; // Whether the player has been completely closed using close().
  #providerTopics?: TopicWithSchemaName[]; // Topics as published by the WebSocket.
  #providerTopicsStats = new Map<string, TopicStats>(); // topic names to topic statistics.
  #providerDatatypes?: RosDatatypes; // Datatypes as published by the WebSocket.
  #publishedTopics = new Map<string, Set<string>>(); // A map of topic names to the set of publisher IDs publishing each topic.
  #subscribedTopics = new Map<string, Set<string>>(); // A map of topic names to the set of subscriber IDs subscribed to each topic.
  #services = new Map<string, Set<string>>(); // A map of service names to service provider IDs that provide each service.
  #messageReadersByDatatype: {
    [datatype: string]: ROS1MessageReader | ROS2MessageReader;
  } = {};
  #start?: Time; // The time at which we started playing.
  #clockTime?: Time; // The most recent published `/clock` time, if available
  #livePause = new LivePause();
  // active subscriptions
  #topicSubscriptions = new Map<string, roslib.Topic>();
  #requestedSubscriptions: SubscribePayload[] = []; // Requested subscriptions by setSubscriptions()
  #parsedMessages: MessageEvent[] = []; // Queue of messages that we'll send in next _emitState() call.
  #requestTopicsTimeout?: ReturnType<typeof setTimeout>; // setTimeout() handle for _requestTopics().
  // active publishers for the current connection
  #topicPublishers = new Map<string, roslib.Topic>();
  // which topics we want to advertise to other nodes
  #advertisements: AdvertiseOptions[] = [];
  #parsedTopics = new Set<string>();
  #receivedBytes: number = 0;
  #metricsCollector: PlayerMetricsCollectorInterface;
  #presence: PlayerPresence = PlayerPresence.NOT_PRESENT;
  #alerts = new PlayerAlertManager();
  #emitTimer?: ReturnType<typeof setTimeout>;
  #serviceTypeCache = new Map<string, Promise<string>>();
  readonly #sourceId: string;
  #rosVersion: 1 | 2 | undefined;

  public constructor({
    url,
    metricsCollector,
    sourceId,
  }: {
    url: string;
    metricsCollector: PlayerMetricsCollectorInterface;
    sourceId: string;
  }) {
    this.#presence = PlayerPresence.INITIALIZING;
    this.#metricsCollector = metricsCollector;
    this.#url = url;
    this.#start = fromMillis(Date.now());
    this.#metricsCollector.playerConstructed();
    this.#sourceId = sourceId;
    this.#open();
  }

  #open = (): void => {
    if (this.#closed) {
      return;
    }
    if (this.#rosClient != undefined) {
      throw new Error(`Attempted to open a second Rosbridge connection`);
    }
    this.#alerts.removeAlert("rosbridge:connection-failed");
    log.info(`Opening connection to ${this.#url}`);

    // `workersocket` will open the actual WebSocket connection in a WebWorker.
    const rosClient = new roslib.Ros({ url: this.#url, transportLibrary: "workersocket" });

    rosClient.on("connection", () => {
      log.info(`Connected to ${this.#url}`);
      if (this.#closed) {
        return;
      }
      this.#presence = PlayerPresence.PRESENT;
      this.#alerts.removeAlert("rosbridge:connection-failed");
      this.#rosClient = rosClient;

      this.#setupPublishers();
      void this.#requestTopics({ forceUpdate: true });
    });

    rosClient.on("error", (err) => {
      if (err) {
        this.#alerts.addAlert("rosbridge:error", {
          severity: "warn",
          message: "Rosbridge error",
          error: err,
        });
        this.#emitState();
      }
    });

    rosClient.on("close", () => {
      this.#presence = PlayerPresence.RECONNECTING;

      if (this.#requestTopicsTimeout) {
        clearTimeout(this.#requestTopicsTimeout);
      }
      for (const [topicName, topic] of this.#topicSubscriptions) {
        topic.unsubscribe();
        this.#topicSubscriptions.delete(topicName);
      }
      rosClient.close(); // ensure the underlying worker is cleaned up
      this.#rosClient = undefined;

      this.#alerts.addAlert("rosbridge:connection-failed", {
        severity: "error",
        message: "Connection failed",
        tip: `Check that the rosbridge WebSocket server at ${this.#url} is reachable.`,
      });

      this.#emitState();

      // Try connecting again.
      setTimeout(this.#open, 3000);
    });
  };

  #topicsChanged = (newTopics: Topic[]): boolean => {
    if (!this.#providerTopics || newTopics.length !== this.#providerTopics.length) {
      return true;
    }
    return !_.isEqual(this.#providerTopics, newTopics);
  };

  async #requestTopics(opt?: { forceUpdate: boolean }): Promise<void> {
    const { forceUpdate = false } = opt ?? {};
    // clear alerts before each topics request so we don't have stale alerts from previous failed requests
    this.#alerts.removeAlerts((id) => id.startsWith("requestTopics:"));

    if (this.#requestTopicsTimeout) {
      clearTimeout(this.#requestTopicsTimeout);
    }
    const rosClient = this.#rosClient;
    if (!rosClient || this.#closed) {
      return;
    }

    // getTopicsAndRawTypes might silently hang. When this happens, there is no indication to the user
    // that the connection is doing anything and studio shows no errors and no data.
    // This logic adds a warning after 5 seconds (picked arbitrarily) to display a notice to the user.
    const topicsStallWarningTimeout = setTimeout(() => {
      this.#alerts.addAlert("topicsAndRawTypesTimeout", {
        severity: "warn",
        message: "Taking too long to get topics and raw types.",
      });

      this.#emitState();
    }, 5000);

    try {
      const result = await new Promise<{
        topics: string[];
        types: string[];
        typedefs_full_text: string[];
      }>((resolve, reject) => {
        rosClient.getTopicsAndRawTypes(resolve, reject);
      });

      clearTimeout(topicsStallWarningTimeout);
      this.#alerts.removeAlert("topicsAndRawTypesTimeout");

      const topicsMissingDatatypes: string[] = [];
      const topics: TopicWithSchemaName[] = [];
      const datatypeDescriptions = [];
      const messageReaders: Record<string, ROS1MessageReader | ROS2MessageReader> = {};

      // Automatically detect the ROS version based on the datatypes.
      // The rosbridge server itself publishes /rosout so the topic should be reliably present.
      if (result.types.includes("rcl_interfaces/msg/Log")) {
        this.#rosVersion = 2;
        this.#alerts.removeAlert("unknownRosVersion");
      } else if (result.types.includes("rosgraph_msgs/Log")) {
        this.#rosVersion = 1;
        this.#alerts.removeAlert("unknownRosVersion");
      } else {
        this.#rosVersion = 1;
        this.#alerts.addAlert("unknownRosVersion", {
          severity: "warn",
          message: "Unable to detect ROS version, assuming ROS 1",
        });
      }

      for (let i = 0; i < result.topics.length; i++) {
        const topicName = result.topics[i]!;
        const type = result.types[i];
        const messageDefinition = result.typedefs_full_text[i];

        if (type == undefined || messageDefinition == undefined) {
          topicsMissingDatatypes.push(topicName);
          continue;
        }
        topics.push({ name: topicName, schemaName: type });
        datatypeDescriptions.push({ type, messageDefinition });
        const parsedDefinition = parseMessageDefinition(messageDefinition, {
          ros2: this.#rosVersion === 2,
        });
        // https://github.com/typescript-eslint/typescript-eslint/issues/6632
        messageReaders[type] ??=
          this.#rosVersion !== 2
            ? new ROS1MessageReader(parsedDefinition)
            : new ROS2MessageReader(parsedDefinition);
      }

      // We call requestTopics on a timeout to check for new topics. If there are no changes to topics
      // we want to bail and avoid updating readers, subscribers, etc.
      // However, during a re-connect, we _do_ want to refresh this list and re-subscribe
      const sortedTopics = _.sortBy(topics, "name");
      if (!forceUpdate && !this.#topicsChanged(sortedTopics)) {
        return;
      }

      if (topicsMissingDatatypes.length > 0) {
        this.#alerts.addAlert("requestTopics:missing-types", {
          severity: "warn",
          message: "Could not resolve all message types",
          tip: `Message types could not be found for these topics: ${topicsMissingDatatypes.join(
            ",",
          )}`,
        });
      }

      // Remove stats entries for removed topics
      const topicsSet = new Set<string>(topics.map((topic) => topic.name));
      for (const topic of this.#providerTopicsStats.keys()) {
        if (!topicsSet.has(topic)) {
          this.#providerTopicsStats.delete(topic);
        }
      }

      this.#providerTopics = sortedTopics;

      this.#providerDatatypes = bagConnectionsToDatatypes(datatypeDescriptions, {
        ros2: this.#rosVersion === 2,
      });
      this.#messageReadersByDatatype = messageReaders;

      // Try subscribing again, since we might now be able to subscribe to some new topics.
      this.setSubscriptions(this.#requestedSubscriptions);

      // Refresh the full graph topology
      this.#refreshSystemState().catch((error: unknown) => {
        log.error(error);
      });
    } catch (error) {
      log.error(error);
      clearTimeout(topicsStallWarningTimeout);
      this.#alerts.removeAlert("topicsAndRawTypesTimeout");

      this.#alerts.addAlert("requestTopics:error", {
        severity: "error",
        message: "Failed to fetch topics from rosbridge",
        error,
      });
    } finally {
      this.#emitState();

      // Regardless of what happens, request topics again in a little bit.
      this.#requestTopicsTimeout = setTimeout(() => void this.#requestTopics(), 3000);
    }
  }

  // Potentially performance-sensitive; await can be expensive
  // eslint-disable-next-line @typescript-eslint/promise-function-async
  #emitState = debouncePromise(() => {
    if (!this.#listener || this.#closed) {
      return Promise.resolve();
    }

    const providerTopics = this.#providerTopics;
    const providerDatatypes = this.#providerDatatypes;
    const start = this.#start;
    if (!providerTopics || !providerDatatypes || !start) {
      return this.#listener({
        name: this.#url,
        presence: this.#presence,
        progress: {},
        capabilities: CAPABILITIES,
        profile: undefined,
        playerId: this.#id,
        activeData: undefined,
        alerts: this.#alerts.alerts(),
        urlState: {
          sourceId: this.#sourceId,
          parameters: { url: this.#url },
        },
      });
    }

    // When connected
    // Time is always moving forward even if we don't get messages from the server.
    if (this.#presence === PlayerPresence.PRESENT && !this.#livePause.isPaused()) {
      if (this.#emitTimer != undefined) {
        clearTimeout(this.#emitTimer);
      }
      this.#emitTimer = setTimeout(this.#emitState, 100);
    }

    const currentTime = this.#livePause.currentTime(this.#getCurrentTime());
    const messages = this.#parsedMessages;
    this.#parsedMessages = [];
    return this.#listener({
      name: this.#url,
      presence: this.#presence,
      progress: {},
      capabilities: CAPABILITIES,
      profile: this.#rosVersion === 2 ? "ros2" : "ros1",
      playerId: this.#id,
      alerts: this.#alerts.alerts(),
      urlState: {
        sourceId: this.#sourceId,
        parameters: { url: this.#url },
      },

      activeData: {
        messages,
        totalBytesReceived: this.#receivedBytes,
        startTime: start,
        endTime: currentTime,
        currentTime,
        isPlaying: !this.#livePause.isPaused(),
        speed: 1,
        // We don't support seeking, so we need to set this to any fixed value. Just avoid 0 so
        // that we don't accidentally hit falsy checks.
        lastSeekTime: 1,
        topics: providerTopics,
        // Always copy topic stats since message counts and timestamps are being updated
        topicStats: new Map(this.#providerTopicsStats),
        datatypes: providerDatatypes,
        publishedTopics: this.#publishedTopics,
        subscribedTopics: this.#subscribedTopics,
        services: this.#services,
      },
    });
  });

  public setListener(listener: (arg0: PlayerState) => Promise<void>): void {
    this.#listener = listener;
    this.#emitState();
  }

  public close(): void {
    this.#closed = true;
    if (this.#rosClient) {
      this.#rosClient.close();
    }
    if (this.#emitTimer != undefined) {
      clearTimeout(this.#emitTimer);
      this.#emitTimer = undefined;
    }
  }

  public setSubscriptions(subscriptions: SubscribePayload[]): void {
    this.#requestedSubscriptions = subscriptions;

    if (!this.#rosClient || this.#closed) {
      return;
    }

    // Subscribe to additional topics used by RosbridgePlayer itself
    this.#addInternalSubscriptions(subscriptions);

    this.#parsedTopics = new Set(subscriptions.map(({ topic }) => topic));

    // See what topics we actually can subscribe to.
    const availableTopicsByTopicName = _.keyBy(this.#providerTopics ?? [], ({ name }) => name);
    const topicNames = subscriptions
      .map(({ topic }) => topic)
      .filter((topicName) => availableTopicsByTopicName[topicName]);

    // Subscribe to all topics that we aren't subscribed to yet.
    for (const topicName of topicNames) {
      if (this.#topicSubscriptions.has(topicName)) {
        continue;
      }
      const topic = new roslib.Topic({
        ros: this.#rosClient,
        name: topicName,
        compression: "cbor-raw",
      });
      const availTopic = availableTopicsByTopicName[topicName];
      if (!availTopic) {
        continue;
      }

      const { schemaName } = availTopic;
      const messageReader = this.#messageReadersByDatatype[schemaName];
      if (!messageReader) {
        continue;
      }

      const alertId = `message:${topicName}`;
      topic.subscribe((message) => {
        if (!this.#providerTopics) {
          return;
        }
        const isPaused = this.#livePause.isPaused();
        // Messages received while paused are discarded before deserialization, but still counted
        // so the topic stats show that the stream is alive. /clock is still read to keep the clock
        // current.
        if (isPaused && topicName !== "/clock") {
          this.#countTopicMessage(topicName);
          this.#emitState();
          return;
        }
        try {
          const buffer = (message as { bytes: ArrayBuffer }).bytes;
          const bytes = new Uint8Array(buffer);
          const innerMessage = messageReader.readMessage(bytes);

          // handle clock messages before choosing receiveTime so the clock can set its own receive time
          if (isClockMessage(topicName, innerMessage)) {
            const time = innerMessage.clock;
            const seconds = toSec(innerMessage.clock);
            if (!isNaN(seconds)) {
              if (this.#clockTime == undefined) {
                this.#start = time;
              }

              this.#clockTime = time;
            }
          }
          if (!isPaused && this.#parsedTopics.has(topicName)) {
            const msg: MessageEvent = {
              topic: topicName,
              receiveTime: this.#getCurrentTime(),
              message: innerMessage,
              schemaName,
              sizeInBytes: bytes.byteLength,
            };
            this.#parsedMessages.push(msg);
          }
          this.#alerts.removeAlert(alertId);
          this.#countTopicMessage(topicName);
        } catch (error) {
          this.#alerts.addAlert(alertId, {
            severity: "error",
            message: `Failed to parse message on ${topicName}`,
            error,
          });
        }

        this.#emitState();
      });
      this.#topicSubscriptions.set(topicName, topic);
    }

    // Unsubscribe from topics that we are subscribed to but shouldn't be.
    for (const [topicName, topic] of this.#topicSubscriptions) {
      if (!topicNames.includes(topicName)) {
        topic.unsubscribe();
        this.#topicSubscriptions.delete(topicName);

        // Reset the message count for this topic
        this.#providerTopicsStats.delete(topicName);
      }
    }
  }

  public setPublishers(publishers: AdvertiseOptions[]): void {
    // Since `setPublishers` is rarely called, we can get away with just throwing away the old
    // Roslib.Topic objects and creating new ones.
    for (const publisher of this.#topicPublishers.values()) {
      publisher.unadvertise();
    }
    this.#topicPublishers.clear();
    this.#advertisements = publishers;
    this.#setupPublishers();
  }

  public setParameter(_key: string, _value: ParameterValue): void {
    throw new Error("Parameter editing is not supported by the Rosbridge connection");
  }

  public publish({ topic, msg }: PublishPayload): void {
    const publisher = this.#topicPublishers.get(topic);
    if (!publisher) {
      if (this.#advertisements.some((opts) => opts.topic === topic)) {
        // Topic was advertised but the connection is not yet established
        return;
      }
      throw new Error(
        `Tried to publish on a topic that is not registered as a publisher: ${topic}`,
      );
    }
    publisher.publish(msg);
  }

  // Query the type name for this service. Cache the query to avoid looking it up again.
  async #getServiceType(service: string): Promise<string> {
    if (!this.#rosClient) {
      throw new Error("Not connected");
    }

    const existing = this.#serviceTypeCache.get(service);
    if (existing) {
      return await existing;
    }

    const rosClient = this.#rosClient;
    const serviceTypePromise = new Promise<string>((resolve, reject) => {
      rosClient.getServiceType(service, resolve, reject);
    });

    this.#serviceTypeCache.set(service, serviceTypePromise);

    return await serviceTypePromise;
  }

  public async callService(service: string, request: unknown): Promise<unknown> {
    if (!this.#rosClient) {
      throw new Error("Not connected");
    }

    if (!isRecord(request)) {
      throw new Error("RosbridgePlayer#callService request must be an object");
    }

    const serviceType = await this.#getServiceType(service);

    // Create a proxy object for dispatching our service call
    const proxy = new roslib.Service({
      ros: this.#rosClient,
      name: service,
      serviceType,
    });

    // Send the service request
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      proxy.callService(
        request,
        (response: Record<string, unknown>) => {
          resolve(response);
        },
        (error: Error) => {
          reject(error);
        },
      );
    });
  }

  public startPlayback(): void {
    if (this.#livePause.resume()) {
      this.#emitState();
    }
  }
  public pausePlayback(): void {
    if (this.#livePause.pause()) {
      this.#emitState();
    }
  }
  // Bunch of unsupported stuff. Just don't do anything for these.
  public seekPlayback(_time: Time): void {
    // no-op
  }
  public setPlaybackSpeed(_speedFraction: number): void {
    // no-op
  }
  public setGlobalVariables(): void {
    // no-op
  }

  public getBatchIterator(): undefined {
    // RosbridgePlayer does not support batch iteration
    return undefined;
  }

  #setupPublishers(): void {
    // This function will be called again once a connection is established
    if (!this.#rosClient) {
      return;
    }

    if (this.#advertisements.length <= 0) {
      return;
    }

    for (const { topic, schemaName: datatype } of this.#advertisements) {
      const roslibTopic = new roslib.Topic({
        ros: this.#rosClient,
        name: topic,
        messageType: datatype,
        queue_size: 0,
      });
      this.#topicPublishers.set(topic, roslibTopic);
      roslibTopic.advertise();
    }
  }

  #addInternalSubscriptions(subscriptions: SubscribePayload[]): void {
    // Always subscribe to /clock if available
    if (subscriptions.find((sub) => sub.topic === "/clock") == undefined) {
      subscriptions.unshift({
        topic: "/clock",
      });
    }
  }

  #getCurrentTime(): Time {
    return this.#clockTime ?? fromMillis(Date.now());
  }

  #countTopicMessage(topicName: string): void {
    if (!this.#topicSubscriptions.has(topicName)) {
      return;
    }
    let stats = this.#providerTopicsStats.get(topicName);
    if (!stats) {
      stats = { numMessages: 0 };
      this.#providerTopicsStats.set(topicName, stats);
    }
    stats.numMessages++;
  }

  // Refreshes the full system state graph. Runs in the background so we don't
  // block app startup while mapping large node graphs.
  async #refreshSystemState(): Promise<void> {
    if (this.#isRefreshing) {
      return;
    }
    try {
      this.#isRefreshing = true;

      const nodes = await new Promise<string[]>((resolve, reject) => {
        this.#rosClient?.getNodes((fetchedNodes) => {
          resolve(fetchedNodes);
        }, reject);
      });

      const promises = nodes.map(async (node) => {
        return await new Promise<RosNodeDetails>((resolve, reject) => {
          this.#rosClient?.getNodeDetails(
            node,
            (subscriptions, publications, services) => {
              resolve({
                publications: { node, values: publications },
                services: { node, values: services },
                subscriptions: { node, values: subscriptions },
              });
            },
            reject,
          );
        });
      });

      const results = await Promise.allSettled(promises);
      const fulfilled = filterMap(results, (item) =>
        item.status === "fulfilled" ? item.value : undefined,
      );
      this.#publishedTopics = collateNodeDetails(fulfilled, "publications");
      this.#subscribedTopics = collateNodeDetails(fulfilled, "subscriptions");
      this.#services = collateNodeDetails(fulfilled, "services");

      this.#emitState();
    } catch (error) {
      this.#alerts.addAlert("requestTopics:system-state", {
        severity: "error",
        message: "Failed to fetch node details from rosbridge",
        error,
      });
    } finally {
      this.#isRefreshing = false;
    }
  }
}
