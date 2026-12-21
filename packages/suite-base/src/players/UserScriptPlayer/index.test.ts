/** @jest-environment jsdom */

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

import { signal } from "@lichtblick/den/async";
import FakePlayer from "@lichtblick/suite-base/components/MessagePipeline/FakePlayer";
import { GlobalVariables } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import MockUserScriptPlayerWorker from "@lichtblick/suite-base/players/UserScriptPlayer/MockUserScriptPlayerWorker";
import {
  AdvertiseOptions,
  MessageEvent,
  PlayerState,
  PlayerStateActiveData,
  Topic,
} from "@lichtblick/suite-base/players/types";
import { mockTopicSelection } from "@lichtblick/suite-base/test/mocks/mockTopicSelection";
import GlobalVariableBuilder from "@lichtblick/suite-base/testing/builders/GlobalVariableBuilder";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";
import PlayerBuilder from "@lichtblick/suite-base/testing/builders/PlayerBuilder";
import RosTimeBuilder from "@lichtblick/suite-base/testing/builders/RosTimeBuilder";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import { UserScript } from "@lichtblick/suite-base/types/panels";
import { basicDatatypes } from "@lichtblick/suite-base/util/basicDatatypes";
import { nativeChannelId } from "@lichtblick/suite-base/util/channels";
import { DEFAULT_STUDIO_SCRIPT_PREFIX } from "@lichtblick/suite-base/util/constants";
import delay from "@lichtblick/suite-base/util/delay";
import { BasicBuilder } from "@lichtblick/test-builders";

import UserScriptPlayer from ".";
import { DIAGNOSTIC_SEVERITY, ERROR_CODES, SOURCES } from "./constants";
import exampleDatatypes from "./transformerWorker/fixtures/example-datatypes";

jest.mock("./constants", () => ({
  ...jest.requireActual("./constants"),
  MAX_GLOBAL_BUFFER_SIZE: 5,
}));

const nodeId = "nodeId";

const nodeUserCode = `
  export const inputs = ["/np_input"];
  export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
  const stamp = Math.random(); // stamp used to distinguish different instances of a script.
  let lastStamp, lastReceiveTime;
  export default (message: { message: { payload: string } }): { custom_np_field: string, value: string, stamp: number } => {
    return { custom_np_field: "abc", value: message.message.payload, stamp  };
  };
`;

const nodeUserCodeWithCompileError = `
  export const inputs = ["/np_input"];
  export const output = "some_output";
  export default
`;

const nodeUserCodeWithGlobalVars = `
  export const inputs = ["/np_input"];
  export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
  let lastStamp, lastReceiveTime;
  type GlobalVariables = { globalValue: string };
  export default (message: { message: { payload: string } }, globalVars: GlobalVariables): { custom_np_field: string, value: string } => {
    return { custom_np_field: globalVars.globalValue, value: globalVars.globalValue };
  };
`;

const nodeUserCodeWithLogAndError = `
  export const inputs = ["/np_input"];
  export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
  export default (message: { message: { payload: string } }): { success: boolean } => {
    if (message.message.payload === "bar") {
      log('Running. Will fail.');
      throw new Error("Error!");
    }
    log('Running. Will succeed.');
    return { success: true };
  };
`;

const defaultUserScriptActions = {
  setUserScriptDiagnostics: jest.fn(),
  addUserScriptLogs: jest.fn(),
  setUserScriptRosLib: jest.fn(),
  setUserScriptTypesLib: jest.fn(),
};

const basicPlayerState: PlayerStateActiveData = {
  startTime: { sec: 0, nsec: 0 },
  endTime: { sec: 1, nsec: 0 },
  isPlaying: true,
  speed: 0.2,
  lastSeekTime: 0,
  totalBytesReceived: 1234,
  messages: [],
  currentTime: { sec: 0, nsec: 0 },
  topics: [],
  topicStats: new Map(),
  datatypes: new Map(),
};

const upstreamFirst = {
  topic: "/np_input",
  receiveTime: { sec: 0, nsec: 1 },
  message: {
    payload: "bar",
  },
  schemaName: "foo",
  sizeInBytes: 0,
};

const upstreamSecond = {
  topic: "/np_input",
  receiveTime: { sec: 0, nsec: 100 },
  message: {
    payload: "baz",
  },
  schemaName: "foo",
  sizeInBytes: 0,
};

const setListenerHelper = (player: UserScriptPlayer, numPromises: number = 1) => {
  // eslint-disable-next-line @typescript-eslint/promise-function-async
  const signals = [...new Array(numPromises)].map(() =>
    signal<{
      topicNames: string[];
      messages: readonly MessageEvent[];
      progress?: PlayerState["progress"];
      topics: Topic[] | undefined;
      datatypes: RosDatatypes | undefined;
    }>(),
  );
  let numEmits = 0;
  player.setListener(async (playerState) => {
    const topicNames = [];
    if (playerState.activeData) {
      topicNames.push(...playerState.activeData.topics.map((topic) => topic.name));
    }
    const messages = playerState.activeData?.messages ?? [];
    signals[numEmits]?.resolve({
      topicNames,
      messages,
      progress: playerState.progress,
      topics: playerState.activeData?.topics,
      datatypes: playerState.activeData?.datatypes,
    });
    numEmits += 1;
  });

  return signals;
};

// @ts-expect-error MockUserScriptPlayerWorker is not a fully valid SharedWorker but is enough for our needs
UserScriptPlayer.CreateRuntimeWorker = () => {
  return new MockUserScriptPlayerWorker();
};

// @ts-expect-error MockUserScriptPlayerWorker is not a fully valid SharedWorker but is enough for our needs
UserScriptPlayer.CreateTransformWorker = () => {
  return new MockUserScriptPlayerWorker();
};

describe("UserScriptPlayer", () => {
  describe("default player behavior", () => {
    it("subscribes to underlying topics when node topics are subscribed", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      userScriptPlayer.setListener(async () => {
        // no-op
      });
      userScriptPlayer.setSubscriptions([{ topic: "/studio/test" }, { topic: "/input/baz" }]);
      await Promise.resolve(); // wait for subscriptions to take effect
      expect(fakePlayer.subscriptions).toEqual([
        { topic: "/studio/test" },
        { topic: "/input/baz" },
      ]);
    });

    it("delegates play and pause calls to underlying player", () => {
      const fakePlayer = new FakePlayer();
      jest.spyOn(fakePlayer, "startPlayback");
      jest.spyOn(fakePlayer, "pausePlayback");
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      const messages = [];
      userScriptPlayer.setListener(async (playerState) => {
        messages.push(playerState);
      });
      expect(fakePlayer.startPlayback).not.toHaveBeenCalled();
      expect(fakePlayer.pausePlayback).not.toHaveBeenCalled();
      userScriptPlayer.startPlayback();
      expect(fakePlayer.startPlayback).toHaveBeenCalled();
      expect(fakePlayer.pausePlayback).not.toHaveBeenCalled();
      userScriptPlayer.pausePlayback();
      expect(fakePlayer.startPlayback).toHaveBeenCalled();
      expect(fakePlayer.pausePlayback).toHaveBeenCalled();
    });

    it("delegates setPlaybackSpeed to underlying player", () => {
      const fakePlayer = new FakePlayer();
      jest.spyOn(fakePlayer, "setPlaybackSpeed");
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      const messages = [];
      userScriptPlayer.setListener(async (playerState) => {
        messages.push(playerState);
      });
      expect(fakePlayer.setPlaybackSpeed).not.toHaveBeenCalled();
      userScriptPlayer.setPlaybackSpeed(0.4);
      expect(fakePlayer.setPlaybackSpeed).toHaveBeenCalledWith(0.4);
    });

    it("delegates seekPlayback to underlying player", () => {
      const fakePlayer = new FakePlayer();
      jest.spyOn(fakePlayer, "seekPlayback");
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      const messages = [];
      userScriptPlayer.setListener(async (playerState) => {
        messages.push(playerState);
      });
      expect(fakePlayer.seekPlayback).not.toHaveBeenCalled();
      userScriptPlayer.seekPlayback({ sec: 2, nsec: 2 });
      expect(fakePlayer.seekPlayback).toHaveBeenCalledWith({ sec: 2, nsec: 2 });
    });

    it("delegates publishing to underlying player", () => {
      const fakePlayer = new FakePlayer();
      jest.spyOn(fakePlayer, "setPublishers");
      jest.spyOn(fakePlayer, "publish");
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      expect(fakePlayer.setPublishers).not.toHaveBeenCalled();
      expect(fakePlayer.publish).not.toHaveBeenCalled();
      const publishers: AdvertiseOptions[] = [{ topic: "/foo", schemaName: "foo" }];
      userScriptPlayer.setPublishers(publishers);
      expect(fakePlayer.setPublishers).toHaveBeenLastCalledWith(publishers);
      expect(fakePlayer.publish).not.toHaveBeenCalled();
      const publishPayload = { topic: "/foo", msg: {} };
      userScriptPlayer.publish(publishPayload);
      expect(fakePlayer.publish).toHaveBeenCalledWith(publishPayload);
    });

    it("should pass through backfill lookups for real topics when requested", async () => {
      // GIVEN - a player with an initialized script and a real input topic
      const fakePlayer = new FakePlayer() as FakePlayer & {
        getBackfillMessages: jest.Mock;
      };
      const backfillMessage = {
        topic: "/np_input",
        receiveTime: RosTimeBuilder.time({ sec: 0, nsec: 1 }),
        message: {
          payload: "baz",
        },
        schemaName: "foo",
        sizeInBytes: 0,
      };
      fakePlayer.getBackfillMessages = jest.fn().mockResolvedValue([backfillMessage]);
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      userScriptPlayer.setListener(async () => {
        // no-op
      });

      const activeDataWithInput = {
        ...basicPlayerState,
        topics: [{ name: "/np_input", schemaName: "foo" }],
        datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
      };

      await fakePlayer.emit({ activeData: activeDataWithInput });
      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      // WHEN - requesting backfill messages for both the real and virtual topics
      const result = await userScriptPlayer.getBackfillMessages({
        topics: mockTopicSelection("/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`),
        time: RosTimeBuilder.time({ sec: 0, nsec: 1 }),
      });

      // THEN - only the real topic is forwarded to the underlying player
      expect(fakePlayer.getBackfillMessages).toHaveBeenCalledWith({
        topics: mockTopicSelection("/np_input"),
        time: RosTimeBuilder.time({ sec: 0, nsec: 1 }),
      });
      expect(result).toEqual([backfillMessage]);
    });

    it("should return no messages when backfill lookups only include virtual topics", async () => {
      // GIVEN - a player with an initialized script whose output topic is virtual
      const fakePlayer = new FakePlayer() as FakePlayer & {
        getBackfillMessages: jest.Mock;
      };
      fakePlayer.getBackfillMessages = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      userScriptPlayer.setListener(async () => {
        // no-op
      });

      const activeDataWithInput = {
        ...basicPlayerState,
        topics: [{ name: "/np_input", schemaName: "foo" }],
        datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
      };

      await fakePlayer.emit({ activeData: activeDataWithInput });
      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      // WHEN - requesting backfill messages only for the script output topic
      const result = await userScriptPlayer.getBackfillMessages({
        topics: mockTopicSelection(`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`),
        time: RosTimeBuilder.time({ sec: 0, nsec: 1 }),
      });

      // THEN - the request short-circuits without calling the underlying player
      expect(fakePlayer.getBackfillMessages).not.toHaveBeenCalled();
      expect(result).toEqual([]);
    });

    it("should return no messages when the wrapped player does not support lookups", async () => {
      // GIVEN - a script player backed by a player without the optional API
      const userScriptPlayer = new UserScriptPlayer(new FakePlayer(), defaultUserScriptActions);
      userScriptPlayer.setListener(async () => {
        // no-op
      });

      // WHEN - requesting a lookup for a real topic
      const result = await userScriptPlayer.getBackfillMessages({
        topics: mockTopicSelection("/np_input"),
        time: RosTimeBuilder.time({ sec: 0, nsec: 1 }),
      });

      // THEN - the script player reports that no messages are available
      expect(result).toEqual([]);
    });
  });

  describe("resetWorkers", () => {
    function setup(overrides?: Partial<typeof defaultUserScriptActions>) {
      const fakePlayer = new FakePlayer();
      const mockSetRosLib = jest.fn();
      const mockSetTypesLib = jest.fn();
      const actions = {
        ...defaultUserScriptActions,
        setUserScriptRosLib: mockSetRosLib,
        setUserScriptTypesLib: mockSetTypesLib,
        ...overrides,
      };
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, actions);
      return { fakePlayer, userScriptPlayer, actions, mockSetRosLib, mockSetTypesLib };
    }

    const activeDataWithInput = {
      ...basicPlayerState,
      messages: [] as MessageEvent[],
      topics: [{ name: "/np_input", schemaName: "foo" }],
      datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
    };

    it("calls setUserScriptRosLib and setUserScriptTypesLib when scripts are initialized", async () => {
      // Given
      const { fakePlayer, userScriptPlayer, mockSetRosLib, mockSetTypesLib } = setup();

      void userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const [done] = setListenerHelper(userScriptPlayer);

      // When
      await fakePlayer.emit({ activeData: activeDataWithInput });
      await done;

      // Then
      expect(mockSetRosLib).toHaveBeenCalledWith(expect.any(String));
      expect(mockSetTypesLib).toHaveBeenCalledWith(expect.any(String));
    });

    it("does not call lib setters when no player state is available yet", async () => {
      // Given
      const { userScriptPlayer, mockSetRosLib, mockSetTypesLib } = setup();

      // When
      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      // Then
      expect(mockSetRosLib).not.toHaveBeenCalled();
      expect(mockSetTypesLib).not.toHaveBeenCalled();
    });

    it("skips reset when no scripts are registered and none are provided", async () => {
      // Given
      const { fakePlayer, userScriptPlayer, mockSetRosLib } = setup();

      const [done] = setListenerHelper(userScriptPlayer);

      // When
      await fakePlayer.emit({ activeData: activeDataWithInput });
      await done;

      // Then
      expect(mockSetRosLib).not.toHaveBeenCalled();
    });

    it("terminates previous registrations when scripts change", async () => {
      // Given
      const { fakePlayer, userScriptPlayer } = setup();

      void userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const [first, second] = setListenerHelper(userScriptPlayer, 2);

      await fakePlayer.emit({ activeData: activeDataWithInput });
      await first;

      // When
      const updatedCode = nodeUserCode.replace("abc", "xyz");
      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: updatedCode },
      });

      await fakePlayer.emit({
        activeData: { ...activeDataWithInput, messages: [upstreamFirst] },
      });

      const result = await second;

      // Then
      expect(result?.messages.length).toBeGreaterThan(0);
    });

    it("emits state with new topics when a script is added after initial emit", async () => {
      // Given
      const { fakePlayer, userScriptPlayer } = setup();

      const [first, second] = setListenerHelper(userScriptPlayer, 2);

      await fakePlayer.emit({ activeData: activeDataWithInput });

      const initialResult = await first;

      // When
      expect(initialResult?.topicNames).not.toContain(`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`);

      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const updatedResult = await second;

      // Then
      expect(updatedResult?.topicNames).toContain(`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`);
    });
  });

  describe("user node behavior", () => {
    it("exposes user node topics when available", async () => {
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });

      void userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const [done] = setListenerHelper(userScriptPlayer);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [],
          currentTime: { sec: 0, nsec: 0 },
          topics: [{ name: "/np_input", schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      const { topicNames, messages } = (await done)!;

      expect(mockSetNodeDiagnostics.mock.calls).toEqual([[nodeId, []]]);
      expect(messages.length).toEqual(0);
      expect(topicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);
    });

    it("updates when topics change", async () => {
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });

      const [done1, done2, done3] = setListenerHelper(userScriptPlayer, 3);

      const activeData = {
        ...basicPlayerState,
        messages: [],
        currentTime: { sec: 0, nsec: 0 },
        topics: [],
        datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
      };
      await fakePlayer.emit({ activeData });

      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });
      await done1;

      await fakePlayer.emit({
        activeData: {
          ...activeData,
          topics: [{ name: "/np_input", schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }],
        },
      });

      let { topicNames, messages } = await done2!;

      expect(messages.length).toEqual(0);
      expect(topicNames).toEqual([`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);

      ({ topicNames, messages } = await done3!);
      expect(messages.length).toEqual(0);
      expect(topicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);

      expect(mockSetNodeDiagnostics.mock.calls).toEqual([
        [
          nodeId,
          [
            {
              code: ERROR_CODES.InputTopicsChecker.NO_TOPIC_AVAIL,
              message: `Input "/np_input" is not yet available`,
              severity: DIAGNOSTIC_SEVERITY.Error,
              source: SOURCES.InputTopicsChecker,
            },
          ],
        ],
        [nodeId, []],
      ]);
    });

    it("memoizes topics and datatypes (even after seeking / reinitializing nodes)", async () => {
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });

      const [done1, done2, done3] = setListenerHelper(userScriptPlayer, 3);

      await userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const activeData: PlayerStateActiveData = {
        ...basicPlayerState,
        messages: [],
        currentTime: { sec: 0, nsec: 0 },
        topics: [{ name: "/np_input", schemaName: "/np_input_datatype" }],
        datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
      };

      await fakePlayer.emit({ activeData });
      const { topics: firstTopics, datatypes: firstDatatypes } = (await done1)!;
      expect(firstTopics).toEqual<typeof firstTopics>([
        { name: "/np_input", schemaName: "/np_input_datatype" },
        { name: "/studio_script/1", schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` },
      ]);
      expect(firstDatatypes).toEqual(
        new Map([
          ["foo", { definitions: [] }],
          [
            `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
            {
              definitions: [
                {
                  name: "custom_np_field",
                  type: "string",
                  isArray: false,
                  isComplex: false,
                  arrayLength: undefined,
                },
                {
                  name: "value",
                  type: "string",
                  isArray: false,
                  isComplex: false,
                  arrayLength: undefined,
                },
                {
                  name: "stamp",
                  type: "float64",
                  isArray: false,
                  isComplex: false,
                  arrayLength: undefined,
                },
              ],
            },
          ],
          ...basicDatatypes,
        ]),
      );

      // Seek should keep topics memoized.
      await fakePlayer.emit({ activeData: { ...activeData, lastSeekTime: 123 } });
      const { topics: secondTopics, datatypes: secondDatatypes } = (await done2)!;
      expect(secondTopics).toBe(firstTopics);
      expect(secondDatatypes).toBe(firstDatatypes);

      // Changing topics/datatypes should not memoize.
      await fakePlayer.emit({ activeData: { ...activeData, topics: [], datatypes: new Map() } });
      const { topics: thirdTopics, datatypes: thirdDatatypes } = (await done3)!;
      expect(thirdTopics).not.toBe(firstTopics);
      expect(thirdDatatypes).not.toBe(firstDatatypes);
    });

    it("outputs updated messages on next when user script is changed with no new messages as part of active state", async () => {
      const fakePlayer = new FakePlayer();
      const mockAddUserNodeLogs = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: jest.fn(),
        addUserScriptLogs: mockAddUserNodeLogs,
      });

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      const nodeUserCodeBefore = `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        let lastStamp, lastReceiveTime;
        export default (message: { message: { payload: string } }): { custom_np_field: string, value: string } => {
          return { custom_np_field: "abc", value: message.message.payload };
        };
      `;
      await userScriptPlayer.setUserScripts({
        nodeId: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCodeBefore,
        },
      });

      const messagesArray = [upstreamFirst];

      const [done, nextDone] = setListenerHelper(userScriptPlayer, 2);

      const topics: Topic[] = [
        { name: "/np_input", schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` },
      ];
      const datatypes = new Map(Object.entries({ foo: { definitions: [] } }));

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: messagesArray,
          currentTime: { sec: 0, nsec: 0 },
          topics,
          datatypes,
        },
      });

      (await done)!;

      const nodeUserCodeAfter = `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        let lastStamp, lastReceiveTime;
        export default (message: { message: { payload: string } }): { custom_np_field: string, value: string } => {
          return { custom_np_field: "COMPLETELY_DIFFERENT", value: message.message.payload };
        };
      `;
      await userScriptPlayer.setUserScripts({
        nodeId: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCodeAfter,
        },
      });

      // Pretend the player emits again (playing) but not our user script input messages
      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [],
          currentTime: { sec: 0, nsec: 0 },
          topics,
          datatypes,
        },
      });

      const { messages: newMessages }: any = await nextDone;

      // We should still receive updated output messages even though there were no new input messages
      expect(newMessages).toEqual([
        {
          message: {
            custom_np_field: "COMPLETELY_DIFFERENT",
            value: "bar",
          },
          receiveTime: {
            nsec: 1,
            sec: 0,
          },
          schemaName: "/studio_script/1",
          sizeInBytes: 0,
          topic: "/studio_script/1",
        },
      ]);
    });

    it("outputs updated messages on when user script is changed and player is paused", async () => {
      const fakePlayer = new FakePlayer();
      const mockAddUserNodeLogs = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: jest.fn(),
        addUserScriptLogs: mockAddUserNodeLogs,
      });

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      const nodeUserCodeBefore = `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        let lastStamp, lastReceiveTime;
        export default (message: { message: { payload: string } }): { custom_np_field: string, value: string } => {
          return { custom_np_field: "abc", value: message.message.payload };
        };
      `;
      await userScriptPlayer.setUserScripts({
        nodeId: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCodeBefore,
        },
      });

      const messagesArray = [upstreamFirst];

      const [done, nextDone] = setListenerHelper(userScriptPlayer, 2);

      const topics: Topic[] = [
        { name: "/np_input", schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` },
      ];
      const datatypes = new Map(Object.entries({ foo: { definitions: [] } }));

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          isPlaying: false,
          messages: messagesArray,
          currentTime: { sec: 0, nsec: 0 },
          topics,
          datatypes,
        },
      });

      (await done)!;

      const nodeUserCodeAfter = `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        let lastStamp, lastReceiveTime;
        export default (message: { message: { payload: string } }): { custom_np_field: string, value: string } => {
          return { custom_np_field: "COMPLETELY_DIFFERENT", value: message.message.payload };
        };
      `;
      await userScriptPlayer.setUserScripts({
        nodeId: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCodeAfter,
        },
      });

      const { messages: newMessages }: any = await nextDone;

      // The internal re-processing from updating the user script should only contain the new script
      // output and not upstream messages
      expect(newMessages).toEqual([
        {
          message: {
            custom_np_field: "COMPLETELY_DIFFERENT",
            value: "bar",
          },
          receiveTime: {
            nsec: 1,
            sec: 0,
          },
          schemaName: "/studio_script/1",
          sizeInBytes: 0,
          topic: "/studio_script/1",
        },
      ]);
    });

    it("subscribes to underlying topics when nodeInfo is added", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const done = setListenerHelper(userScriptPlayer)[0]!;

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [],
          currentTime: { sec: 0, nsec: 0 },
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      const { topicNames } = await done;
      void userScriptPlayer.setUserScripts({
        nodeId: { name: "someNodeName", sourceCode: nodeUserCode },
      });
      userScriptPlayer.setSubscriptions(topicNames.map((topic) => ({ topic })));
      await delay(10); // wait for subscriptions to take effect
      expect(fakePlayer.subscriptions).toEqual([{ topic: "/np_input" }]);
    });

    it("does not subscribe to all fields when user node is unused", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      const topicNames = ["/np_input"];
      void userScriptPlayer.setUserScripts({
        nodeId: { name: "someNodeName", sourceCode: nodeUserCode },
      });
      userScriptPlayer.setSubscriptions(topicNames.map((topic) => ({ topic, fields: ["a"] })));
      await delay(10); // wait for subscriptions to take effect

      // A direct subscription to a topic should maintain the requested fields.
      expect(fakePlayer.subscriptions).toEqual([{ topic: "/np_input", fields: ["a"] }]);
    });

    it("requests full subscriptions for input topics", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      // Bootstrap the node.
      const done = setListenerHelper(userScriptPlayer)[0]!;
      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [],
          currentTime: { sec: 0, nsec: 0 },
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });
      await done;
      void userScriptPlayer.setUserScripts({
        nodeId: { name: "someNodeName", sourceCode: nodeUserCode },
      });

      // Subscribe to a slice of the output topic and a slice of the input topic.
      userScriptPlayer.setSubscriptions([
        { topic: "/np_input", fields: ["a"] },
        { topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, fields: ["a"], preloadType: "partial" },
        { topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, fields: ["a"], preloadType: "full" },
      ]);

      // Wait for subscriptions to take effect.
      await delay(10);

      // The underlying player subscription should not be sliced since we don't know which fields of
      // the message the script will use.
      expect(fakePlayer.subscriptions).toEqual([
        { topic: "/np_input", preloadType: "full" },
        { topic: "/np_input" },
      ]);
    });

    it("subscribes to underlying topics even when user script has a compilation error", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const [done] = setListenerHelper(userScriptPlayer);

      void userScriptPlayer.setUserScripts({
        nodeId: { name: "someNodeName", sourceCode: nodeUserCodeWithCompileError },
      });
      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [],
          currentTime: { sec: 0, nsec: 0 },
          topics: [],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });
      await done;

      userScriptPlayer.setSubscriptions([{ topic: "some_output" }]);
      await Promise.resolve(); // wait for subscriptions to take effect
      expect(fakePlayer.subscriptions).toEqual([{ topic: "/np_input", preloadType: "partial" }]);
    });

    it("does not produce messages from UserNodes if not subscribed to", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const [done] = setListenerHelper(userScriptPlayer);

      void userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      const { messages, topicNames } = (await done)!;
      expect(topicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);
      expect(messages).toEqual([upstreamFirst]);
    });

    it("produces messages from user input node code with messages produced from underlying player", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const [done] = setListenerHelper(userScriptPlayer);

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      await userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      const { messages } = (await done)!;

      expect(messages).toEqual([
        upstreamFirst,
        {
          topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          receiveTime: upstreamFirst.receiveTime,
          message: { custom_np_field: "abc", value: "bar", stamp: expect.any(Number) },
          schemaName: "/studio_script/1",
          sizeInBytes: 0,
        },
      ]);
    });

    it("does not add to logs when there is no 'log' invocation in the user code", async () => {
      const fakePlayer = new FakePlayer();
      const mockAddUserNodeLogs = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: jest.fn(),
        addUserScriptLogs: mockAddUserNodeLogs,
      });

      const [done] = setListenerHelper(userScriptPlayer);

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      await userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      await done;
      expect(mockAddUserNodeLogs).not.toHaveBeenCalled();
    });

    it("adds to logs even when there is a runtime error", async () => {
      const fakePlayer = new FakePlayer();
      const addUserNodeLogs = jest.fn();
      const setUserNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        addUserScriptLogs: addUserNodeLogs,
        setUserScriptDiagnostics: setUserNodeDiagnostics,
      });
      const datatypes: RosDatatypes = new Map(
        Object.entries({ foo: { definitions: [{ name: "payload", type: "string" }] } }),
      );
      const topics: Topic[] = [{ name: "/np_input", schemaName: "std_msgs/Header" }];

      const [done1, done2] = setListenerHelper(userScriptPlayer, 2);
      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      await userScriptPlayer.setUserScripts({
        [nodeId]: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCodeWithLogAndError,
        },
      });

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics,
          datatypes,
        },
      });
      await done1;

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamSecond],
          currentTime: upstreamSecond.receiveTime,
          topics,
          datatypes,
        },
      });
      await done2;

      expect(addUserNodeLogs.mock.calls).toEqual([
        [nodeId, [{ source: "processMessage", value: "Running. Will fail." }]],
        [nodeId, [{ source: "processMessage", value: "Running. Will succeed." }]],
      ]);
      // Errors are not immediately cleared by successful calls -- they stick around for the user
      // to read.
      expect(setUserNodeDiagnostics).toHaveBeenLastCalledWith(nodeId, [
        {
          code: ERROR_CODES.RUNTIME,
          message: "Error: Error!",
          severity: DIAGNOSTIC_SEVERITY.Error,
          source: SOURCES.Runtime,
        },
      ]);
    });

    it("skips publishing messages if a node does not produce a message", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const [done, nextDone] = setListenerHelper(userScriptPlayer, 2);

      const unionTypeReturn = `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        let lastStamp, lastReceiveTime;
        export default (message: { message: { payload: string } }): { custom_np_field: string, value: string } | undefined => {
          if (message.message.payload === "bar") {
            return;
          }
          return { custom_np_field: "abc", value: message.message.payload };
        };
      `;

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      await userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: unionTypeReturn },
      });

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      const result = (await done)!;
      expect(result.messages).toEqual([upstreamFirst]);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamSecond],
          currentTime: upstreamSecond.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });

      const nextResult: any = await nextDone;
      expect(nextResult.messages).toEqual([
        upstreamSecond,
        {
          topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          receiveTime: upstreamSecond.receiveTime,
          message: { custom_np_field: "abc", value: "baz" },
          schemaName: "/studio_script/1",
          sizeInBytes: 0,
        },
      ]);
    });

    it("should error if multiple nodes output to the same topic", async () => {
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });
      const [done] = setListenerHelper(userScriptPlayer);

      void userScriptPlayer.setUserScripts({
        [`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCode,
        },
        [`${DEFAULT_STUDIO_SCRIPT_PREFIX}2`]: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}2`,
          sourceCode: nodeUserCode,
        },
      });
      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      const { messages, topics } = (await done)!;

      expect(messages).toHaveLength(2);
      expect(topics).toEqual<typeof topics>([
        { name: "/np_input", schemaName: "std_msgs/Header" },
        {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
        },
      ]);
      expect(mockSetNodeDiagnostics).toHaveBeenCalledWith(`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, []);
      expect(mockSetNodeDiagnostics).toHaveBeenCalledWith(`${DEFAULT_STUDIO_SCRIPT_PREFIX}2`, [
        {
          source: SOURCES.OutputTopicChecker,
          severity: DIAGNOSTIC_SEVERITY.Error,
          message: `Output "${DEFAULT_STUDIO_SCRIPT_PREFIX}1" must be unique`,
          code: ERROR_CODES.OutputTopicChecker.NOT_UNIQUE,
        },
      ]);
    });

    it("should error if a user node outputs to an existing input topic", async () => {
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });
      const [done] = setListenerHelper(userScriptPlayer);

      void userScriptPlayer.setUserScripts({
        [`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCode,
        },
      });
      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [
            { name: "/np_input", schemaName: "std_msgs/Header" },
            { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, schemaName: "Something" },
          ],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      const { messages, topics } = (await done)!;

      expect(messages).toHaveLength(1);
      expect(topics).toEqual<typeof topics>([
        { name: "/np_input", schemaName: "std_msgs/Header" },
        { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, schemaName: "Something" },
      ]);
      expect(mockSetNodeDiagnostics).toHaveBeenCalledWith(`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, [
        {
          source: SOURCES.OutputTopicChecker,
          severity: DIAGNOSTIC_SEVERITY.Error,
          message: `Output topic "${DEFAULT_STUDIO_SCRIPT_PREFIX}1" is already present in the data source`,
          code: ERROR_CODES.OutputTopicChecker.EXISTING_TOPIC,
        },
      ]);
    });

    it("should handle multiple user nodes", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const [done] = setListenerHelper(userScriptPlayer);

      void userScriptPlayer.setUserScripts({
        [`${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          sourceCode: nodeUserCode,
        },
      });

      const nodeUserCode2 = nodeUserCode.replace(
        `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
        `${DEFAULT_STUDIO_SCRIPT_PREFIX}2`,
      );
      void userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
        [`${nodeId}2`]: {
          name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}2`,
          sourceCode: nodeUserCode2,
        },
      });

      userScriptPlayer.setSubscriptions([
        { topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` },
        { topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}2` },
      ]);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      const { messages } = (await done)!;

      expect(messages).toEqual([
        upstreamFirst,
        {
          topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
          receiveTime: upstreamFirst.receiveTime,
          message: { custom_np_field: "abc", value: "bar", stamp: expect.any(Number) },
          schemaName: "/studio_script/1",
          sizeInBytes: 0,
        },
        {
          topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}2`,
          receiveTime: upstreamFirst.receiveTime,
          message: { custom_np_field: "abc", value: "bar", stamp: expect.any(Number) },
          schemaName: "/studio_script/2",
          sizeInBytes: 0,
        },
      ]);
    });

    it("resets user node state on seek", async () => {
      const sourceCode = `
        let innerState = 0;
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        export default (): { innerState: number } => {
          innerState += 1;
          return { innerState };
        };
      `;

      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      void userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode },
      });

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);

      const [firstDone, secondDone] = setListenerHelper(userScriptPlayer, 2);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      await firstDone;

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamSecond],
          currentTime: upstreamSecond.receiveTime,
          lastSeekTime: 1,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      const { messages }: any = await secondDone;

      expect(messages[messages.length - 1].message).toEqual({
        innerState: 1,
      });
    });
    it.each([
      {
        code: `
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
          export default (messages: any): { num: number } => {
            if (messages.message) {
              throw new Error("error path");
            }
            return { num: 42 };
          };`,
        error: "Error: error path",
      },
      {
        code: `
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
          export default (messages: any): { num: number } => {
            if (messages.message) {
             const badPropertyAccess = messages.message.message.message;
            }
            return { num: 42 };
          };`,
        error: expect.stringMatching(/^TypeError:/),
      },
      {
        code: `
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
          const x: any = {};
          const y = x.bad.bad;
          export default (messages: any): { num: number } => {
            return { num: 42 };
          };`,
        error: expect.stringMatching(/^TypeError:/),
      },
      {
        code: `
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
          throw "";
          export default (messages: any): { num: number } => {
            return { num: 42 };
          };`,
        error: "Unknown error encountered registering this node.",
      },
      {
        code: `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        export default (messages: any): { num: number } => {
          throw ""
          return { num: 42 };
        };`,
        error: "Unknown error encountered running this node.",
      },
      {
        code: `
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
          export default (messages: any): { num: number } => {
          if (messages.message) {
            throw new Error("");
          }
            return { num: 42 };
          };`,
        error: "Error",
      },
      {
        code: `
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        if (inputs.length) {
          throw new Error("");
        }
        export default (messages: any): { num: number } => {
          return { num: 42 };
        };`,
        error: "Error",
      },
    ])("records runtime errors in the diagnostics handler", async ({ code, error }) => {
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });

      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
      void userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: code },
      });

      const [done] = setListenerHelper(userScriptPlayer);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      const { topicNames, messages } = (await done)!;
      expect(mockSetNodeDiagnostics).toHaveBeenLastCalledWith(nodeId, [
        {
          source: SOURCES.Runtime,
          severity: DIAGNOSTIC_SEVERITY.Error,
          message: error,
          code: ERROR_CODES.RUNTIME,
        },
      ]);
      // Sanity check to ensure none of the user node messages made it through if there was an error.
      expect(messages.map(({ topic }: any) => topic)).not.toContain(
        `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
      );
      expect(topicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);
    });

    it("properly clears user node registrations", async () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      void userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const [firstDone, secondDone, thirdDone] = setListenerHelper(userScriptPlayer, 3);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });

      const { topicNames: firstTopicNames }: any = await firstDone;
      expect(firstTopicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);

      await userScriptPlayer.setUserScripts({});
      const { topicNames: secondTopicNames }: any = await secondDone;
      expect(secondTopicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(
            Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
          ),
        },
      });
      const { topicNames: thirdTopicNames }: any = await thirdDone;
      expect(thirdTopicNames).toEqual(["/np_input"]);
    });

    it("properly sets diagnostics when there is an error", async () => {
      const code = `
        export const inputs = ["/np_input_does_not_exist"];
        export const output = "/bad_prefix";
        export default (messages: any): any => {};
      `;
      const fakePlayer = new FakePlayer();
      const mockSetNodeDiagnostics = jest.fn();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
        ...defaultUserScriptActions,
        setUserScriptDiagnostics: mockSetNodeDiagnostics,
      });

      void userScriptPlayer.setUserScripts({
        nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: code },
      });

      const [done] = setListenerHelper(userScriptPlayer);
      await fakePlayer.emit({ activeData: basicPlayerState });
      await done;
      expect(mockSetNodeDiagnostics).toHaveBeenLastCalledWith(nodeId, [
        {
          severity: DIAGNOSTIC_SEVERITY.Error,
          message: expect.any(String),
          source: SOURCES.InputTopicsChecker,
          code: ERROR_CODES.InputTopicsChecker.NO_TOPIC_AVAIL,
        },
      ]);
    });

    describe("user logging", () => {
      it("records logs in the logs handler", async () => {
        const code = `
        import { Time } from "ros";
        type InputTopicMsg = {header: {stamp: Time}};
        type Marker = {};
        type MarkerArray = { markers: Marker[] }

        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        const publisher = (message: { message: any }): MarkerArray => {
          log("inside publisher", message.message);
          return { markers: [] };
        };

        log(50, "ABC", null, undefined, 5 + 5);
        log({ "abc": 2, "def": false, });
        const add = (a: number, b: number): number => a + b;
        log("SUM: " + add(1, 2));

        export default publisher;
      `;

        const logs = [
          [
            { source: "registerScript", value: 50 },
            { source: "registerScript", value: "ABC" },
            { source: "registerScript", value: null },
            { source: "registerScript", value: undefined },
            { source: "registerScript", value: 10 },
            { source: "registerScript", value: { abc: 2, def: false } },
            { source: "registerScript", value: "SUM: 3" },
          ],
          [
            { source: "processMessage", value: "inside publisher" },
            { source: "processMessage", value: { payload: "bar" } },
          ],
        ];

        const fakePlayer = new FakePlayer();
        const mockAddNodeLogs = jest.fn();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
          ...defaultUserScriptActions,
          addUserScriptLogs: mockAddNodeLogs,
        });
        const [done] = setListenerHelper(userScriptPlayer);

        userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
        void userScriptPlayer.setUserScripts({
          [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}nodeName`, sourceCode: code },
        });

        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
            datatypes: new Map(
              Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
            ),
          },
        });

        const { topicNames } = (await done)!;
        expect(mockAddNodeLogs).toHaveBeenCalled();
        expect(mockAddNodeLogs.mock.calls).toEqual(logs.map((log) => [nodeId, log]));
        expect(topicNames).toEqual(["/np_input", `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`]);
      });

      it("does not record logs if there is an error", async () => {
        const code = `
        import { Time, Message } from "ros";
        type InputTopicMsg = {header: {stamp: Time}};
        type Marker = {};
        type MarkerArray = { markers: Marker[] }

        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}1";
        const publisher = (message: Message<InputTopicMsg>): MarkerArray => {
          log("inside publisher", message.message);
          return { markers: [] };
        };

        print("HELLO");

        export default publisher;
      `;

        const fakePlayer = new FakePlayer();
        const mockAddNodeLogs = jest.fn();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, {
          ...defaultUserScriptActions,
          addUserScriptLogs: mockAddNodeLogs,
        });
        const [done] = setListenerHelper(userScriptPlayer);

        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
            datatypes: new Map(
              Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
            ),
          },
        });

        userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
        void userScriptPlayer.setUserScripts({ nodeId: { name: "nodeName", sourceCode: code } });

        const { topicNames } = (await done)!;
        expect(mockAddNodeLogs.mock.calls).toEqual([]);
        expect(topicNames).toEqual(["/np_input"]);
      });
    });

    describe("datatypes", () => {
      it("updates the extracted datatype on a user code change", async () => {
        const sourceCode = `
        let innerState = 0;
        export const inputs = ["/np_input"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}innerState";
        export default (): { innerState: number } => {
          innerState += 1;
          return { innerState };
        };
      `;

        const fakePlayer = new FakePlayer();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
        const firstName = `${DEFAULT_STUDIO_SCRIPT_PREFIX}innerState`;

        void userScriptPlayer.setUserScripts({
          [nodeId]: { name: firstName, sourceCode },
        });
        userScriptPlayer.setSubscriptions([{ topic: firstName }]);

        // Update the name of the node.
        const secondName = `${DEFAULT_STUDIO_SCRIPT_PREFIX}state`;
        const secondSourceCode = sourceCode.replace(/innerState/g, "state");

        void userScriptPlayer.setUserScripts({
          [nodeId]: {
            name: secondName,
            sourceCode: secondSourceCode,
          },
        });
        userScriptPlayer.setSubscriptions([{ topic: secondName }]);

        const [done] = setListenerHelper(userScriptPlayer);

        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
            datatypes: new Map(
              Object.entries({ foo: { definitions: [] }, "std_msgs/Header": { definitions: [] } }),
            ),
          },
        });

        const { topics } = (await done)!;
        expect(topics).toEqual<typeof topics>([
          { name: "/np_input", schemaName: "std_msgs/Header" },
          {
            name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}state`,
            schemaName: `${DEFAULT_STUDIO_SCRIPT_PREFIX}state`,
          },
        ]);
      });
      it("uses dynamically generated type definitions", async () => {
        const sourceCode = `
          import { Input, Messages } from 'ros';
          let innerState = 0;
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}state";
          export default (message: Input<"/np_input">): Messages.std_msgs__Header => {
            return message.message;
          };
        `;

        const fakePlayer = new FakePlayer();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
        const firstName = `${DEFAULT_STUDIO_SCRIPT_PREFIX}state`;

        void userScriptPlayer.setUserScripts({
          [nodeId]: { name: firstName, sourceCode },
        });
        userScriptPlayer.setSubscriptions([{ topic: firstName }]);

        const [done] = setListenerHelper(userScriptPlayer);

        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
            datatypes: exampleDatatypes,
          },
        });

        const { topics } = (await done)!;
        expect(topics).toEqual<typeof topics>([
          { name: "/np_input", schemaName: "std_msgs/Header" },
          { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}state`, schemaName: "std_msgs/Header" },
        ]);
      });
      it("does not override dynamically generated datatypes with built-in datatypes", async () => {
        const fakePlayer = new FakePlayer();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
        void userScriptPlayer.setUserScripts({
          nodeId: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
        });

        const [done] = setListenerHelper(userScriptPlayer);
        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            // Emit datatypes which includes the built-in type `std_msgs/Header`.
            datatypes: new Map(
              Object.entries({
                "std_msgs/Header": {
                  definitions: [
                    { type: "string", name: "some_field", isArray: false, isComplex: false },
                  ],
                },
              }),
            ),
          },
        });

        // We expect that the player's emitted `std_msgs/Header` datatype was not overriden by the
        // built-in type.
        const { datatypes } = (await done)!;
        expect(datatypes?.get("std_msgs/Header")).toEqual({
          definitions: [{ type: "string", name: "some_field", isArray: false, isComplex: false }],
        });
      });
    });

    describe("global variable behavior", () => {
      it("passes global variables to nodes", async () => {
        const fakePlayer = new FakePlayer();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
        const [done, done2] = setListenerHelper(userScriptPlayer, 2);

        userScriptPlayer.setGlobalVariables({ globalValue: "aaa" });
        userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1` }]);
        await userScriptPlayer.setUserScripts({
          [nodeId]: {
            name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
            sourceCode: nodeUserCodeWithGlobalVars,
          },
        });

        const activeData: PlayerStateActiveData = {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        };
        await fakePlayer.emit({ activeData });

        const { messages } = (await done)!;
        expect(messages).toEqual([
          upstreamFirst,
          {
            topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
            receiveTime: upstreamFirst.receiveTime,
            message: { custom_np_field: "aaa", value: "aaa" },
            schemaName: "/studio_script/1",
            sizeInBytes: 0,
          },
        ]);

        userScriptPlayer.setGlobalVariables({ globalValue: "bbb" });
        await fakePlayer.emit({ activeData });

        const { messages: messages2 } = (await done2)!;
        expect(messages2).toEqual([
          upstreamFirst,
          {
            topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`,
            receiveTime: upstreamFirst.receiveTime,
            message: { custom_np_field: "bbb", value: "bbb" },
            schemaName: "/studio_script/1",
            sizeInBytes: 0,
          },
        ]);
      });

      it("forwards global variables to wrapped player", async () => {
        // Given
        const fakePlayer = new FakePlayer();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
        const setGlobalVariablesSpy = jest.spyOn(fakePlayer, "setGlobalVariables");
        const globalVariables = GlobalVariableBuilder.globalVariables();

        // When
        userScriptPlayer.setGlobalVariables(globalVariables);

        // Then
        expect(setGlobalVariablesSpy).toHaveBeenCalledWith(globalVariables);
      });

      it("forwards global variable updates to topic aliasing player for extension callbacks", async () => {
        // Given
        const fakePlayer = new FakePlayer();
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
        const setGlobalVariablesSpy = jest.spyOn(fakePlayer, "setGlobalVariables");
        const initialGlobalVariables: GlobalVariables = { testVar: BasicBuilder.string() };
        userScriptPlayer.setGlobalVariables(initialGlobalVariables);

        expect(setGlobalVariablesSpy).toHaveBeenCalledWith(initialGlobalVariables);

        // Simulate global variables being updated again (like when user edits variables in UI)
        const updatedGlobalVariables: GlobalVariables = {
          testVar: BasicBuilder.string(),
          ...GlobalVariableBuilder.globalVariables(),
        };

        // When
        userScriptPlayer.setGlobalVariables(updatedGlobalVariables);

        // Then
        expect(setGlobalVariablesSpy).toHaveBeenCalledWith(updatedGlobalVariables);
        expect(setGlobalVariablesSpy).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("node registration caching", () => {
    let fakePlayer: FakePlayer;
    let userScriptPlayer: UserScriptPlayer;
    let emit: any;
    let expectFromSource: any;
    let callCount: any;

    beforeEach(() => {
      const messageSpy = jest.spyOn(MockUserScriptPlayerWorker.prototype, "messageSpy");
      callCount = (action: any) => {
        return messageSpy.mock.calls.filter(([a]) => a === action).length;
      };

      fakePlayer = new FakePlayer();
      userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      const topics: Topic[] = [{ name: "/np_input", schemaName: "std_msgs/Header" }];
      const datatypes = new Map(Object.entries({ foo: { definitions: [] } }));

      emit = async () => {
        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics,
            datatypes,
          },
        });
      };

      expectFromSource = (messages: any, sourceIndex: number) => {
        expect(messages).toEqual([
          upstreamFirst,
          {
            topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}0`,
            receiveTime: upstreamFirst.receiveTime,
            message: { key: sourceIndex },
            schemaName: "/studio_script/0",
            sizeInBytes: 0,
          },
        ]);
      };
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const [userNode0, userNode1, userNode2] = new Array(3).fill(0).map((_, i) => {
      return {
        name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}0`,
        sourceCode: `
          export const inputs = ["/np_input"];
          export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}0";
          export default (): { key: number } => {
            return { key: ${i} };
          };
        `,
      };
    }) as [UserScript, UserScript, UserScript];

    it("creates node registrations when userNodes change", async () => {
      const donePromises = setListenerHelper(userScriptPlayer, 5);
      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}0` }]);

      // New node 0, needs registration
      await userScriptPlayer.setUserScripts({ nodeId0: userNode0 });
      emit();
      const { messages: messages0 } = (await donePromises[0])!;
      expectFromSource(messages0, 0);
      expect(callCount("transform")).toBe(1);
      expect(callCount("processMessage")).toBe(1);

      // New node 1, needs registration
      await userScriptPlayer.setUserScripts({ nodeId1: userNode1 });
      emit();
      const { messages: messages1 } = (await donePromises[1])!;
      expectFromSource(messages1, 1);
      expect(callCount("transform")).toBe(2);

      // Should use cached registration from 0
      await userScriptPlayer.setUserScripts({ nodeId0: userNode0 });
      emit();
      const { messages: messages2 } = (await donePromises[2])!;
      expectFromSource(messages2, 0);
      expect(callCount("transform")).toBe(2); // Still 2

      // Should use cached registration from 1
      await userScriptPlayer.setUserScripts({ nodeId0: userNode0 });
      emit();
      const { messages: messages3 } = (await donePromises[3])!;
      expectFromSource(messages3, 0);
      expect(callCount("transform")).toBe(2); // Still 2

      await userScriptPlayer.setUserScripts({ nodeId2: userNode2 });
      emit();
      const { messages: messages4 } = (await donePromises[4])!;
      expectFromSource(messages4, 2);
      expect(callCount("transform")).toBe(3);

      // We'll still call registerScript and processMessage for every emit()
      expect(callCount("registerScript")).toBe(5);
      expect(callCount("processMessage")).toBe(5);
    });

    it("re-transforms the code when topics change", async () => {
      const donePromises = setListenerHelper(userScriptPlayer, 5);
      userScriptPlayer.setSubscriptions([{ topic: `${DEFAULT_STUDIO_SCRIPT_PREFIX}0` }]);

      // New node 0, needs registration
      await userScriptPlayer.setUserScripts({ nodeId0: userNode0 });
      await emit();
      const { messages: messages0 } = (await donePromises[0])!;
      expectFromSource(messages0, 0);
      expect(callCount("transform")).toBe(1);
      expect(callCount("processMessage")).toBe(1);

      // No change to topics, no new transform
      await emit();
      expect(callCount("transform")).toBe(1);

      // Emit with new topics
      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries({ foo: { definitions: [] } })),
        },
      });
      expect(callCount("transform")).toBe(2);
    });
  });

  describe("getBatchIterator", () => {
    const outputTopic = `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`;

    async function setupScriptPlayer(
      mockBatchIterator?: (topic: string) => AsyncIterableIterator<any> | undefined,
    ) {
      const fakePlayer = new FakePlayer();

      if (mockBatchIterator) {
        jest.spyOn(fakePlayer, "getBatchIterator").mockImplementation(mockBatchIterator);
      }

      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      void userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const [done] = setListenerHelper(userScriptPlayer);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries(exampleDatatypes)),
        },
      });
      await done;

      return { fakePlayer, userScriptPlayer };
    }

    it("delegates to underlying player for non-script topics", async () => {
      const fakePlayer = new FakePlayer();
      const mockIterator = (async function* () {
        yield {
          type: "message-event" as const,
          msgEvent: upstreamFirst,
        };
      })();
      const getBatchIteratorSpy = jest
        .spyOn(fakePlayer, "getBatchIterator")
        .mockReturnValue(mockIterator);

      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      void setListenerHelper(userScriptPlayer);

      const result = userScriptPlayer.getBatchIterator("/np_input");
      expect(getBatchIteratorSpy).toHaveBeenCalledWith("/np_input", undefined);
      expect(result).toBe(mockIterator);
    });

    it("forwards range options to underlying player for non-script topics", () => {
      const fakePlayer = new FakePlayer();
      const mockIterator = (async function* () {})();
      const getBatchIteratorSpy = jest
        .spyOn(fakePlayer, "getBatchIterator")
        .mockReturnValue(mockIterator);
      const range = { start: { sec: 1, nsec: 0 }, end: { sec: 2, nsec: 0 } };

      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      void setListenerHelper(userScriptPlayer);

      const result = userScriptPlayer.getBatchIterator("/np_input", range);
      expect(getBatchIteratorSpy).toHaveBeenCalledWith("/np_input", range);
      expect(result).toBe(mockIterator);
    });

    it("returns undefined for unknown topics when underlying player returns undefined", () => {
      const fakePlayer = new FakePlayer();
      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);
      void setListenerHelper(userScriptPlayer);

      const result = userScriptPlayer.getBatchIterator("/unknown_topic");
      expect(result).toBeUndefined();
    });

    it("returns a transforming iterator for script output topics", async () => {
      const fakePlayer = new FakePlayer();

      const inputMessages = [
        MessageEventBuilder.messageEvent({ topic: "/np_input", receiveTime: { sec: 0, nsec: 1 } }),
        MessageEventBuilder.messageEvent({
          topic: "/np_input",
          receiveTime: { sec: 0, nsec: 2 },
        }),
      ];

      jest.spyOn(fakePlayer, "getBatchIterator").mockImplementation((topic) => {
        if (topic === "/np_input") {
          return (async function* () {
            for (const msg of inputMessages) {
              yield { type: "message-event" as const, msgEvent: msg };
            }
          })();
        }
        return undefined;
      });

      const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

      void userScriptPlayer.setUserScripts({
        [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
      });

      const [done] = setListenerHelper(userScriptPlayer);

      await fakePlayer.emit({
        activeData: {
          ...basicPlayerState,
          messages: [upstreamFirst],
          currentTime: upstreamFirst.receiveTime,
          topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
          datatypes: new Map(Object.entries(exampleDatatypes)),
        },
      });
      await done;

      const iterator = userScriptPlayer.getBatchIterator(outputTopic);
      expect(iterator).toBeDefined();

      const results: MessageEvent[] = [];
      for await (const result of iterator!) {
        if (result.type === "message-event") {
          results.push(result.msgEvent);
        }
      }

      expect(results).toHaveLength(2);
      expect(results[0]!.topic).toBe(outputTopic);
      expect(results[1]!.topic).toBe(outputTopic);
    });

    it("passes through stamp results from the underlying iterator", async () => {
      const stamp = { sec: 1, nsec: 0 };

      const { userScriptPlayer } = await setupScriptPlayer((topic) => {
        if (topic === "/np_input") {
          return (async function* () {
            yield { type: "stamp" as const, stamp };
          })();
        }
        return undefined;
      });

      const iterator = userScriptPlayer.getBatchIterator(outputTopic);
      expect(iterator).toBeDefined();

      const results = [];
      for await (const result of iterator!) {
        results.push(result);
      }

      expect(results).toHaveLength(1);
      expect(results[0]).toEqual({ type: "stamp", stamp });
    });

    it("returns undefined for output topics when input topic has no iterator", async () => {
      const { userScriptPlayer } = await setupScriptPlayer();

      const iterator = userScriptPlayer.getBatchIterator(outputTopic);
      expect(iterator).toBeUndefined();
    });
    it("returns an independent iterator when range options are provided", async () => {
      const { userScriptPlayer } = await setupScriptPlayer((topic) => {
        if (topic === "/np_input") {
          return (async function* () {
            yield { type: "message-event" as const, msgEvent: upstreamFirst };
          })();
        }
        return undefined;
      });

      const iterator = userScriptPlayer.getBatchIterator(outputTopic, {
        start: { sec: 0, nsec: 0 },
        end: { sec: 1, nsec: 0 },
      });
      expect(iterator).toBeDefined();

      const results: MessageEvent[] = [];
      for await (const result of iterator!) {
        if (result.type === "message-event") {
          results.push(result.msgEvent);
        }
      }

      expect(results).toHaveLength(1);
      expect(results[0]!.topic).toBe(outputTopic);
    });

    it("forwards cancellation but strips the script output channel from bounded input reads", async () => {
      const getBatchIterator = jest.fn(() => undefined);
      const { userScriptPlayer } = await setupScriptPlayer(getBatchIterator);
      const start = { sec: 1, nsec: 0 };
      const abort = new AbortController().signal;

      userScriptPlayer.getBatchIterator(outputTopic, {
        channelId: nativeChannelId(outputTopic, outputTopic),
        start,
        abort,
      });

      expect(getBatchIterator).toHaveBeenCalledWith("/np_input", { start, abort });
    });

    it("returns undefined when range options are provided but input has no iterator", async () => {
      const { userScriptPlayer } = await setupScriptPlayer(() => undefined);

      const result = userScriptPlayer.getBatchIterator(outputTopic, {
        start: { sec: 0, nsec: 0 },
        end: { sec: 1, nsec: 0 },
      });
      expect(result).toBeUndefined();
    });

    it("reuses the shared cache when only an abort signal is passed", async () => {
      // Given a script player whose input topic counts upstream iterator creations
      let callCount = 0;
      const { userScriptPlayer } = await setupScriptPlayer((topic) => {
        if (topic === "/np_input") {
          callCount++;
          return (async function* () {
            yield { type: "message-event" as const, msgEvent: upstreamFirst };
          })();
        }
        return undefined;
      });

      // When two full-range subscribers each pass their own abort signal
      const iter1 = userScriptPlayer.getBatchIterator(outputTopic, {
        abort: new AbortController().signal,
      });
      const iter2 = userScriptPlayer.getBatchIterator(outputTopic, {
        abort: new AbortController().signal,
      });

      // Then both share a single upstream consumer
      expect(iter1).toBeDefined();
      expect(iter2).toBeDefined();
      expect(callCount).toBe(1);
    });

    describe("shared producer lifetime", () => {
      // Upstream that yields one message, then blocks until its abort signal fires.
      function blockingUpstream() {
        const upstream = { calls: 0, signals: [] as (AbortSignal | undefined)[], closed: false };
        let markClosed = () => {};
        const closed = new Promise<void>((resolve) => {
          markClosed = resolve;
        });
        const getBatchIterator = (topic: string, options?: { abort?: AbortSignal }) => {
          if (topic !== "/np_input") {
            return undefined;
          }
          upstream.calls++;
          upstream.signals.push(options?.abort);
          return (async function* () {
            try {
              yield { type: "message-event" as const, msgEvent: upstreamFirst };
              await new Promise<void>((resolve) => {
                options?.abort?.addEventListener("abort", () => {
                  resolve();
                });
              });
              yield { type: "message-event" as const, msgEvent: upstreamSecond };
            } finally {
              upstream.closed = true;
              markClosed();
            }
          })();
        };
        return { upstream, closed, getBatchIterator };
      }

      it("stops the producer and drops its cache when the last subscriber leaves early", async () => {
        // Given one subscriber that read the first message while the producer is still running
        const { upstream, getBatchIterator } = blockingUpstream();
        const { userScriptPlayer } = await setupScriptPlayer(getBatchIterator);
        const iter = userScriptPlayer.getBatchIterator(outputTopic)!;
        await iter.next();

        // When that subscriber leaves
        await iter.return?.(undefined);

        // Then the producer's input reads are aborted and already closed when return() resolves
        expect(upstream.signals[0]?.aborted).toBe(true);
        expect(upstream.closed).toBe(true);

        // And a new subscriber starts a fresh producer instead of the unfinished cache
        userScriptPlayer.getBatchIterator(outputTopic);
        expect(upstream.calls).toBe(2);
      });

      it("keeps the producer running while another subscriber remains", async () => {
        // Given two subscribers of the same shared producer
        const { upstream, getBatchIterator } = blockingUpstream();
        const { userScriptPlayer } = await setupScriptPlayer(getBatchIterator);
        const leaving = userScriptPlayer.getBatchIterator(outputTopic)!;
        const staying = userScriptPlayer.getBatchIterator(outputTopic)!;
        await leaving.next();
        await staying.next();

        // When only one of them leaves
        await leaving.return?.(undefined);

        // Then the producer is not aborted and the cache is still shared
        expect(upstream.signals[0]?.aborted).toBe(false);
        userScriptPlayer.getBatchIterator(outputTopic);
        expect(upstream.calls).toBe(1);
      });

      it("stops the producer when an unstarted and a started subscriber both leave", async () => {
        // Given one unstarted and one started subscriber of the same shared producer
        const { upstream, closed, getBatchIterator } = blockingUpstream();
        const { userScriptPlayer } = await setupScriptPlayer(getBatchIterator);
        const unstarted = userScriptPlayer.getBatchIterator(outputTopic)!;
        const started = userScriptPlayer.getBatchIterator(outputTopic)!;
        await started.next();

        // When both are closed
        await unstarted.return?.(undefined);
        await started.return?.(undefined);

        // Then the producer's input reads are aborted and closed
        expect(upstream.signals[0]?.aborted).toBe(true);
        await closed;
      });
    });

    it("reuses the shared cache when getBatchIterator is called twice without options", async () => {
      let callCount = 0;

      const { userScriptPlayer } = await setupScriptPlayer((topic) => {
        if (topic === "/np_input") {
          callCount++;
          return (async function* () {
            yield { type: "message-event" as const, msgEvent: upstreamFirst };
          })();
        }
        return undefined;
      });

      const iter1 = userScriptPlayer.getBatchIterator(outputTopic);
      const iter2 = userScriptPlayer.getBatchIterator(outputTopic);
      expect(iter1).toBeDefined();
      expect(iter2).toBeDefined();

      // The underlying player's getBatchIterator should only be called once for the shared cache
      expect(callCount).toBe(1);

      // Both iterators should yield the same result
      const results1: MessageEvent[] = [];
      for await (const r of iter1!) {
        if (r.type === "message-event") {
          results1.push(r.msgEvent);
        }
      }
      const results2: MessageEvent[] = [];
      for await (const r of iter2!) {
        if (r.type === "message-event") {
          results2.push(r.msgEvent);
        }
      }

      expect(results1).toHaveLength(1);
      expect(results2).toHaveLength(1);
      expect(results1[0]!.topic).toBe(outputTopic);
      expect(results2[0]!.topic).toBe(outputTopic);
    });

    describe("cache pruning", () => {
      // MAX_GLOBAL_BUFFER_SIZE is mocked to 5 for these tests

      function createInputIterator(messageCount: number) {
        return (topic: string) => {
          if (topic === "/np_input") {
            return (async function* () {
              for (let i = 0; i < messageCount; i++) {
                yield {
                  type: "message-event" as const,
                  msgEvent: MessageEventBuilder.messageEvent({
                    topic: "/np_input",
                    receiveTime: { sec: 0, nsec: i + 1 },
                    message: { payload: `msg_${i}` },
                    schemaName: "std_msgs/Header",
                  }),
                };
              }
            })();
          }
          return undefined;
        };
      }

      it("prunes cache when global buffer exceeds MAX_GLOBAL_BUFFER_SIZE", async () => {
        // Given
        const messageCount = 10; // exceeds mocked MAX_GLOBAL_BUFFER_SIZE of 5
        const { userScriptPlayer } = await setupScriptPlayer(createInputIterator(messageCount));

        const iter1 = userScriptPlayer.getBatchIterator(outputTopic);
        expect(iter1).toBeDefined();

        // Drain the first consumer fully - should prune after exceeding buffer size
        const results1: MessageEvent[] = [];
        for await (const r of iter1!) {
          if (r.type === "message-event") {
            results1.push(r.msgEvent);
          }
        }
        expect(results1).toHaveLength(messageCount);

        // A late joiner
        const iter2 = userScriptPlayer.getBatchIterator(outputTopic);
        expect(iter2).toBeDefined();

        // When
        const results2: MessageEvent[] = [];
        for await (const r of iter2!) {
          if (r.type === "message-event") {
            results2.push(r.msgEvent);
          }
        }

        // Then
        expect(results2).toHaveLength(messageCount - 5);
      });

      it("uses min consumer index for pruning with multiple concurrent consumers", async () => {
        // Given
        const messageCount = 10;
        const { userScriptPlayer } = await setupScriptPlayer(createInputIterator(messageCount));

        const iter1 = userScriptPlayer.getBatchIterator(outputTopic);
        const iter2 = userScriptPlayer.getBatchIterator(outputTopic);
        expect(iter1).toBeDefined();
        expect(iter2).toBeDefined();

        const results1: MessageEvent[] = [];
        const results2: MessageEvent[] = [];

        // When
        for await (const r of iter1!) {
          if (r.type === "message-event") {
            results1.push(r.msgEvent);
          }
        }
        for await (const r of iter2!) {
          if (r.type === "message-event") {
            results2.push(r.msgEvent);
          }
        }

        // Then
        expect(results1).toHaveLength(messageCount);
        expect(results2).toHaveLength(messageCount);
      });

      it("slow consumer prevents pruning beyond its position", async () => {
        // Given
        const messageCount = 10;
        const { userScriptPlayer } = await setupScriptPlayer(createInputIterator(messageCount));

        const iter1 = userScriptPlayer.getBatchIterator(outputTopic)!;
        const iter2 = userScriptPlayer.getBatchIterator(outputTopic)!;

        // When
        const slowResults: MessageEvent[] = [];
        for (let i = 0; i < 2; i++) {
          const { value, done } = await iter2.next();
          if (done === true) {
            break;
          }
          if (value.type === "message-event") {
            slowResults.push(value.msgEvent);
          }
        }
        expect(slowResults).toHaveLength(2);

        const fastResults: MessageEvent[] = [];
        for await (const r of iter1) {
          if (r.type === "message-event") {
            fastResults.push(r.msgEvent);
          }
        }
        expect(fastResults).toHaveLength(messageCount);

        // Then
        for await (const r of iter2) {
          if (r.type === "message-event") {
            slowResults.push(r.msgEvent);
          }
        }
        expect(slowResults).toHaveLength(messageCount);
      });

      it("sets alert when buffer overflow is detected", async () => {
        // Given
        const messageCount = 10;
        const fakePlayer = new FakePlayer();

        jest
          .spyOn(fakePlayer, "getBatchIterator")
          .mockImplementation(createInputIterator(messageCount));
        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

        void userScriptPlayer.setUserScripts({
          [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
        });

        const topics = [PlayerBuilder.topic({ name: "/np_input", schemaName: "std_msgs/Header" })];
        const datatypes = new Map(Object.entries(exampleDatatypes));

        let capturedAlerts: any[] | undefined;
        userScriptPlayer.setListener(async (playerState) => {
          capturedAlerts = playerState.alerts;
        });

        // When
        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics,
            datatypes,
          },
        });

        const iter = userScriptPlayer.getBatchIterator(outputTopic)!;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for await (const _ of iter) {
          // consume all
        }

        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [],
            currentTime: { sec: 1, nsec: 0 },
            topics,
            datatypes,
          },
        });

        // Then
        expect(capturedAlerts).toBeDefined();
        expect(
          capturedAlerts!.some((a: any) => a.message === "User script output buffer exceeded"),
        ).toBe(true);
      });

      it("clears alert when cache is invalidated", async () => {
        // Given
        const messageCount = 10;
        const fakePlayer = new FakePlayer();

        jest
          .spyOn(fakePlayer, "getBatchIterator")
          .mockImplementation(createInputIterator(messageCount));

        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

        void userScriptPlayer.setUserScripts({
          [nodeId]: { name: `${DEFAULT_STUDIO_SCRIPT_PREFIX}1`, sourceCode: nodeUserCode },
        });

        const [done] = setListenerHelper(userScriptPlayer);

        // When
        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [upstreamFirst],
            currentTime: upstreamFirst.receiveTime,
            topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
            datatypes: new Map(Object.entries(exampleDatatypes)),
          },
        });
        await done;

        const iter = userScriptPlayer.getBatchIterator(outputTopic)!;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for await (const _ of iter) {
          // consume all
        }

        // Invalidate cache by changing scripts
        void userScriptPlayer.setUserScripts({});

        let capturedAlerts: any[] | undefined;
        userScriptPlayer.setListener(async (playerState) => {
          capturedAlerts = playerState.alerts;
        });
        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [],
            currentTime: { sec: 1, nsec: 0 },
            topics: [{ name: "/np_input", schemaName: "std_msgs/Header" }],
            datatypes: new Map(Object.entries(exampleDatatypes)),
          },
        });

        // Then
        const hasBufferAlert = capturedAlerts?.some(
          (a: any) => a.message === "User script output buffer exceeded",
        );
        expect(hasBufferAlert ?? false).toBe(false);
      });
    });

    describe("mergeIteratorsByTime", () => {
      const mergedOutputTopic = `${DEFAULT_STUDIO_SCRIPT_PREFIX}merged`;
      const multiInputCode = `
        export const inputs = ["/topicA", "/topicB"];
        export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}merged";
        export default (message: { message: { value: number } }): { value: number } => {
          return { value: message.message.value };
        };
      `;

      const multiInputTopics = [
        PlayerBuilder.topic({ name: "/topicA", schemaName: "pkg/A" }),
        PlayerBuilder.topic({ name: "/topicB", schemaName: "pkg/B" }),
      ];

      const multiInputDatatypes = new Map(
        Object.entries({
          ...Object.fromEntries(exampleDatatypes),
          "pkg/A": { definitions: [{ name: "value", type: "int32" }] },
          "pkg/B": { definitions: [{ name: "value", type: "int32" }] },
        }),
      );

      async function setupMerge(mockIterators: Record<string, AsyncGenerator>) {
        const fakePlayer = new FakePlayer();

        jest.spyOn(fakePlayer, "getBatchIterator").mockImplementation((topic) => {
          const iter = mockIterators[topic];
          return iter as AsyncIterableIterator<any>;
        });

        const userScriptPlayer = new UserScriptPlayer(fakePlayer, defaultUserScriptActions);

        void userScriptPlayer.setUserScripts({
          merged: { name: mergedOutputTopic, sourceCode: multiInputCode },
        });

        const [done] = setListenerHelper(userScriptPlayer);
        await fakePlayer.emit({
          activeData: {
            ...basicPlayerState,
            messages: [],
            currentTime: { sec: 0, nsec: 0 },
            topics: multiInputTopics,
            datatypes: multiInputDatatypes,
          },
        });
        await done;

        return userScriptPlayer.getBatchIterator(mergedOutputTopic)!;
      }

      async function drain(iterator: AsyncIterableIterator<any>) {
        const results = [];
        for await (const r of iterator) {
          results.push(r);
        }
        return results;
      }

      it("merges messages from multiple input topics ordered by receiveTime", async () => {
        const iterator = await setupMerge({
          "/topicA": (async function* () {
            yield {
              type: "message-event" as const,
              msgEvent: MessageEventBuilder.messageEvent({
                topic: "/topicA",
                receiveTime: { sec: 0, nsec: 10 },
                message: { value: 1 },
                schemaName: "pkg/A",
              }),
            };
            yield {
              type: "message-event" as const,
              msgEvent: MessageEventBuilder.messageEvent({
                topic: "/topicA",
                receiveTime: { sec: 0, nsec: 20 },
                message: { value: 3 },
                schemaName: "pkg/A",
              }),
            };
          })(),
          "/topicB": (async function* () {
            yield {
              type: "message-event" as const,
              msgEvent: MessageEventBuilder.messageEvent({
                topic: "/topicB",
                receiveTime: { sec: 0, nsec: 5 },
                message: { value: 2 },
                schemaName: "pkg/B",
              }),
            };
          })(),
        });

        const results = (await drain(iterator)).filter((r) => r.type === "message-event");

        // B1(5ns) < A1(10ns) < A2(20ns)
        expect(results).toHaveLength(3);
        expect(results[0]!.msgEvent.receiveTime).toEqual({ sec: 0, nsec: 5 });
        expect(results[1]!.msgEvent.receiveTime).toEqual({ sec: 0, nsec: 10 });
        expect(results[2]!.msgEvent.receiveTime).toEqual({ sec: 0, nsec: 20 });
      });

      it("yields non-message-event results before message events", async () => {
        const stamp = { sec: 5, nsec: 0 };

        const iterator = await setupMerge({
          "/topicA": (async function* () {
            yield {
              type: "message-event" as const,
              msgEvent: MessageEventBuilder.messageEvent({
                topic: "/topicA",
                receiveTime: { sec: 0, nsec: 1 },
                message: { value: 1 },
                schemaName: "pkg/A",
              }),
            };
          })(),
          "/topicB": (async function* () {
            yield { type: "stamp" as const, stamp };
          })(),
        });

        const results = await drain(iterator);

        expect(results).toHaveLength(2);
        expect(results[0]).toEqual({ type: "stamp", stamp });
        expect(results[1]!.type).toBe("message-event");
      });

      it("keeps non-message-event priority when it is already the earliest head", async () => {
        const stamp = { sec: 0, nsec: 0 };

        // topicA yields a stamp (non-message at heads[0]), topicB yields a message (heads[1])
        // findEarliestHeadIndex should `continue` past comparison when a is non-message
        const iterator = await setupMerge({
          "/topicA": (async function* () {
            yield { type: "stamp" as const, stamp };
          })(),
          "/topicB": (async function* () {
            yield {
              type: "message-event" as const,
              msgEvent: MessageEventBuilder.messageEvent({
                topic: "/topicB",
                receiveTime: { sec: 0, nsec: 1 },
                message: { value: 99 },
                schemaName: "pkg/B",
              }),
            };
          })(),
        });

        const results = await drain(iterator);

        expect(results).toHaveLength(2);
        expect(results[0]).toEqual({ type: "stamp", stamp });
        expect(results[1]!.type).toBe("message-event");
      });

      it("handles iterators that are immediately done", async () => {
        const iterator = await setupMerge({
          "/topicA": (async function* () {})(),
          "/topicB": (async function* () {})(),
        });

        const results = await drain(iterator);
        expect(results).toHaveLength(0);
      });
    });
  });
});
