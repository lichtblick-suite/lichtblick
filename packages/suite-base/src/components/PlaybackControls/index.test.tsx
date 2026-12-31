/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";

import MockMessagePipelineProvider from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import AppConfigurationContext from "@lichtblick/suite-base/context/AppConfigurationContext";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import MockCurrentLayoutProvider from "@lichtblick/suite-base/providers/CurrentLayoutProvider/MockCurrentLayoutProvider";
import EventsProvider from "@lichtblick/suite-base/providers/EventsProvider";
import TimelineInteractionStateProvider from "@lichtblick/suite-base/providers/TimelineInteractionStateProvider";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import MockBroadcastChannel from "@lichtblick/suite-base/util/broadcast/MockBroadcastChannel";
import { makeMockAppConfiguration } from "@lichtblick/suite-base/util/makeMockAppConfiguration";

import PlaybackControls from "./index";

(global as any).BroadcastChannel = MockBroadcastChannel;

describe("PlaybackControls", () => {
  const play = jest.fn();
  const pause = jest.fn();
  const seek = jest.fn();

  const renderPlayingControls = () =>
    render(
      <AppConfigurationContext.Provider value={makeMockAppConfiguration()}>
        <WorkspaceContextProvider>
          <MockCurrentLayoutProvider>
            <EventsProvider>
              <TimelineInteractionStateProvider>
                <MockMessagePipelineProvider
                  isPlaying
                  capabilities={[PLAYER_CAPABILITIES.playbackControl, PLAYER_CAPABILITIES.setSpeed]}
                  startPlayback={play}
                  pausePlayback={pause}
                  seekPlayback={seek}
                >
                  <PlaybackControls
                    isPlaying
                    play={play}
                    pause={pause}
                    seek={seek}
                    getTimeInfo={() => ({})}
                  />
                  <button data-testid="control-outside-bar" />
                </MockMessagePipelineProvider>
              </TimelineInteractionStateProvider>
            </EventsProvider>
          </MockCurrentLayoutProvider>
        </WorkspaceContextProvider>
      </AppConfigurationContext.Provider>,
    );

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("should toggle playback when pressing the space key", () => {
    // Given
    renderPlayingControls();

    // When
    fireEvent.keyDown(document, { key: " " });

    // Then
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("should toggle playback when pressing the space key on the focused speed dropdown", () => {
    // Given
    renderPlayingControls();

    // When
    const keepsDefaultAction = fireEvent.keyDown(
      screen.getByTestId("PlaybackSpeedControls-Dropdown"),
      { key: " " },
    );

    // Then
    expect(pause).toHaveBeenCalledTimes(1);
    expect(keepsDefaultAction).toBe(false);
  });

  it("should leave the space key to a focused control outside the playback bar", () => {
    // Given
    renderPlayingControls();

    // When
    const keepsDefaultAction = fireEvent.keyDown(screen.getByTestId("control-outside-bar"), {
      key: " ",
    });

    // Then
    expect(pause).not.toHaveBeenCalled();
    expect(keepsDefaultAction).toBe(true);
  });
});
