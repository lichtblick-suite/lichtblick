// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Locator, Page } from "@playwright/test";

import { test, expect } from "../../../fixtures/electron";
import { launchWebsocket, WebsocketTest } from "../../../fixtures/launch-websocket";
import { DataSourceDialog, Panels, PlayerControls } from "../../../page-objects";

const TOPIC = "/websocket_test";
// Publications observed while paused to verify that the panel stops showing new messages.
const OBSERVED_PUBLICATIONS = 3;
// The connection and the first message take several seconds in the headless desktop app.
const FIRST_DATA_TIMEOUT_MS = 15_000;

let websocketServer: WebsocketTest;

test.beforeEach(() => {
  websocketServer = launchWebsocket();
});

test.afterEach(async () => {
  await websocketServer.close();
});

async function openWebsocketConnection(mainWindow: Page): Promise<void> {
  await new DataSourceDialog(mainWindow).openConnection();
  await mainWindow.getByText("Open", { exact: true }).click();
}

/** Shows the test topic in a Raw Messages panel and returns the header with the latest receive time. */
async function showLatestMessageHeader(mainWindow: Page): Promise<Locator> {
  await new Panels(mainWindow).addPanel("Raw Messages");
  const rawMessagesPanel = mainWindow.getByTestId(/RawMessages!/);
  await rawMessagesPanel.getByPlaceholder("/some/topic.msgs[0].field").fill(TOPIC);
  await mainWindow.keyboard.press("Enter");
  const header = rawMessagesPanel.getByText(/^websocket_test @/);
  await expect(header).toBeVisible({ timeout: FIRST_DATA_TIMEOUT_MS });
  return header;
}

/**
 * GIVEN a live WebSocket connection shows messages in a Raw Messages panel
 * WHEN the pause button is clicked
 * THEN the button should offer to resume the live data
 * AND the panel should stop showing new messages
 */
test("should stop showing new messages when pausing a live WebSocket connection", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  const player = new PlayerControls(mainWindow);

  // Given
  await openWebsocketConnection(mainWindow);
  const latestMessageHeader = await showLatestMessageHeader(mainWindow);

  // When
  await player.getLivePlayButton().click();

  // Then
  await expect(player.getLivePlayButton()).toHaveAttribute("title", "Resume live data");
  // Lets the messages received before the pause finish rendering.
  await websocketServer.waitForPublications(1);
  const headerWhenPaused = await latestMessageHeader.innerText();
  for (let observed = 0; observed < OBSERVED_PUBLICATIONS; observed++) {
    await websocketServer.waitForPublications(1);
    await expect(latestMessageHeader).toHaveText(headerWhenPaused);
  }
});

/**
 * GIVEN a live WebSocket connection is paused
 * WHEN the resume button is clicked
 * THEN the button should offer to pause the live data
 * AND the panel should show new messages again
 */
test("should show new messages again when resuming a paused WebSocket connection", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  const player = new PlayerControls(mainWindow);

  // Given
  await openWebsocketConnection(mainWindow);
  const latestMessageHeader = await showLatestMessageHeader(mainWindow);
  await player.getLivePlayButton().click();
  await expect(player.getLivePlayButton()).toHaveAttribute("title", "Resume live data");
  await websocketServer.waitForPublications(1);
  const headerWhenPaused = await latestMessageHeader.innerText();

  // When
  await player.getLivePlayButton().click();

  // Then
  await expect(player.getLivePlayButton()).toHaveAttribute("title", "Pause live data");
  await expect(latestMessageHeader).not.toHaveText(headerWhenPaused);
});

/**
 * GIVEN a live WebSocket connection is open
 * WHEN the Spacebar key is pressed
 * THEN the live data should be paused
 */
test("should pause a live WebSocket connection when pressing the Spacebar key", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  const player = new PlayerControls(mainWindow);

  // Given
  await openWebsocketConnection(mainWindow);
  await expect(player.getLivePlayButton()).toBeEnabled({ timeout: FIRST_DATA_TIMEOUT_MS });

  // When
  await player.togglePlayback();

  // Then
  await expect(player.getLivePlayButton()).toHaveAttribute("title", "Resume live data");
});
