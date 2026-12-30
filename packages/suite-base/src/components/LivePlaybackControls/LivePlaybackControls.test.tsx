/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import MockMessagePipelineProvider from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";

import { LivePlaybackControls } from "./LivePlaybackControls";

describe("LivePlaybackControls", () => {
  const play = jest.fn();
  const pause = jest.fn();

  const renderControls = ({
    isPlaying = true,
    presence = PlayerPresence.PRESENT,
    noActiveData = false,
  }: {
    isPlaying?: boolean;
    presence?: PlayerPresence;
    noActiveData?: boolean;
  }) =>
    render(
      <MockMessagePipelineProvider
        presence={presence}
        isPlaying={isPlaying}
        noActiveData={noActiveData}
      >
        <LivePlaybackControls play={play} pause={pause} />
        <button data-testid="control-outside-bar" />
      </MockMessagePipelineProvider>,
    );

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("should pause when clicking the button while playing", () => {
    // Given
    renderControls({ isPlaying: true });

    // When
    fireEvent.click(screen.getByTestId("live-play-button"));

    // Then
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("should resume when clicking the button while paused", () => {
    // Given
    renderControls({ isPlaying: false });

    // When
    fireEvent.click(screen.getByTestId("live-play-button"));

    // Then
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("should toggle playback when pressing the space key", () => {
    // Given
    renderControls({ isPlaying: true });

    // When
    fireEvent.keyDown(document, { key: " " });

    // Then
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("should toggle playback once when pressing the space key on the focused live button", () => {
    // Given
    renderControls({ isPlaying: true });

    // When
    const keepsDefaultAction = fireEvent.keyDown(screen.getByTestId("live-play-button"), {
      key: " ",
    });

    // Then
    expect(pause).toHaveBeenCalledTimes(1);
    expect(keepsDefaultAction).toBe(false);
  });

  it("should leave the space key to a focused control outside the live bar", () => {
    // Given
    renderControls({ isPlaying: true });

    // When
    const keepsDefaultAction = fireEvent.keyDown(screen.getByTestId("control-outside-bar"), {
      key: " ",
    });

    // Then
    expect(pause).not.toHaveBeenCalled();
    expect(keepsDefaultAction).toBe(true);
  });

  it("should announce the paused status when not playing", () => {
    // Given
    renderControls({ isPlaying: false });

    // When
    const status = screen.getByRole("status");

    // Then
    expect(status).toHaveTextContent("Paused");
  });

  it.each([
    { presence: PlayerPresence.PRESENT, label: "Live" },
    { presence: PlayerPresence.INITIALIZING, label: "Connecting" },
    { presence: PlayerPresence.RECONNECTING, label: "Reconnecting" },
    { presence: PlayerPresence.ERROR, label: "Disconnected" },
  ])("should announce the $label status while playing with $presence presence", ({
    presence,
    label,
  }) => {
    // Given
    renderControls({ isPlaying: true, presence });

    // When
    const status = screen.getByRole("status");

    // Then
    expect(status).toHaveTextContent(label);
  });

  it("should keep announcing the paused status while reconnecting", () => {
    // Given
    renderControls({ isPlaying: false, presence: PlayerPresence.RECONNECTING });

    // When
    const status = screen.getByRole("status");

    // Then
    expect(status).toHaveTextContent("Paused");
  });

  it("should not show the paused status before the first data is received", () => {
    // Given
    renderControls({ noActiveData: true });

    // When
    const status = screen.queryByText("Paused");

    // Then
    expect(status).not.toBeInTheDocument();
  });

  it("should disable the button before the first data is received", () => {
    // Given
    renderControls({ noActiveData: true });

    // When
    const button = screen.getByTestId("live-play-button");

    // Then
    expect(button).toBeDisabled();
  });

  it("should disable the button when the player is in an error state", () => {
    // Given
    renderControls({ isPlaying: true, presence: PlayerPresence.ERROR });

    // When
    const button = screen.getByTestId("live-play-button");

    // Then
    expect(button).toBeDisabled();
  });
});
