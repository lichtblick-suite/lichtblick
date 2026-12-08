/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { SettingsTreeAction, SettingsTreeNode, SettingsTreeNodes } from "@lichtblick/suite";
import { buildSettingsTree } from "@lichtblick/suite-base/components/PanelSettings/settingsTree";
import { BuildSettingsTreeProps } from "@lichtblick/suite-base/components/PanelSettings/types";
import {
  ImmutableSettingsTree,
  PanelStateStore,
} from "@lichtblick/suite-base/context/PanelStateContext";
import PlayerBuilder from "@lichtblick/suite-base/testing/builders/PlayerBuilder";
import { getConverterId } from "@lichtblick/suite-base/util/channelSettings";
import { maybeCast } from "@lichtblick/suite-base/util/maybeCast";
import { BasicBuilder } from "@lichtblick/test-builders";

jest.mock("@lichtblick/suite-base/util/maybeCast");

describe("buildSettingsTree", () => {
  function setup(): Pick<
    BuildSettingsTreeProps,
    "extensionSettings" | "messagePipelineState" | "config" | "settingsTree"
  > & { settingsTreeNodes: SettingsTreeNodes } {
    const config: Record<string, unknown> | undefined = {
      topics: {
        topic1: { someConfig: "valueFromConfig" },
      },
    };
    (maybeCast as jest.Mock).mockReturnValue(config);

    const settingsTreeNodes: SettingsTreeNodes = {
      topics: {
        children: {
          topic1: {},
        },
      },
    };
    const settingsTree: ImmutableSettingsTree = {
      nodes: settingsTreeNodes,
      actionHandler: jest.fn(),
    };

    const extensionSettings = {
      myPanelType: {
        schema1: {
          settings: jest.fn(
            (_config): SettingsTreeNode => ({
              label: BasicBuilder.string(),
              children: {},
            }),
          ),
          handler: jest.fn(),
        },
      },
    };

    const messagePipelineState = jest.fn().mockReturnValue({
      sortedTopics: PlayerBuilder.topics(),
    });

    return {
      settingsTree,
      extensionSettings,
      messagePipelineState,
      config,
      settingsTreeNodes,
    };
  }

  it("merges converter fields at advertised channel paths while reading shared settings", () => {
    const converter = {
      id: "A",
      fromSchemaName: "Input",
      toSchemaName: "Output",
      converter: () => ({}),
      panelSettings: {
        myPanelType: {
          settings: jest.fn(
            (config: unknown): SettingsTreeNode => ({
              label: (config as { label: string }).label,
            }),
          ),
          handler: jest.fn(),
        },
      },
    };
    const descriptor = {
      channelId: "opaque:output",
      topic: "/objects",
      schemaName: "Output",
      origin: {
        kind: "converted" as const,
        sourceSchemaName: "Input",
        converterId: getConverterId(converter),
      },
    };
    const config = {
      channelSettings: {
        "/objects": { [descriptor.channelId]: { label: "saved" } },
      },
    };
    const nodes = {
      topics: {
        children: {
          "/objects": {
            children: {
              "opaque:output": { visible: true },
              "opaque:sibling": { label: "sibling" },
            },
          },
        },
      },
    };
    const result = buildSettingsTree({
      ...setup(),
      config,
      conversionSettings: { [descriptor.channelId]: { label: "saved" } },
      panelType: "myPanelType",
      messageConverters: [converter],
      settingsTree: {
        nodes,
        actionHandler: jest.fn(),
        messageStreams: [descriptor],
      },
    });
    expect(result?.nodes.topics?.children?.["/objects"]?.children?.["opaque:output"]?.label).toBe(
      "saved",
    );
    expect(result?.nodes.topics?.children?.["/objects"]?.children?.["opaque:sibling"]?.label).toBe(
      "sibling",
    );
    expect(nodes.topics.children["/objects"].children["opaque:output"]).toEqual({ visible: true });
    expect(config.channelSettings["/objects"]).toEqual({
      [descriptor.channelId]: { label: "saved" },
    });
  });

  it("saves converter edits globally and forwards presentation edits to the panel", () => {
    const handler = jest.fn((action: SettingsTreeAction, config?: unknown) => {
      if (action.action === "update") {
        (config as Record<string, unknown>).threshold = action.payload.value;
      }
    });
    const panelHandler = jest.fn();
    const saveShared = jest.fn();
    const converter = {
      id: "A",
      fromSchemaName: "Input",
      toSchemaName: "Output",
      converter: () => ({}),
      panelSettings: {
        myPanelType: {
          defaultConfig: { threshold: 1 },
          settings: (config: unknown): SettingsTreeNode => ({
            fields: {
              threshold: {
                input: "number",
                label: "Threshold",
                value: (config as { threshold: number }).threshold,
              },
            },
          }),
          handler,
        },
      },
    };
    const descriptor = {
      channelId: "converted",
      topic: "/objects",
      schemaName: "Output",
      origin: {
        kind: "converted" as const,
        sourceSchemaName: "Input",
        converterId: getConverterId(converter),
      },
    };
    const result = buildSettingsTree({
      ...setup(),
      panelType: "myPanelType",
      messageConverters: [converter],
      conversionSettings: { converted: { threshold: 3 } },
      setConversionSettings: saveShared,
      settingsTree: {
        nodes: {
          topics: {
            children: {
              "/objects": { children: { converted: { visible: true } } },
            },
          },
        },
        actionHandler: panelHandler,
        messageStreams: [descriptor],
      },
    })!;
    expect(
      result.nodes.topics?.children?.["/objects"]?.children?.converted?.fields?.threshold?.help,
    ).toContain("all panels");
    result.actionHandler({
      action: "update",
      payload: {
        path: ["topics", "/objects", "converted", "threshold"],
        input: "number",
        value: 7,
      },
    });
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          path: ["topics", "/objects", "threshold"],
        }),
      }),
      { threshold: 7 },
    );
    expect(saveShared).toHaveBeenCalledWith({
      channelId: "converted",
      config: { threshold: 7 },
    });
    expect(panelHandler).not.toHaveBeenCalled();
    const visibilityAction = {
      action: "update" as const,
      payload: {
        path: ["topics", "/objects", "converted", "visible"],
        input: "boolean" as const,
        value: false,
      },
    };
    result.actionHandler(visibilityAction);
    expect(panelHandler).toHaveBeenCalledWith(visibilityAction);
    expect(saveShared).toHaveBeenCalledTimes(1);
  });

  it.each([
    false,
    true,
  ])("offers distinct choices for conflicting imported settings with aliases %p", (aliases) => {
    const converter = {
      id: "A",
      fromSchemaName: "Input",
      toSchemaName: "Output",
      converter: () => ({}),
      panelSettings: {
        myPanelType: {
          settings: (): SettingsTreeNode => ({}),
          handler: jest.fn(),
        },
      },
    };
    const saveShared = jest.fn();
    const result = buildSettingsTree({
      ...setup(),
      panelType: "myPanelType",
      messageConverters: [converter],
      setConversionSettings: saveShared,
      conversionConflicts: {
        converted: [
          {
            panelId: "3D!first",
            ...(aliases ? { topic: "/objects" } : {}),
            config: { threshold: 4 },
          },
          {
            panelId: aliases ? "3D!first" : "3D!second",
            ...(aliases ? { topic: "/alias" } : {}),
            config: { threshold: 8 },
          },
        ],
      },
      settingsTree: {
        nodes: {
          topics: { children: { "/objects": { children: { converted: {} } } } },
        },
        actionHandler: jest.fn(),
        messageStreams: [
          {
            channelId: "converted",
            topic: "/objects",
            schemaName: "Output",
            origin: {
              kind: "converted",
              sourceSchemaName: "Input",
              converterId: getConverterId(converter),
            },
          },
        ],
      },
    })!;
    expect(result.nodes.topics?.children?.["/objects"]?.children?.converted?.error).toContain(
      "different conversion settings",
    );
    result.actionHandler({
      action: "perform-node-action",
      payload: {
        path: ["topics", "/objects", "converted"],
        id: aliases
          ? 'share-conversion:["3D!first","/alias"]'
          : 'share-conversion:["3D!second",""]',
      },
    });
    expect(saveShared).toHaveBeenCalledWith({
      channelId: "converted",
      config: { threshold: 8 },
    });
  });

  beforeEach(() => {
    (console.error as jest.Mock).mockClear();
  });

  it.each([
    {
      panelType: undefined,
      settingsTree: { nodes: {}, actionHandler: jest.fn() },
    },
    { panelType: "value", settingsTree: undefined },
  ])("should return undefined if settingsTree or panelType is undefined", ({
    panelType,
    settingsTree,
  }) => {
    const { config, extensionSettings, messagePipelineState } = setup();

    const result = buildSettingsTree({
      config,
      extensionSettings,
      panelType,
      settingsTree,
      messagePipelineState,
    });
    expect(result).toBeUndefined();
  });

  it("should return undefined if settingsTree is not found", () => {
    const { config, extensionSettings, messagePipelineState } = setup();

    const result = buildSettingsTree({
      config,
      extensionSettings,
      panelType: "myPanelType",
      settingsTree: undefined,
      messagePipelineState,
    });

    expect(result).toBeUndefined();
  });

  it("should return the correct settingsTree when valid settingsTree and panelType are provided", () => {
    const { config, extensionSettings, settingsTree, messagePipelineState } = setup();

    const result = buildSettingsTree({
      config,
      extensionSettings,
      panelType: "myPanelType",
      settingsTree,
      messagePipelineState,
    });

    expect(result).toEqual(settingsTree);
  });

  it("should return the settingsTree even if topics are empty", () => {
    const { config, extensionSettings, messagePipelineState } = setup();
    const { settingsTrees }: Pick<PanelStateStore, "settingsTrees"> = {
      settingsTrees: {
        panel1: {
          nodes: {
            topics: {
              children: {},
            },
          },
          actionHandler: jest.fn(),
        },
      },
    };

    const result = buildSettingsTree({
      config,
      extensionSettings,
      panelType: "myPanelType",
      settingsTree: settingsTrees.panel1,
      messagePipelineState,
    });

    expect(result).toEqual(settingsTrees.panel1);
  });

  it("should merge topicsSettings with existing children in the settingsTree", () => {
    const { config, extensionSettings, settingsTree, messagePipelineState, settingsTreeNodes } =
      setup();
    const { children: expectedChildren } = settingsTreeNodes.topics!;

    const result = buildSettingsTree({
      config,
      extensionSettings,
      messagePipelineState,
      panelType: "myPanelType",
      settingsTree,
    });

    expect(result?.nodes.topics?.children).toEqual(expectedChildren);
  });
});
