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

import { userEvent } from "@storybook/testing-library";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import { useDebounce } from "use-debounce";

import { MessagePath } from "@lichtblick/message-path";
import { useMessagePipeline } from "@lichtblick/suite-base/components/MessagePipeline";
import MockPanelContextProvider from "@lichtblick/suite-base/components/MockPanelContextProvider";
import { useUserProfileStorage } from "@lichtblick/suite-base/context/UserProfileStorageContext";
import useGlobalVariables from "@lichtblick/suite-base/hooks/useGlobalVariables";
import MockLayoutManager from "@lichtblick/suite-base/services/LayoutManager/MockLayoutManager";
import { BasicBuilder } from "@lichtblick/test-builders";

import MessagePathInput, {
  tryToSetDefaultGlobalVar,
  getFirstInvalidVariableFromRosPath,
} from "./MessagePathInput";
import { MessagePathInputBaseProps } from "./types";

// Re-assignable mocks for tests
let mockDatatypes = new Map();
let mockTopics: Array<{ name: string; schemaName?: string }> = [];

jest.mock("@lichtblick/suite-base/hooks/useGlobalVariables");
jest.mock("@lichtblick/suite-base/components/MessagePipeline");
jest.mock("@lichtblick/suite-base/context/UserProfileStorageContext");
jest.mock("@lichtblick/suite-base/context/CurrentLayoutContext");
jest.mock("@lichtblick/suite-base/PanelAPI", () => ({
  useDataSourceInfo: () => ({
    datatypes: mockDatatypes,
    topics: mockTopics,
  }),
}));
jest.mock("@lichtblick/suite-base/services/LayoutManager/LayoutManager", () =>
  jest.fn(() => new MockLayoutManager()),
);
jest.mock("use-debounce");

describe("tryToSetDefaultGlobalVar", () => {
  it("correctly returns true/false depending on whether a global variable has a default", () => {
    const setGlobalVars = jest.fn();
    expect(tryToSetDefaultGlobalVar("some_var_without_default", setGlobalVars)).toEqual(false);
    expect(setGlobalVars).not.toHaveBeenCalled();
  });
});

describe("getFirstInvalidVariableFromRosPath", () => {
  it("returns all possible message paths when not passing in `validTypes`", () => {
    const setGlobalVars = jest.fn();
    const defaultOperator = "==";
    const rosPath: MessagePath = {
      topicName: "/some_topic",
      topicNameRepr: "/some_topic",
      messagePath: [
        { type: "name", name: "fieldName", repr: "fieldName" },
        { type: "slice", start: 0, end: Infinity },
        {
          type: "filter",
          path: ["myId"],
          value: { variableName: "not_yet_set_global_var", startLoc: 10 },
          nameLoc: 11,
          valueLoc: 10,
          repr: "myId==$not_yet_set_global_var",
          operator: defaultOperator,
        },
      ],
      modifier: undefined,
    };
    expect(getFirstInvalidVariableFromRosPath(rosPath, {}, setGlobalVars)).toEqual({
      loc: 10,
      variableName: "not_yet_set_global_var",
    });
    expect(setGlobalVars).not.toHaveBeenCalled();

    expect(
      getFirstInvalidVariableFromRosPath(rosPath, { not_yet_set_global_var: 5 }, setGlobalVars),
    ).toEqual(undefined);
    expect(setGlobalVars).not.toHaveBeenCalled();
  });
});

describe("MessagePathInput Component", () => {
  const mockOnChange = jest.fn();
  (useGlobalVariables as jest.Mock).mockReturnValue({
    globalVariables: {},
    setGlobalVariables: jest.fn(),
  });
  (useMessagePipeline as jest.Mock).mockReturnValue({});
  (useUserProfileStorage as jest.Mock).mockReturnValue({
    getUserProfile: {},
    setUserProfile: jest.fn(),
  });
  (useDebounce as jest.Mock).mockImplementation((value) => [value]);

  const renderComponent = (propsOverride: Partial<MessagePathInputBaseProps> = {}) => {
    const props: MessagePathInputBaseProps = {
      onChange: mockOnChange,
      path: "",
      index: 0,
      ...propsOverride,
    };

    const ui: React.ReactElement = (
      <MockPanelContextProvider>
        <MessagePathInput {...props} />
      </MockPanelContextProvider>
    );

    return {
      ...render(ui),
      user: userEvent.setup(),
    };
  };

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("should update value when onChange is called", async () => {
    renderComponent();

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "newValue" } });

    expect(input.getAttribute("value")).toBe("newValue");
  });

  it('should insert "}" after typing "{"', async () => {
    const { user } = renderComponent();

    const input = screen.getByRole("combobox");
    await user.type(input, "{{");

    expect(mockOnChange).toHaveBeenCalledWith("{}", 0);
  });

  describe("autoComplete logic", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (useGlobalVariables as jest.Mock).mockReturnValue({
        globalVariables: {},
        setGlobalVariables: jest.fn(),
      });
    });

    it("should resolve to 'topicName' when path is empty (rosPath is null)", async () => {
      // Given
      const topic1 = { name: `/${BasicBuilder.string()}`, schemaName: "std_msgs/String" };
      const topic2 = { name: `/${BasicBuilder.number()}`, schemaName: "std_msgs/Int32" };
      mockTopics = [topic1, topic2];
      mockDatatypes = new Map();

      // When
      renderComponent({ path: "" });
      const input = screen.getByRole("combobox");
      fireEvent.click(input);
      fireEvent.focus(input);

      // Then
      // Wait for autocomplete options to appear
      const options = await screen.findAllByRole("option");
      expect(options).toHaveLength(2);
      expect(options[0]!.textContent).toBe(topic1.name);
      expect(options[1]!.textContent).toBe(topic2.name);
    });

    it("should resolve to 'topicName' when typing partial topic name", async () => {
      const topic1 = { name: `/camera/${BasicBuilder.string()}`, schemaName: "std_msgs/String" };
      const topic2 = { name: `/camera/${BasicBuilder.string()}`, schemaName: "std_msgs/String" };
      mockTopics = [topic1, topic2];
      mockDatatypes = new Map();

      renderComponent({ path: "/cam" });
      const input = screen.getByRole("combobox");

      fireEvent.click(input);
      fireEvent.focus(input);

      // Wait for options to appear, then verify them by text content
      const options = await screen.findAllByRole("option");
      expect(options).toHaveLength(2);
      expect(options[0]!.textContent).toBe(topic1.name);
      expect(options[1]!.textContent).toBe(topic2.name);
    });

    it("should show field options after selecting a topic from autocomplete", async () => {
      // Given
      mockTopics = [{ name: `/topic1`, schemaName: "custom/Type" }];
      mockDatatypes = new Map([
        [
          "custom/Type",
          {
            definitions: [
              { name: "value1", type: "float64", isArray: false, isComplex: false },
              { name: "value2", type: "string", isArray: false, isComplex: false },
            ],
          },
        ],
      ]);

      renderComponent({ path: "/topic1.", validTypes: ["primitive"] });
      const input = screen.getByRole("combobox");
      // When/Then
      fireEvent.click(input);
      fireEvent.focus(input);
      // Then
      const options = await screen.findAllByRole("option");
      expect(options).toHaveLength(2);
      expect(options[0]!.textContent).toBe(".value1");
      expect(options[1]!.textContent).toBe(".value2");
    });

    it("should validate compound math expressions against numeric field schemas and gate derivative to Plot", () => {
      // Given
      mockTopics = [{ name: "/motor", schemaName: "custom/Motor" }];
      mockDatatypes = new Map([
        [
          "custom/Motor",
          {
            definitions: [
              { name: "cmd", type: "float64", isArray: false, isComplex: false },
              { name: "meas", type: "int32", isArray: false, isComplex: false },
              { name: "label", type: "string", isArray: false, isComplex: false },
            ],
          },
        ],
      ]);

      // When / Then: valid multi-field numeric expression has no error
      const validRender = renderComponent({
        path: "/motor.cmd.abs() - /motor.meas * 3.6",
      });
      expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
      validRender.unmount();

      // When / Then: legacy .@abs is allowed even when supportsMathModifiers is false
      const legacyMathRender = renderComponent({
        path: "/motor.cmd.@abs",
        supportsMathModifiers: false,
      });
      expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
      legacyMathRender.unmount();

      // When / Then: string field used in arithmetic is flagged as invalid
      const invalidStringMath = renderComponent({
        path: "/motor.label * 2",
      });
      expect(screen.getByTestId("autocomplete-textfield").className).toContain("inputError");
      invalidStringMath.unmount();

      // When / Then: .derivative() is rejected outside Plot and accepted when supportsMathModifiers is true
      const nonPlotDerivative = renderComponent({
        path: "/motor.cmd.derivative()",
        supportsMathModifiers: false,
      });
      expect(screen.getByTestId("autocomplete-textfield").className).toContain("inputError");
      nonPlotDerivative.unmount();

      const plotDerivative = renderComponent({
        path: "/motor.cmd.derivative()",
        supportsMathModifiers: true,
      });
      expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
      plotDerivative.unmount();
    });

    it("should validate slices, time structs, unary ops, variables, validTypes, untyped topics, and quoted invalid compound syntax", () => {
      // Given
      mockTopics = [
        { name: "/motor", schemaName: "custom/Motor" },
        { name: "/untyped" },
        { name: "/missing_schema", schemaName: "UnknownSchema" },
      ];
      mockDatatypes = new Map([
        [
          "custom/Motor",
          {
            definitions: [
              { name: "cmd", type: "float64", isArray: false, isComplex: false },
              { name: "arr", type: "float64", isArray: true, isComplex: false },
              { name: "stamp", type: "builtin_interfaces/Time", isArray: false, isComplex: true },
            ],
          },
        ],
        [
          "builtin_interfaces/Time",
          {
            definitions: [
              { name: "sec", type: "int32", isArray: false, isComplex: false },
              { name: "nsec", type: "uint32", isArray: false, isComplex: false },
            ],
          },
        ],
      ]);

      // When / Then: unary negation and Time struct arithmetic are valid
      for (const validPath of ["-/motor.cmd", "/motor.stamp + 1", "/untyped.x + 1"]) {
        const view = renderComponent({ path: validPath });
        expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
        view.unmount();
      }

      // When / Then: unfiltered multi-slice, missing topic/schema, unset variable, and invalid quoted compound syntax error
      for (const invalidPath of [
        "/motor.arr[:] * 2",
        "/unknown.cmd + 1",
        "/missing_schema.cmd + 1",
        "/motor.arr[$unset] * 2",
        '"/motor \\"x\\"" +',
      ]) {
        const view = renderComponent({ path: invalidPath });
        expect(screen.getByTestId("autocomplete-textfield").className).toContain("inputError");
        view.unmount();
      }

      // When / Then: non-numeric validTypes rejects compound arithmetic
      const nonNumericTarget = renderComponent({
        path: "/motor.cmd + 1",
        validTypes: ["string"],
      });
      expect(screen.getByTestId("autocomplete-textfield").className).toContain("inputError");
      nonNumericTarget.unmount();

      // When / Then: topic-free compound expression is rejected for message-driven panels
      const topicFree = renderComponent({ path: "2 * 4" });
      expect(screen.getByTestId("autocomplete-textfield").className).toContain("inputError");
      topicFree.unmount();

      // When / Then: equal variable slice bounds [$i:$i] are accepted when $i is defined
      (useGlobalVariables as jest.Mock).mockReturnValue({
        globalVariables: { i: 0 },
        setGlobalVariables: jest.fn(),
      });
      const equalVarSlice = renderComponent({ path: "/motor.arr[$i:$i] * 2" });
      expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
      equalVarSlice.unmount();

      // When / Then: legacy .@abs on array slices is accepted when multi-slices are allowed
      const legacySlice = renderComponent({ path: "/motor.arr[:].@abs" });
      expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
      legacySlice.unmount();

      // When / Then: numeric reference lines (-3.5, 5) are accepted when supportsMathModifiers is true
      for (const refLine of ["5", "-3.5"]) {
        const refView = renderComponent({ path: refLine, supportsMathModifiers: true });
        expect(screen.getByTestId("autocomplete-textfield").className).not.toContain("inputError");
        refView.unmount();
      }
    });

    it("should keep topic autocomplete active when typing digits", async () => {
      // Given
      mockTopics = [{ name: "/lidar_3d", schemaName: "std_msgs/Float64" }];
      mockDatatypes = new Map([
        [
          "std_msgs/Float64",
          { definitions: [{ name: "data", type: "float64", isArray: false, isComplex: false }] },
        ],
      ]);

      // When
      renderComponent({ path: "3" });
      const input = screen.getByRole("combobox");
      fireEvent.click(input);
      fireEvent.focus(input);

      // Then
      const options = await screen.findAllByRole("option");
      expect(options.some((opt) => opt.textContent.includes("/lidar_3d"))).toBe(true);
    });
  });
});
