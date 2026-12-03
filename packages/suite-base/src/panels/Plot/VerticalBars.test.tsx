/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { render, screen } from "@testing-library/react";

import { useMessagePipelineSubscribe } from "@lichtblick/suite-base/components/MessagePipeline";
import { useHoverValue } from "@lichtblick/suite-base/context/TimelineInteractionStateContext";

import { VerticalBars } from "./VerticalBars";
import "@testing-library/jest-dom";

jest.mock("@lichtblick/suite-base/components/MessagePipeline", () => ({
  useMessagePipelineSubscribe: jest.fn(),
}));

jest.mock("@lichtblick/suite-base/context/TimelineInteractionStateContext", () => ({
  useHoverValue: jest.fn(),
}));

describe("VerticalBars", () => {
  let mockSubscribe: jest.Mock;
  let mockCoordinator: any;

  const setup = (props = {}) => {
    const defaultProps = {
      hoverComponentId: "test",
      xAxisIsPlaybackTime: true,
      coordinator: undefined,
    };
    const mergedProps = { ...defaultProps, ...props };
    return render(<VerticalBars {...mergedProps} />);
  };

  beforeEach(() => {
    mockSubscribe = jest.fn((callback) => {
      callback({ playerState: { activeData: undefined } });
      return jest.fn();
    });
    (useMessagePipelineSubscribe as jest.Mock).mockImplementation(() => mockSubscribe);

    mockCoordinator = {
      on: jest.fn(),
      off: jest.fn(),
      renderer: jest.fn(),
      isFollowingCurrentTime: jest.fn().mockReturnValue(false),
    };

    jest.clearAllMocks();
  });

  it("renders null without coordinator", () => {
    setup({ coordinator: undefined });
    expect(screen.queryByTestId("vertical-bars")).toBeDefined();
  });

  it("updates bar positions on xScale changes", () => {
    const { unmount } = setup({ coordinator: mockCoordinator });

    expect(mockCoordinator.on).toHaveBeenCalledWith("xScaleChanged", expect.any(Function));

    unmount();
    expect(mockCoordinator.off).toHaveBeenCalledWith("xScaleChanged", expect.any(Function));
  });

  it("renders bars correctly if a proper coordinator is defined", () => {
    (useHoverValue as jest.Mock).mockReturnValue({ value: 5 });

    setup({ coordinator: mockCoordinator });

    const currentTimeBar = screen.getByTestId("vertical-bar");
    const hoverBar = screen.getByTestId("hover-bar");

    expect(currentTimeBar).toBeInTheDocument();
    expect(hoverBar).toBeInTheDocument();
  });

  it("handles unsubscriptions on unmount", () => {
    const { unmount } = setup({ coordinator: mockCoordinator });

    unmount();

    expect(mockCoordinator.off).toHaveBeenCalledWith("xScaleChanged", expect.any(Function));
  });

  it("handles undefined activeData correctly", () => {
    const latestCurrentTimeSinceStart = { current: undefined };

    setup({ coordinator: mockCoordinator });

    expect(mockSubscribe).toHaveBeenCalledTimes(1);
    expect(mockSubscribe).toHaveBeenCalledWith(expect.any(Function));
    expect(latestCurrentTimeSinceStart.current).toBeUndefined();
  });

  it("does not subscribe to messagePipeline when xAxisIsPlaybackTime is false", () => {
    setup({ coordinator: mockCoordinator, xAxisIsPlaybackTime: false });
    expect(mockSubscribe).not.toHaveBeenCalled();
  });

  describe("current-time bar and follow mode", () => {
    // x values 1..5 map to pixels 10..110
    const xScale = { min: 1, max: 5, left: 10, right: 110 };
    const at = (seconds: number) => ({
      playerState: {
        activeData: {
          startTime: { sec: 100, nsec: 0 },
          currentTime: { sec: 100 + seconds, nsec: 0 },
        },
      },
    });

    let emitPlayerState: (state: ReturnType<typeof at>) => void;
    const emitXScale = (scale: typeof xScale) => {
      const [, handler] = mockCoordinator.on.mock.calls.find(
        ([event]: [string]) => event === "xScaleChanged",
      );
      handler(scale);
    };

    beforeEach(() => {
      (useHoverValue as jest.Mock).mockReturnValue(undefined);
      mockSubscribe.mockImplementation((callback) => {
        emitPlayerState = callback;
        return jest.fn();
      });
    });

    it("should not show the bar while the x-axis follows the playback time", () => {
      // GIVEN a plot whose x-axis follows the playback time, at 5 s
      mockCoordinator.isFollowingCurrentTime.mockReturnValue(true);
      setup({ coordinator: mockCoordinator });
      emitPlayerState(at(5));

      // WHEN the x-axis window ending at 5 s has been rendered
      emitXScale(xScale);

      // THEN the bar is hidden instead of sitting on the right edge
      expect(screen.getByTestId("vertical-bar").style.display).toBe("none");
    });

    it("should show the bar again when the x-axis stops following the playback time", () => {
      // GIVEN a plot whose x-axis follows the playback time, at 3 s, so the bar is hidden
      mockCoordinator.isFollowingCurrentTime.mockReturnValue(true);
      setup({ coordinator: mockCoordinator });
      emitPlayerState(at(3));
      emitXScale({ ...xScale, min: -1, max: 3 });

      // WHEN the user zooms out to 1 s - 5 s, which stops the x-axis from following
      mockCoordinator.isFollowingCurrentTime.mockReturnValue(false);
      emitXScale(xScale);

      // THEN the bar is shown at the playback time
      const bar = screen.getByTestId("vertical-bar");
      expect(bar.style.display).toBe("block");
      expect(bar.style.transform).toBe("translateX(60px)");
    });

    it("should show the bar at the playback time when the x-axis does not follow it", () => {
      // GIVEN a plot whose x-axis is fixed at 1 s - 5 s
      mockCoordinator.isFollowingCurrentTime.mockReturnValue(false);
      setup({ coordinator: mockCoordinator });
      emitXScale(xScale);

      // WHEN playback reaches 3 s
      emitPlayerState(at(3));

      // THEN the bar is shown halfway across the plot
      const bar = screen.getByTestId("vertical-bar");
      expect(bar.style.display).toBe("block");
      expect(bar.style.transform).toBe("translateX(60px)");
    });
  });
});
