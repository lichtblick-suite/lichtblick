// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";

import { VariableValue } from "@lichtblick/suite";
import { EMPTY_GLOBAL_VARIABLES } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { RosTime } from "@lichtblick/suite-base/panels/ThreeDeeRender/ros";
import PlayerBuilder from "@lichtblick/suite-base/testing/builders/PlayerBuilder";
import { BasicBuilder } from "@lichtblick/test-builders";

import { BuilderRenderStateInput, initRenderStateBuilder } from "./renderState";

const setup = (inputOverride: Partial<BuilderRenderStateInput> = {}) => {
  const buildRenderState = initRenderStateBuilder();
  const input: BuilderRenderStateInput = {
    appSettings: undefined,
    colorScheme: undefined,
    currentFrame: undefined,
    globalVariables: EMPTY_GLOBAL_VARIABLES,
    hoverValue: undefined,
    playerState: undefined,
    sharedPanelState: {},
    watchedFields: new Set(BasicBuilder.strings()),
    sortedTopics: [],
    subscriptions: [],
    ...inputOverride,
  };

  return {
    buildRenderState,
    input,
  };
};

describe("renderState", () => {
  function makeBlock(topic: string, receiveTime: RosTime): any {
    return {
      topic,
      schemaName: "schema",
      receiveTime,
      sizeInBytes: 1,
      message: { from: "allFrames" },
    };
  }
  it("should include convertibleTo when there are message converters", () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "more",
          converter: () => {},
        },
      ],
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      watchedFields: new Set(["topics"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      topics: [{ name: "test", schemaName: "schema", convertibleTo: ["more"] }],
    });
  });

  it("should not include convertibleTo when there are no message converters", () => {
    const { buildRenderState, input } = setup();
    const playerState = PlayerBuilder.playerState();
    _.merge(input, {
      playerState,
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["topics"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      topics: [{ name: "test", schemaName: "schema" }],
    });
  });

  it("should provide services", () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      sortedServices: ["service1", "/namespace/service2"],
      watchedFields: new Set(["services"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      services: ["service1", "/namespace/service2"],
    });
  });

  it("should provide stable time values", () => {
    const buildRenderState = initRenderStateBuilder();
    const playerState = PlayerBuilder.playerState({
      activeData: PlayerBuilder.activeData(),
    });

    playerState.activeData!.currentTime = { sec: 33, nsec: 1 };
    playerState.activeData!.startTime = { sec: 1, nsec: 1 };
    playerState.activeData!.endTime = { sec: 100, nsec: 1 };

    const initialState: Parameters<typeof buildRenderState>[0] = {
      watchedFields: new Set(["currentTime", "endTime", "previewTime", "startTime"]),
      appSettings: undefined,
      currentFrame: [],
      playerState,
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: {
        value: 2.5,
        componentId: "test",
        type: "PLAYBACK_SECONDS",
      },
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "schema" }],
      sortedServices: [],
    };
    const firstRenderState = buildRenderState(initialState);
    expect(firstRenderState).toEqual({
      currentTime: { sec: 33, nsec: 1 },
      endTime: { sec: 100, nsec: 1 },
      previewTime: 3.500000001,
      startTime: { sec: 1, nsec: 1 },
    });

    // need to change something to force a new, defined state
    const secondRenderState = buildRenderState({
      ...initialState,
      watchedFields: new Set(["currentTime", "endTime", "startTime", "topics"]),
    });
    expect(secondRenderState).toEqual({
      currentTime: { sec: 33, nsec: 1 },
      endTime: { sec: 100, nsec: 1 },
      startTime: { sec: 1, nsec: 1 },
      previewTime: 3.500000001,
      topics: [{ name: "test", schemaName: "schema" }],
    });
  });

  it("should avoid conversion if the topic schema is already the desired convertTo schema", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: {},
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "schema" }],
      messageConverters: [],
    });

    expect(state).toMatchObject({
      topics: [{ name: "test", schemaName: "schema" }],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: {},
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
        },
      ],
    });
  });

  it("should subscribe to only the specified topic when using convertTo", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "another",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: {},
        },
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: {},
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [
        { name: "another", schemaName: "schema" },
        { name: "test", schemaName: "schema" },
      ],
      subscriptions: [{ topic: "test", convertTo: "schema" }],
      messageConverters: [],
    });

    expect(state).toMatchObject({
      topics: [
        { name: "another", schemaName: "schema" },
        { name: "test", schemaName: "schema" },
      ],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: {},
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
        },
      ],
    });
  });

  it("should make allFrames sorted receive time across sorted messagesInTopic", () => {
    const buildRenderState = initRenderStateBuilder();
    const playerState = PlayerBuilder.playerState();
    playerState.progress = {
      messageCache: {
        startTime: { sec: 0, nsec: 0 },
        blocks: [
          {
            sizeInBytes: 0,
            messagesByTopic: {
              test1: [
                makeBlock("test1", { nsec: 0, sec: 1 }),
                makeBlock("test1", { nsec: 0, sec: 3 }),
                makeBlock("test1", { nsec: 0, sec: 5 }),
                makeBlock("test1", { nsec: 0, sec: 6 }),
              ],
              test2: [
                makeBlock("test2", { nsec: 0, sec: 2 }),
                makeBlock("test2", { nsec: 0, sec: 4 }),
                makeBlock("test2", { nsec: 0, sec: 7 }),
                makeBlock("test2", { nsec: 0, sec: 8 }),
              ],
            },
          },
        ],
      },
    };
    const state = buildRenderState({
      watchedFields: new Set(["topics", "allFrames"]),
      playerState,
      appSettings: undefined,
      currentFrame: [],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [
        { name: "test1", schemaName: "schema" },
        { name: "test2", schemaName: "schema" },
      ],
      subscriptions: [
        { topic: "test1", preload: true },
        { topic: "test2", preload: true },
      ],
      messageConverters: [],
    });

    expect(state).toMatchObject({
      topics: [
        { name: "test1", schemaName: "schema" },
        { name: "test2", schemaName: "schema" },
      ],
      allFrames: [
        makeBlock("test1", { nsec: 0, sec: 1 }),
        makeBlock("test2", { nsec: 0, sec: 2 }),
        makeBlock("test1", { nsec: 0, sec: 3 }),
        makeBlock("test2", { nsec: 0, sec: 4 }),
        makeBlock("test1", { nsec: 0, sec: 5 }),
        makeBlock("test1", { nsec: 0, sec: 6 }),
        makeBlock("test2", { nsec: 0, sec: 7 }),
        makeBlock("test2", { nsec: 0, sec: 8 }),
      ],
    });
  });

  it("should update renderState.variables when variables watch field is set", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["variables"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: undefined,
      colorScheme: undefined,
      globalVariables: { var1: "value1", var2: 42 },
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [],
      subscriptions: [],
      messageConverters: [],
    });

    expect(state).toMatchObject({
      variables: new Map<string, VariableValue>([
        ["var1", "value1"],
        ["var2", 42],
      ]),
    });
  });

  it("should correctly avoid rendering when current frame stops changing", () => {
    const buildRenderState = initRenderStateBuilder();

    const stableConversionInputs = {
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test" }],
      messageConverters: [],
    };

    // The first render with a current frame produces a state with the current frame
    {
      const state = buildRenderState({
        watchedFields: new Set(["currentFrame"]),
        playerState: undefined,
        appSettings: undefined,
        currentFrame: [
          {
            topic: "test",
            schemaName: "schema",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {},
          },
        ],
        colorScheme: undefined,
        globalVariables: EMPTY_GLOBAL_VARIABLES,
        hoverValue: undefined,
        sharedPanelState: {},
        ...stableConversionInputs,
      });

      expect(state).toMatchObject({
        currentFrame: [
          {
            topic: "test",
            schemaName: "schema",
            message: {},
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
          },
        ],
      });
    }

    // The next render has no current frame for our subscription so we get an undefined current frame
    {
      const state = buildRenderState({
        watchedFields: new Set(["currentFrame"]),
        playerState: undefined,
        appSettings: undefined,
        currentFrame: undefined,
        colorScheme: undefined,
        globalVariables: EMPTY_GLOBAL_VARIABLES,
        hoverValue: undefined,
        sharedPanelState: {},
        ...stableConversionInputs,
      });

      expect(state).toMatchObject({
        currentFrame: undefined,
      });
    }

    // Rendering again with no current frame should return no render state to indicate no render should happen
    {
      const state = buildRenderState({
        watchedFields: new Set(["currentFrame"]),
        playerState: undefined,
        appSettings: undefined,
        currentFrame: undefined,
        colorScheme: undefined,
        globalVariables: EMPTY_GLOBAL_VARIABLES,
        hoverValue: undefined,
        sharedPanelState: {},
        ...stableConversionInputs,
      });

      expect(state).toEqual(undefined);
    }
  });

  it("should update renderStateField when watchedFields contains parameters", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["parameters"]),
    });
    const state = buildRenderState(input);
    expect(state).toMatchObject({
      parameters: new Map(),
    });
  });

  it("should renderStateField when activeData contains parameters", async () => {
    const { buildRenderState, input } = setup();
    const activeData = PlayerBuilder.activeData({
      parameters: BasicBuilder.genericMap<string>(BasicBuilder.string),
    });
    const playerState = PlayerBuilder.playerState({ activeData });
    _.merge(input, {
      playerState,
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["parameters"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      parameters: activeData.parameters,
    });
  });

  it("should update renderStateField when watchedFields contains sharedPanelState", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["sharedPanelState"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      sharedPanelState: {},
    });
  });

  it("should update renderStateField when watchedFields contains colorscheme", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      colorScheme: "dark",
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["colorScheme"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      colorScheme: "dark",
    });
  });
  it("should update renderStateField when watchedFields contains appSettings", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      appSettings: new Map(),
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["appSettings"]),
    });
    const state = buildRenderState(input);

    expect(state).toMatchObject({
      appSettings: new Map(),
    });
  });
});
