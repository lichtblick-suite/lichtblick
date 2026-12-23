// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";
import { v4 as uuidv4 } from "uuid";

import { debouncePromise } from "@lichtblick/den/async";
import { Sockets } from "@lichtblick/electron-socket/renderer";
import Logger from "@lichtblick/log";
import { MessageDefinition } from "@lichtblick/message-definition";
import { RosNode, TcpSocket } from "@lichtblick/ros1";
import { Time, fromMillis, isGreaterThan, toSec } from "@lichtblick/rostime";
import { ParameterValue } from "@lichtblick/suite";
import OsContextSingleton from "@lichtblick/suite-base/OsContextSingleton";
import PlayerAlertManager from "@lichtblick/suite-base/players/PlayerAlertManager";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import {
  AdvertiseOptions,
  MessageEvent,
  Player,
  PlayerMetricsCollectorInterface,
  PlayerPresence,
  PlayerState,
  PlayerAlert,
  PublishPayload,
  SubscribePayload,
  Topic,
  TopicStats,
  TopicWithSchemaName,
} from "@lichtblick/suite-base/players/types";
import { LivePause } from "@lichtblick/suite-base/players/utils/LivePause";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import rosDatatypesToMessageDefinition from "@lichtblick/suite-base/util/rosDatatypesToMessageDefinition";
import { HttpServer } from "@lichtblick/xmlrpc";

const log = Logger.getLogger(__filename);
const rosLog = Logger.getLogger("ROS1");

const CAPABILITIES = [
  PLAYER_CAPABILITIES.advertise,
  PLAYER_CAPABILITIES.getParameters,
  PLAYER_CAPABILITIES.setParameters,
  PLAYER_CAPABILITIES.pauseLive,
];

enum Alert {
  Connection = "Connection",
  Parameters = "Parameters",
  Graph = "Graph",
  Publish = "Publish",
  Node = "Node",
}

type Ros1PlayerOpts = {
  url: string;
  hostname?: string;
  metricsCollector: PlayerMetricsCollectorInterface;
  sourceId: string;
};

// Connects to `rosmaster` instance using `@lichtblick/ros1`
export default class Ros1Player implements Player {
  #url: string; // rosmaster URL.
  #hostname?: string; // ROS_HOSTNAME
  #rosNode?: RosNode; // Our ROS node when we're connected.
  #id: string = uuidv4(); // Unique ID for this player.
  #listener?: (arg0: PlayerState) => Promise<void>; // Listener for _emitState().
  #closed: boolean = false; // Whether the player has been completely closed using close().
  #providerTopics?: TopicWithSchemaName[]; // Topics as advertised by rosmaster.
  #providerTopicsStats = new Map<string, TopicStats>(); // topic names to topic statistics.
  #providerDatatypes: RosDatatypes = new Map(); // All ROS message definitions received from subscriptions and set by publishers.
  #publishedTopics = new Map<string, Set<string>>(); // A map of topic names to the set of publisher IDs publishing each topic.
  #subscribedTopics = new Map<string, Set<string>>(); // A map of topic names to the set of subscriber IDs subscribed to each topic.
  #services = new Map<string, Set<string>>(); // A map of service names to service provider IDs that provide each service.
  #parameters = new Map<string, ParameterValue>(); // rosparams
  #start?: Time; // The time at which we started playing.
  #clockTime?: Time; // The most recent published `/clock` time, if available
  #livePause = new LivePause();
  #requestedPublishers: AdvertiseOptions[] = []; // Requested publishers by setPublishers()
  #requestedSubscriptions: SubscribePayload[] = []; // Requested subscriptions by setSubscriptions()
  #parsedMessages: MessageEvent[] = []; // Queue of messages that we'll send in next _emitState() call.
  #requestTopicsTimeout?: ReturnType<typeof setTimeout>; // setTimeout() handle for _requestTopics().
  #hasReceivedMessage = false;
  #metricsCollector: PlayerMetricsCollectorInterface;
  #presence: PlayerPresence = PlayerPresence.INITIALIZING;
  #alerts = new PlayerAlertManager();
  #emitTimer?: ReturnType<typeof setTimeout>;
  readonly #sourceId: string;

  public constructor({ url, hostname, metricsCollector, sourceId }: Ros1PlayerOpts) {
    log.info(`initializing Ros1Player (url=${url}, hostname=${hostname})`);
    this.#metricsCollector = metricsCollector;
    this.#url = url;
    this.#hostname = hostname;
    this.#start = this.#getCurrentTime();
    this.#metricsCollector.playerConstructed();
    this.#sourceId = sourceId;
    void this.#open();
  }

  #open = async (): Promise<void> => {
    const os = OsContextSingleton;
    if (this.#closed || os == undefined) {
      return;
    }
    this.#presence = PlayerPresence.INITIALIZING;

    const hostname =
      this.#hostname ??
      RosNode.GetRosHostname(os.getEnvVar, os.getHostname, os.getNetworkInterfaces);

    const net = await Sockets.Create();
    const httpServer = await net.createHttpServer();
    const tcpSocketCreate = async (options: { host: string; port: number }): Promise<TcpSocket> => {
      return await net.createSocket(options.host, options.port);
    };
    const tcpServer = await net.createServer();

    // Mirror the ros_comm c++ library behavior when setting up the tcp server listener.
    // ros_comm listens on all interfaces unless the hostname is explicity set to 'localhost'
    // https://github.com/ros/ros_comm/blob/noetic-devel/clients/roscpp/src/libros/transport/transport_tcp.cpp#L393-L395
    // https://github.com/ros/ros_comm/blob/f5fa3a168760d62e9693f10dcb9adfffc6132d22/clients/roscpp/src/libros/transport/transport.cpp#L67-L72
    let listenHostname = "0.0.0.0";
    if (hostname === "localhost") {
      listenHostname = "localhost";
    }
    await tcpServer.listen(undefined, listenHostname, 10);

    if (this.#rosNode == undefined) {
      const rosNode = new RosNode({
        name: `/foxglovestudio_${os.pid}`,
        hostname,
        pid: os.pid,
        rosMasterUri: this.#url,
        httpServer: httpServer as unknown as HttpServer,
        tcpSocketCreate,
        tcpServer,
        log: rosLog,
      });
      this.#rosNode = rosNode;

      rosNode.on("paramUpdate", ({ key, value, prevValue, callerId }) => {
        log.debug("paramUpdate", key, value, prevValue, callerId);
        this.#parameters = new Map(rosNode.parameters);
      });
      rosNode.on("error", (error) => {
        this.#addAlert(Alert.Node, {
          severity: "warn",
          message: "ROS node error",
          tip: `Connectivity will be automatically re-established`,
          error,
        });
      });
    }

    await this.#rosNode.start();

    // Process any advertise requests made before our node was ready.
    this.setPublishers(this.#requestedPublishers);

    // Request topics *after* setting publishers in case we want to subscribe
    // to topics we are publishing.
    await this.#requestTopics();

    this.#presence = PlayerPresence.PRESENT;
  };

  #addAlert(
    id: string,
    alert: PlayerAlert,
    { skipEmit = false }: { skipEmit?: boolean } = {},
  ): void {
    this.#alerts.addAlert(id, alert);
    if (!skipEmit) {
      this.#emitState();
    }
  }

  #clearAlert(id: string, { skipEmit = false }: { skipEmit?: boolean } = {}): void {
    if (this.#alerts.removeAlert(id)) {
      if (!skipEmit) {
        this.#emitState();
      }
    }
  }

  #clearPublishAlerts({ skipEmit = false }: { skipEmit?: boolean } = {}) {
    if (
      this.#alerts.removeAlerts(
        (id) =>
          id.startsWith("msgdef:") || id.startsWith("advertise:") || id.startsWith("publish:"),
      )
    ) {
      if (!skipEmit) {
        this.#emitState();
      }
    }
  }

  #topicsChanged = (newTopics: Topic[]): boolean => {
    if (!this.#providerTopics || newTopics.length !== this.#providerTopics.length) {
      return true;
    }
    return !_.isEqual(this.#providerTopics, newTopics);
  };

  #requestTopics = async (): Promise<void> => {
    if (this.#requestTopicsTimeout) {
      clearTimeout(this.#requestTopicsTimeout);
    }
    const rosNode = this.#rosNode;
    if (!rosNode || this.#closed) {
      return;
    }

    try {
      const topicArrays = await rosNode.getPublishedTopics();
      const topics: TopicWithSchemaName[] = topicArrays.map(([name, schemaName]) => ({
        name,
        schemaName,
      }));
      // Sort them for easy comparison
      const sortedTopics = _.sortBy(topics, "name");

      if (this.#topicsChanged(sortedTopics)) {
        // Remove stats entries for removed topics
        const topicsSet = new Set<string>(topics.map((topic) => topic.name));
        for (const topic of this.#providerTopicsStats.keys()) {
          if (!topicsSet.has(topic)) {
            this.#providerTopicsStats.delete(topic);
          }
        }

        this.#providerTopics = sortedTopics;
      }

      // Try subscribing again, since we might now be able to subscribe to some new topics.
      this.setSubscriptions(this.#requestedSubscriptions);

      // Subscribe to all parameters
      try {
        const params = await rosNode.subscribeAllParams();
        if (!_.isEqual(params, this.#parameters)) {
          this.#parameters = new Map();
          params.forEach((value, key) => this.#parameters.set(key, value));
        }
        this.#clearAlert(Alert.Parameters, { skipEmit: true });
      } catch (error) {
        this.#addAlert(
          Alert.Parameters,
          {
            severity: "warn",
            message: "ROS parameter fetch failed",
            tip: `Ensure that roscore is running and accessible at: ${this.#url}`,
            error,
          },
          { skipEmit: true },
        );
      }

      // Fetch the full graph topology
      await this.#updateConnectionGraph(rosNode);

      this.#clearAlert(Alert.Connection, { skipEmit: true });
      this.#presence = PlayerPresence.PRESENT;
      this.#emitState();
    } catch (error) {
      this.#presence = PlayerPresence.INITIALIZING;
      this.#addAlert(
        Alert.Connection,
        {
          severity: "error",
          message: "ROS connection failed",
          tip: `Ensure that roscore is running and accessible at: ${this.#url}`,
          error,
        },
        { skipEmit: false },
      );
    } finally {
      // Regardless of what happens, request topics again in a little bit.
      this.#requestTopicsTimeout = setTimeout(this.#requestTopics, 3000);
    }
  };

  // Potentially performance-sensitive; await can be expensive
  // eslint-disable-next-line @typescript-eslint/promise-function-async
  #emitState = debouncePromise(() => {
    if (!this.#listener || this.#closed) {
      return Promise.resolve();
    }

    const providerTopics = this.#providerTopics;
    const start = this.#start;
    if (!providerTopics || !start) {
      return this.#listener({
        name: this.#url,
        presence: this.#presence,
        progress: {},
        capabilities: CAPABILITIES,
        profile: "ros1",
        playerId: this.#id,
        alerts: this.#alerts.alerts(),
        activeData: undefined,
      });
    }

    // Time is always moving forward even if we don't get messages from the server.
    // If we are not connected, don't emit updates since we are not longer getting new data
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
      profile: "ros1",
      playerId: this.#id,
      alerts: this.#alerts.alerts(),
      urlState: {
        sourceId: this.#sourceId,
        parameters: { url: this.#url },
      },

      activeData: {
        messages,
        totalBytesReceived: this.#rosNode?.receivedBytes() ?? 0,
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
        datatypes: this.#providerDatatypes,
        publishedTopics: this.#publishedTopics,
        subscribedTopics: this.#subscribedTopics,
        services: this.#services,
        parameters: this.#parameters,
      },
    });
  });

  public setListener(listener: (arg0: PlayerState) => Promise<void>): void {
    this.#listener = listener;
    this.#emitState();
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

  public close(): void {
    this.#closed = true;
    if (this.#rosNode) {
      this.#rosNode.shutdown();
    }
    if (this.#emitTimer != undefined) {
      clearTimeout(this.#emitTimer);
      this.#emitTimer = undefined;
    }
    // this.#metricsCollector.close();
    this.#hasReceivedMessage = false;
  }

  public setSubscriptions(subscriptions: SubscribePayload[]): void {
    this.#requestedSubscriptions = subscriptions;

    if (!this.#rosNode || this.#closed) {
      return;
    }

    // Subscribe to additional topics used by Ros1Player itself
    this.#addInternalSubscriptions(subscriptions);

    // See what topics we actually can subscribe to.
    const availableTopicsByTopicName = _.keyBy(this.#providerTopics ?? [], ({ name }) => name);
    const topicNames = subscriptions
      .map(({ topic }) => topic)
      .filter((topicName) => availableTopicsByTopicName[topicName]);

    // Subscribe to all topics that we aren't subscribed to yet.
    for (const topicName of topicNames) {
      const availTopic = availableTopicsByTopicName[topicName];
      if (!availTopic || this.#rosNode.subscriptions.has(topicName)) {
        continue;
      }

      const { schemaName } = availTopic;
      const subscription = this.#rosNode.subscribe({ topic: topicName, dataType: schemaName });

      subscription.on("header", (_header, msgdef, _reader) => {
        // We have to create a new object instead of just updating _providerDatatypes to support
        // shallow memo downstream.
        const newDatatypes = this.#getRosDatatypes(schemaName, msgdef);
        this.#providerDatatypes = new Map([...this.#providerDatatypes, ...newDatatypes]);
      });
      subscription.on("message", (message, data, _pub) => {
        this.#handleMessage(topicName, message, data.byteLength, schemaName, true);
        // Clear any existing subscription alerts for this topic if we're receiving messages again.
        this.#clearAlert(`subscribe:${topicName}`, { skipEmit: true });
      });
      subscription.on("error", (error) => {
        this.#addAlert(`subscribe:${topicName}`, {
          severity: "warn",
          message: `Topic subscription error for "${topicName}"`,
          tip: `The subscription to "${topicName}" will be automatically re-established`,
          error,
        });
      });
    }

    // Unsubscribe from topics that we are subscribed to but shouldn't be.
    for (const topicName of this.#rosNode.subscriptions.keys()) {
      if (!topicNames.includes(topicName)) {
        this.#rosNode.unsubscribe(topicName);

        // Reset the message count for this topic
        this.#providerTopicsStats.delete(topicName);
      }
    }
  }

  #handleMessage = (
    topic: string,
    message: unknown,
    sizeInBytes: number,
    schemaName: string,
    // This is a hot path so we avoid extra object allocation from a parameters struct
    // eslint-disable-next-line @lichtblick/no-boolean-parameters
    external: boolean,
  ): void => {
    if (this.#providerTopics == undefined) {
      return;
    }

    const receiveTime = this.#getCurrentTime();

    if (external && !this.#hasReceivedMessage) {
      this.#hasReceivedMessage = true;
      // this.#metricsCollector.recordTimeToFirstMsgs();
    }

    const msg: MessageEvent = {
      topic,
      receiveTime,
      message,
      sizeInBytes,
      schemaName,
    };
    this.#handleInternalMessage(msg);
    // Messages received while paused are discarded, but still counted so the topic stats show that
    // the stream is alive; /clock above still keeps the clock current.
    if (!this.#livePause.isPaused()) {
      this.#parsedMessages.push(msg);
    }

    // Update the message count for this topic
    let stats = this.#providerTopicsStats.get(topic);
    if (this.#rosNode?.subscriptions.has(topic) === true) {
      if (!stats) {
        stats = { numMessages: 0 };
        this.#providerTopicsStats.set(topic, stats);
      }
      stats.numMessages++;
      stats.firstMessageTime ??= receiveTime;
      if (stats.lastMessageTime == undefined) {
        stats.lastMessageTime = receiveTime;
      } else if (isGreaterThan(receiveTime, stats.lastMessageTime)) {
        stats.lastMessageTime = receiveTime;
      }
    }

    this.#emitState();
  };

  public setPublishers(publishers: AdvertiseOptions[]): void {
    this.#requestedPublishers = publishers;

    if (!this.#rosNode || this.#closed) {
      return;
    }

    const validPublishers = publishers.filter(({ topic }) => topic.length > 0 && topic !== "/");
    const topics = new Set<string>(validPublishers.map(({ topic }) => topic));

    // Clear all alerts related to publishing
    this.#clearPublishAlerts({ skipEmit: true });

    // Unadvertise any topics that were previously published and no longer appear in the list
    for (const topic of this.#rosNode.publications.keys()) {
      if (!topics.has(topic)) {
        this.#rosNode.unadvertise(topic);
      }
    }

    // Unadvertise any topics where the dataType changed
    for (const { topic, schemaName: datatype } of validPublishers) {
      const existingPub = this.#rosNode.publications.get(topic);
      if (existingPub != undefined && existingPub.dataType !== datatype) {
        this.#rosNode.unadvertise(topic);
      }
    }

    // Advertise new topics
    for (const advertiseOptions of validPublishers) {
      const { topic, schemaName: dataType, options } = advertiseOptions;

      if (this.#rosNode.publications.has(topic)) {
        continue;
      }

      const msgdefAlertId = `msgdef:${topic}`;
      const advertiseAlertId = `advertise:${topic}`;

      // Try to retrieve the ROS message definition for this topic
      let msgdef: MessageDefinition[];
      try {
        const datatypes = options?.["datatypes"] as RosDatatypes | undefined;
        if (!datatypes || !(datatypes instanceof Map)) {
          throw new Error("The datatypes option is required for publishing");
        }
        msgdef = rosDatatypesToMessageDefinition(datatypes, dataType);
      } catch (error) {
        log.debug(error);
        this.#addAlert(msgdefAlertId, {
          severity: "warn",
          message: `Unknown message definition for "${topic}"`,
          tip: `Try subscribing to the topic "${topic}" before publishing to it`,
        });
        continue;
      }

      // Advertise this topic to ROS as being published by us
      this.#rosNode
        .advertise({ topic, dataType, messageDefinition: msgdef })
        .catch((error: unknown) => {
          this.#addAlert(advertiseAlertId, {
            severity: "error",
            message: `Failed to advertise "${topic}"`,
            error: error as Error,
          });
        });
    }

    this.#emitState();
  }

  public setParameter(key: string, value: ParameterValue): void {
    log.debug(`Ros1Player.setParameter(key=${key}, value=${JSON.stringify(value)})`);
    void this.#rosNode?.setParameter(key, value);
  }

  public publish({ topic, msg }: PublishPayload): void {
    const alertId = `publish:${topic}`;

    if (this.#rosNode != undefined) {
      if (this.#rosNode.isAdvertising(topic)) {
        this.#rosNode
          .publish(topic, msg)
          .then(() => {
            this.#clearAlert(alertId);
          })
          .catch((error: unknown) => {
            this.#addAlert(alertId, {
              severity: "error",
              message: `Publishing to ${topic} failed`,
              error: error as Error,
            });
          });
      } else {
        this.#addAlert(alertId, {
          severity: "warn",
          message: `Unable to publish to "${topic}"`,
          tip: `ROS1 may be disconnected. Please try again in a moment`,
        });
      }
    }
  }

  public async callService(): Promise<unknown> {
    throw new Error("Service calls are not supported by this data source");
  }

  // Bunch of unsupported stuff. Just don't do anything for these.
  public setGlobalVariables(): void {
    // no-op
  }

  public getBatchIterator(): undefined {
    // Ros1Player does not support batch iteration
    return undefined;
  }

  #getRosDatatypes = (datatype: string, messageDefinition: MessageDefinition[]): RosDatatypes => {
    const typesByName: RosDatatypes = new Map();
    for (const def of messageDefinition) {
      // The first definition usually doesn't have an explicit name so we use the datatype
      if (def.name == undefined) {
        typesByName.set(datatype, def);
      } else {
        typesByName.set(def.name, def);
      }
    }
    return typesByName;
  };

  #addInternalSubscriptions(subscriptions: SubscribePayload[]): void {
    // Always subscribe to /clock if available
    if (subscriptions.find((sub) => sub.topic === "/clock") == undefined) {
      subscriptions.unshift({
        topic: "/clock",
      });
    }
  }

  #handleInternalMessage(msg: MessageEvent): void {
    const maybeClockMsg = msg.message as { clock?: Time };
    if (msg.topic === "/clock" && maybeClockMsg.clock && !isNaN(maybeClockMsg.clock.sec)) {
      const time = maybeClockMsg.clock;
      const seconds = toSec(maybeClockMsg.clock);
      if (isNaN(seconds)) {
        return;
      }

      if (this.#clockTime == undefined) {
        this.#start = time;
      }

      this.#clockTime = time;
      (msg as { receiveTime: Time }).receiveTime = this.#getCurrentTime();
    }
  }

  async #updateConnectionGraph(rosNode: RosNode): Promise<void> {
    try {
      const graph = await rosNode.getSystemState();
      if (
        !_.isEqual(this.#publishedTopics, graph.publishers) ||
        !_.isEqual(this.#subscribedTopics, graph.subscribers) ||
        !_.isEqual(this.#services, graph.services)
      ) {
        this.#publishedTopics = graph.publishers;
        this.#subscribedTopics = graph.subscribers;
        this.#services = graph.services;
      }
      this.#clearAlert(Alert.Graph, { skipEmit: true });
    } catch (error) {
      this.#addAlert(
        Alert.Graph,
        {
          severity: "warn",
          message: "Unable to update connection graph",
          tip: `The connection graph contains information about publishers and subscribers. A
stale graph may result in missing topics you expect. Ensure that roscore is reachable at ${
            this.#url
          }.`,
          error,
        },
        { skipEmit: true },
      );
      this.#publishedTopics = new Map();
      this.#subscribedTopics = new Map();
      this.#services = new Map();
    }
  }

  #getCurrentTime(): Time {
    return this.#clockTime ?? fromMillis(Date.now());
  }
}
