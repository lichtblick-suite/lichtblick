/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MosaicNode } from "react-mosaic-component";

import { useCurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { PanelsActions } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { TabActiveContext } from "@lichtblick/suite-base/panels/Tab/TabActiveContext";
import PanelSetup from "@lichtblick/suite-base/stories/PanelSetup";
import { TabPanelConfig } from "@lichtblick/suite-base/types/layouts";

import Tab from "./index";

const mockMounted = jest.fn();
const mockUnmounted = jest.fn();

// Stand-in for the real mosaic: records mounts/unmounts per initial layout and lets the test
// trigger a layout change from inside a specific tab.
jest.mock("@lichtblick/suite-base/components/PanelLayout", () => {
  const { useContext, useEffect, useState } = jest.requireActual<typeof import("react")>("react");
  const { TabActiveContext: ActiveContext } =
    jest.requireActual<typeof import("./TabActiveContext")>("./TabActiveContext");
  return {
    // Tests only use single-panel (string) layouts
    UnconnectedPanelLayout: function MockPanelLayout(props: {
      layout: string;
      onChange: (layout: MosaicNode<string> | undefined) => void;
    }) {
      const [initialLayout] = useState(props.layout);
      const active = useContext(ActiveContext);
      const [count, setCount] = useState(0);
      useEffect(() => {
        mockMounted(initialLayout);
        return () => {
          mockUnmounted(initialLayout);
        };
      }, [initialLayout]);
      return (
        <div data-testid={`active-${props.layout}`} data-active={String(active)}>
          <span>{props.layout}</span>
          <button
            onClick={() => {
              setCount(count + 1);
            }}
          >
            {props.layout} count {count}
          </button>
          <button
            onClick={() => {
              props.onChange(props.layout.replace("Plot!", "RosOut!"));
            }}
          >
            change {props.layout}
          </button>
        </div>
      );
    },
  };
});

const TAB_ID = "Tab!a";

function ConfigControls() {
  const actions = useCurrentLayoutActions();
  return (
    <>
      <button
        onClick={() => {
          actions.savePanelConfigs({
            configs: [
              {
                id: TAB_ID,
                config: {
                  activeTabIdx: 1,
                  tabs: [
                    { title: "Second", layout: "Plot!b" },
                    { title: "First", layout: "Plot!a" },
                  ],
                },
              },
            ],
          });
        }}
      >
        reorder tabs
      </button>
      <button
        onClick={() => {
          actions.savePanelConfigs({
            configs: [{ id: TAB_ID, config: { keepTabsMounted: true } }],
          });
        }}
      >
        enable keep mounted
      </button>
      <button
        onClick={() => {
          actions.savePanelConfigs({
            configs: [{ id: TAB_ID, config: { keepTabsMounted: false } }],
          });
        }}
      >
        disable keep mounted
      </button>
    </>
  );
}

function setup(config: Partial<TabPanelConfig> = {}, options: { parentActive?: boolean } = {}) {
  const fullConfig: TabPanelConfig = {
    activeTabIdx: 0,
    tabs: [
      { title: "First", layout: "Plot!a" },
      { title: "Second", layout: "Plot!b" },
    ],
    ...config,
  };
  const onLayoutAction = jest.fn<void, [PanelsActions]>();
  render(
    <PanelSetup
      fixture={{ topics: [], frame: {}, layout: TAB_ID, savedProps: { [TAB_ID]: fullConfig } }}
      onLayoutAction={onLayoutAction}
    >
      <TabActiveContext.Provider value={options.parentActive ?? true}>
        <Tab childId={TAB_ID} />
      </TabActiveContext.Provider>
      <ConfigControls />
    </PanelSetup>,
  );
  const lastSavedTabConfig = (): Partial<TabPanelConfig> | undefined => {
    const saves = onLayoutAction.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === "SAVE_PANEL_CONFIGS")
      .flatMap((action) => action.payload.configs)
      .filter(({ id }) => id === TAB_ID);
    return saves.at(-1)?.config;
  };
  const selectTab = (idx: number) => {
    fireEvent.click(screen.getAllByTestId("toolbar-tab")[idx]!);
  };
  return { lastSavedTabConfig, selectTab };
}

describe("Tab panel", () => {
  beforeEach(() => {
    mockMounted.mockClear();
    mockUnmounted.mockClear();
  });

  it("propagates inactive state from a parent tab to nested layouts", async () => {
    setup({ keepTabsMounted: true }, { parentActive: false });
    expect(await screen.findByTestId("active-Plot!a")).toHaveAttribute("data-active", "false");
    expect(screen.getByTestId("active-Plot!b")).toHaveAttribute("data-active", "false");
  });

  it("Given keepTabsMounted is off, When switching tabs, Then only the active tab is mounted", async () => {
    // Given
    const { selectTab } = setup();
    await screen.findByText("Plot!a");
    expect(screen.queryByText("Plot!b")).not.toBeInTheDocument();

    // When
    selectTab(1);

    // Then
    await screen.findByText("Plot!b");
    expect(screen.queryByText("Plot!a")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tab-layout-0")).not.toBeInTheDocument();
  });

  it("preserves the active layout when reordering tabs with keepTabsMounted off", async () => {
    const { lastSavedTabConfig } = setup();
    await screen.findByText("Plot!a");

    fireEvent.click(screen.getByText("reorder tabs"));

    await waitFor(() => {
      expect(screen.getByTestId("tab-layout-1")).toHaveTextContent("Plot!a");
    });
    expect(mockMounted).toHaveBeenCalledTimes(1);
    expect(mockUnmounted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("change Plot!a"));
    await waitFor(() => {
      expect(lastSavedTabConfig()?.tabs).toEqual([
        { title: "Second", layout: "Plot!b" },
        { title: "First", layout: "RosOut!a" },
      ]);
    });
  });

  it("preserves active local state through setting changes and tab selection", async () => {
    const { selectTab } = setup({ activeTabIdx: 1 });
    fireEvent.click(await screen.findByText("Plot!b count 0"));
    fireEvent.click(screen.getByText("enable keep mounted"));
    expect(await screen.findByText("Plot!b count 1")).toBeInTheDocument();

    selectTab(0);
    fireEvent.click(screen.getByText("Plot!a count 0"));
    fireEvent.click(screen.getByText("disable keep mounted"));
    expect(await screen.findByText("Plot!a count 1")).toBeInTheDocument();
    fireEvent.click(screen.getByText("reorder tabs"));
    expect(await screen.findByText("Plot!a count 1")).toBeInTheDocument();
    fireEvent.click(screen.getByText("enable keep mounted"));
    expect(await screen.findByText("Plot!a count 1")).toBeInTheDocument();
    expect(screen.getAllByTestId("tab-layout-0")).toHaveLength(1);
    expect(screen.getAllByTestId("tab-layout-1")).toHaveLength(1);
  });

  it("Given keepTabsMounted is on, When switching tabs back and forth, Then no tab is remounted", async () => {
    // Given
    const { selectTab } = setup({ keepTabsMounted: true });
    await screen.findByText("Plot!a");
    expect(screen.getByText("Plot!b")).toBeInTheDocument();
    expect(screen.getByTestId("tab-layout-0")).toHaveAttribute("aria-hidden", "false");
    expect(screen.getByTestId("tab-layout-1")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("tab-layout-0")).not.toHaveAttribute("inert");
    expect(screen.getByTestId("tab-layout-1")).toHaveAttribute("inert");
    expect(screen.getByTestId("active-Plot!a")).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("active-Plot!b")).toHaveAttribute("data-active", "false");

    // When
    selectTab(1);
    await waitFor(() => {
      expect(screen.getByTestId("tab-layout-1")).toHaveAttribute("aria-hidden", "false");
      expect(screen.getByTestId("tab-layout-1")).not.toHaveAttribute("inert");
      expect(screen.getByTestId("tab-layout-0")).toHaveAttribute("inert");
      expect(screen.getByTestId("active-Plot!a")).toHaveAttribute("data-active", "false");
      expect(screen.getByTestId("active-Plot!b")).toHaveAttribute("data-active", "true");
    });
    selectTab(0);
    await waitFor(() => {
      expect(screen.getByTestId("tab-layout-0")).toHaveAttribute("aria-hidden", "false");
    });

    // Then
    expect(mockMounted).toHaveBeenCalledTimes(2);
    expect(mockUnmounted).not.toHaveBeenCalled();
    expect(screen.getByTestId("tab-layout-1")).toHaveAttribute("aria-hidden", "true");
  });

  it("Given keepTabsMounted is on, When an inactive tab's layout changes, Then only that tab's layout is updated", async () => {
    // Given
    const { lastSavedTabConfig } = setup({ keepTabsMounted: true });
    await screen.findByText("Plot!b");

    // When
    fireEvent.click(screen.getByText("change Plot!b"));

    // Then
    await waitFor(() => {
      expect(lastSavedTabConfig()?.tabs).toEqual([
        { title: "First", layout: "Plot!a" },
        { title: "Second", layout: "RosOut!b" },
      ]);
    });
    expect(lastSavedTabConfig()?.activeTabIdx).toBe(0);
    expect(within(screen.getByTestId("tab-layout-0")).getByText("Plot!a")).toBeInTheDocument();
  });

  it("Given two mounted tabs, When their layouts change together, Then both changes are saved", async () => {
    const { lastSavedTabConfig } = setup({ keepTabsMounted: true });
    const changeFirst = await screen.findByText("change Plot!a");
    const changeSecond = screen.getByText("change Plot!b");

    act(() => {
      fireEvent.click(changeFirst);
      fireEvent.click(changeSecond);
    });

    expect(lastSavedTabConfig()?.tabs).toEqual([
      { title: "First", layout: "RosOut!a" },
      { title: "Second", layout: "RosOut!b" },
    ]);
  });

  it("Given keepTabsMounted is on, When an inactive tab has no layout, Then it is not rendered", async () => {
    // Given / When
    setup({
      keepTabsMounted: true,
      tabs: [
        { title: "First", layout: "Plot!a" },
        { title: "Empty", layout: undefined },
      ],
    });

    // Then
    await screen.findByText("Plot!a");
    expect(screen.queryByTestId("tab-layout-1")).not.toBeInTheDocument();
  });
});
