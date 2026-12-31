/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { act, renderHook } from "@testing-library/react";

import { TabActiveContext } from "@lichtblick/suite-base/panels/Tab/TabActiveContext";

import usePublisher from "./usePublisher";

const mockPublish = jest.fn();
const mockSetPublishers = jest.fn();
jest.mock("@lichtblick/suite-base/components/MessagePipeline", () => ({
  useMessagePipeline: (selector: (state: unknown) => unknown) =>
    selector({
      playerState: {
        capabilities: [
          jest.requireActual("@lichtblick/suite-base/players/constants").PLAYER_CAPABILITIES
            .advertise,
        ],
      },
      publish: mockPublish,
      setPublishers: mockSetPublishers,
    }),
}));

it("suspends registrations and even previously obtained publish callbacks in inactive tabs", () => {
  const datatypes = new Map();
  let active = true;
  const { result, rerender, unmount } = renderHook(
    () => usePublisher({ topic: "/cmd", schemaName: "schema", datatypes, name: "test" }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <TabActiveContext.Provider value={active}>{children}</TabActiveContext.Provider>
      ),
    },
  );
  const oldPublish = result.current;
  act(() => {
    oldPublish({});
  });
  expect(mockPublish).toHaveBeenCalledTimes(1);
  active = false;
  rerender();
  expect(mockSetPublishers).toHaveBeenLastCalledWith(expect.any(String), []);
  act(() => {
    oldPublish({});
  });
  expect(mockPublish).toHaveBeenCalledTimes(1);
  active = true;
  rerender();
  expect(mockSetPublishers).toHaveBeenLastCalledWith(expect.any(String), [
    { topic: "/cmd", schemaName: "schema", options: { datatypes } },
  ]);
  act(() => {
    oldPublish({});
  });
  expect(mockPublish).toHaveBeenCalledTimes(2);
  unmount();
  act(() => {
    oldPublish({});
  });
  expect(mockPublish).toHaveBeenCalledTimes(2);
});
