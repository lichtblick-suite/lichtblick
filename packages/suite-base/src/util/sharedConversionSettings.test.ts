// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Channel, SettingsTreeNode } from "@lichtblick/suite";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";

import { getConverterId } from "./channelSettings";
import { resolveSharedConversionSettings } from "./sharedConversionSettings";

const converter = {
  id: "scene",
  fromSchemaName: "Input",
  toSchemaName: "SceneUpdate",
  converter: () => ({}),
  panelSettings: {
    "3D": {
      defaultConfig: { threshold: 1 },
      settings: (): SettingsTreeNode => ({
        fields: {
          threshold: { input: "number", label: "Threshold", value: 1 },
        },
      }),
      handler: jest.fn(),
    },
  },
};
const channel: Channel = {
  id: "converted-channel",
  topic: "/objects",
  schemaName: "SceneUpdate",
  source: {
    kind: "converted",
    inputChannelId: "native-channel",
    converterId: getConverterId(converter),
  },
};
const layout: LayoutData = {
  configById: {
    "3D!first": {
      topics: { "/objects": { threshold: 4, visible: false, color: "red" } },
    },
    "3D!second": {
      topics: { "/objects": { threshold: 4, visible: true, color: "blue" } },
    },
  },
  globalVariables: {},
  playbackConfig: { speed: 1 },
};

describe("resolveSharedConversionSettings", () => {
  it.each([
    4, 8,
  ])("collects original and alias settings before resolving threshold %i", (aliasThreshold) => {
    const alias = { ...channel, topic: "/alias" };
    const withAlias: LayoutData = {
      ...layout,
      configById: {
        "3D!first": {
          topics: { "/objects": { threshold: 4 }, "/alias": { threshold: aliasThreshold } },
        },
      },
    };
    const expected: ReturnType<typeof resolveSharedConversionSettings> =
      aliasThreshold === 4
        ? { settings: { [channel.id]: { threshold: 4 } }, conflicts: {} }
        : {
            settings: {},
            conflicts: {
              [channel.id]: [
                { panelId: "3D!first", topic: "/objects", config: { threshold: 4 } },
                { panelId: "3D!first", topic: "/alias", config: { threshold: 8 } },
              ],
            },
          };
    expect(resolveSharedConversionSettings(withAlias, [channel, alias], [converter])).toEqual(
      expected,
    );
    const reversed = resolveSharedConversionSettings(withAlias, [alias, channel], [converter]);
    expect(reversed.settings).toEqual(expected.settings);
    expect(reversed.conflicts[channel.id]).toEqual(
      expected.conflicts[channel.id]?.slice().reverse(),
    );
  });

  it("promotes agreeing converter values without moving presentation settings", () => {
    const snapshot = JSON.stringify(layout);
    expect(resolveSharedConversionSettings(layout, [channel], [converter])).toEqual({
      settings: { [channel.id]: { threshold: 4 } },
      conflicts: {},
    });
    expect(JSON.stringify(layout)).toBe(snapshot);
  });

  it("reports conflicting panel values without choosing either panel", () => {
    const conflicting = {
      ...layout,
      configById: {
        ...layout.configById,
        "3D!second": { topics: { "/objects": { threshold: 8 } } },
      },
    };
    expect(resolveSharedConversionSettings(conflicting, [channel], [converter])).toEqual({
      settings: {},
      conflicts: {
        [channel.id]: [
          { panelId: "3D!first", config: { threshold: 4 } },
          { panelId: "3D!second", config: { threshold: 8 } },
        ],
      },
    });
  });

  it("uses explicitly shared settings ahead of legacy panel values", () => {
    expect(
      resolveSharedConversionSettings(
        {
          ...layout,
          conversionSettings: { [channel.id]: { threshold: 9 } },
        },
        [channel],
        [converter],
      ),
    ).toEqual({
      settings: { [channel.id]: { threshold: 9 } },
      conflicts: {},
    });
  });

  it("prefers exact channel overrides and leaves unrelated channel settings intact", () => {
    const specific = {
      ...layout,
      configById: {
        "3D!first": {
          topics: { "/objects": { threshold: 4 } },
          channelSettings: {
            "/objects": { [channel.id]: { threshold: 7, visible: true } },
          },
        },
      },
      conversionSettings: { unavailable: { threshold: 12 } },
    };
    expect(resolveSharedConversionSettings(specific, [channel], [converter]).settings).toEqual({
      [channel.id]: { threshold: 7 },
      unavailable: { threshold: 12 },
    });
  });
});
