// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Locator, Page } from "playwright";

import { changeToEpochFormat } from "../../../../fixtures/change-to-epoch-format";
import { test, expect } from "../../../../fixtures/electron";
import { loadFiles } from "../../../../fixtures/load-files";
import { loadFromFilePicker } from "../../../../fixtures/load-from-file-picker";
import { DataSourceDialog, LayoutManager, PlayerControls, Sidebar } from "../../../../page-objects";

const MCAP_FILENAME = "example-2.mcap";
const SERIES_PATH = "mouse.clientX";
const RECORDING_START = 1740566235.448;
const RECORDING_DURATION = 3.108;
const RANGE_LAYOUT_FILENAME = "plot-range-layout.json";
const RANGE_LAYOUT_PLOT_ID = "Plot!3vfh2k1";
/** With the epoch time format, the playback bar shows the time hovered in a plot as a bare number. */
const HOVERED_TIME_PATTERN = /^\d+\.\d{9}$/;

// Building a Plot through its settings takes most of the default 30 s on CI runners
test.describe.configure({ timeout: 90_000 });

type TimeWindow = "Fixed" | "Sliding";
type PlayheadPosition = "Center" | "Right";

async function openPlotXAxisSettings(mainWindow: Page): Promise<Locator> {
  await loadFiles({ mainWindow, filenames: MCAP_FILENAME });
  await changeToEpochFormat(mainWindow);

  const sidebar = new Sidebar(mainWindow);
  await sidebar.openLayoutsTab();
  await mainWindow.getByTestId("create-new-layout").click();
  await sidebar.openPanelSettingsTab();
  await mainWindow.getByTestId("empty-drop-target").getByTestId("panel-grid-card Plot").click();
  await mainWindow.getByTestId("add-series").click();
  await mainWindow.getByPlaceholder("/some/topic.msgs[0].field").fill(SERIES_PATH);
  await expect(mainWindow.getByTestId("plot-legend-row-path-label")).toHaveText(SERIES_PATH);

  await mainWindow.getByTestId("settings__nodeHeaderToggle__xAxis").click();
  return sidebar.getLeftSidebar();
}

function settingsField(settings: Locator, label: string): Locator {
  // Labels and inputs are sibling cells of the settings grid
  return settings.locator(`[data-testid="FieldEditor"]:has(:text-is("${label}")) + div`);
}

async function selectTimeWindow(
  mainWindow: Page,
  settings: Locator,
  timeWindow: TimeWindow,
): Promise<void> {
  const field = settingsField(settings, "Time window");
  await field.getByRole("combobox").click();
  await mainWindow.getByRole("option", { name: timeWindow, exact: true }).click();
  await expect(field).toHaveText(timeWindow);
  // The closing menu would swallow the next clicks
  await expect(mainWindow.getByRole("listbox")).toBeHidden();
}

async function useSlidingWindow(
  mainWindow: Page,
  settings: Locator,
  playheadPosition: PlayheadPosition,
): Promise<void> {
  await selectTimeWindow(mainWindow, settings, "Sliding");
  await settingsField(settings, "Window size (s)").getByRole("spinbutton").fill("1");
  await settingsField(settings, "Playhead position")
    .getByRole("button", { name: playheadPosition })
    .click();
}

function plotCanvas(mainWindow: Page): Locator {
  return mainWindow.getByTestId("vertical-bar-wrapper").locator("canvas");
}

async function hoveredSecondsAt(mainWindow: Page, fraction: number): Promise<number> {
  const box = await plotCanvas(mainWindow).boundingBox();
  if (!box) {
    throw new Error("Plot canvas is not rendered");
  }
  const x = box.x + box.width * fraction;
  const y = box.y + box.height / 2;
  // Move first so the plot handles a new mouse move against its latest x-axis
  await mainWindow.mouse.move(x - 1, y);
  await mainWindow.mouse.move(x, y);

  const hoveredTime = mainWindow.getByRole("tooltip").filter({ hasText: HOVERED_TIME_PATTERN });
  return Number(await hoveredTime.textContent({ timeout: 1000 })) - RECORDING_START;
}

async function playbackBarPosition(mainWindow: Page): Promise<number | undefined> {
  const canvasBox = await plotCanvas(mainWindow).boundingBox();
  const barBox = await mainWindow.getByTestId("vertical-bar").boundingBox();
  if (!canvasBox || !barBox) {
    return undefined;
  }
  return (barBox.x - canvasBox.x) / canvasBox.width;
}

async function settledPlaybackBarPosition(mainWindow: Page): Promise<number> {
  let lastPosition: number | undefined;
  await expect
    .poll(
      async () => {
        const position = await playbackBarPosition(mainWindow);
        const settled = position != undefined && position === lastPosition;
        lastPosition = position;
        return settled;
      },
      { intervals: [250] },
    )
    .toBe(true);
  return lastPosition!;
}

async function settledPlaybackSeconds(player: PlayerControls): Promise<number> {
  let lastTime = Number.NaN;
  await expect
    .poll(
      async () => {
        const time = await player.getTimestampValue();
        const settled = time === lastTime;
        lastTime = time;
        return settled;
      },
      { intervals: [100] },
    )
    .toBe(true);
  return lastTime - RECORDING_START;
}

async function playbackSeconds(player: PlayerControls): Promise<number> {
  return (await player.getTimestampValue()) - RECORDING_START;
}

async function seekTo(mainWindow: Page, player: PlayerControls, fraction: number): Promise<number> {
  const box = await player.getSlider().boundingBox();
  if (!box) {
    throw new Error("Playback slider is not rendered");
  }
  // Slider clicks can be ignored for a few seconds after a file is opened
  await expect(async () => {
    await mainWindow.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
    await expect
      .poll(async () => await playbackSeconds(player), { timeout: 1000 })
      .toBeCloseTo(fraction * RECORDING_DURATION, 1);
  }).toPass();
  return await settledPlaybackSeconds(player);
}

async function seekForward(player: PlayerControls, playbackTime: number): Promise<number> {
  await expect(async () => {
    await player.seekForward();
    await expect
      .poll(async () => await playbackSeconds(player), { timeout: 1000 })
      .toBeGreaterThan(playbackTime);
  }).toPass();
  return await settledPlaybackSeconds(player);
}

/**
 * GIVEN a Plot panel with a timestamp x-axis
 * THEN it uses a Fixed time window and only shows the min and max of the x-axis
 * WHEN the user selects the Sliding time window
 * THEN the min and max are replaced by the window size and the playhead position
 */
test("should switch the x-axis settings between the Fixed and Sliding time windows", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  // Given
  const settings = await openPlotXAxisSettings(mainWindow);

  // Then
  await expect(settingsField(settings, "Time window")).toHaveText("Fixed");
  await expect(settingsField(settings, "Min")).toBeVisible();
  await expect(settingsField(settings, "Max")).toBeVisible();
  await expect(settingsField(settings, "Window size (s)")).toHaveCount(0);
  await expect(settingsField(settings, "Playhead position")).toHaveCount(0);

  // When
  await selectTimeWindow(mainWindow, settings, "Sliding");

  // Then
  await expect(settingsField(settings, "Min")).toHaveCount(0);
  await expect(settingsField(settings, "Max")).toHaveCount(0);
  await expect(settingsField(settings, "Window size (s)").getByRole("spinbutton")).toHaveAttribute(
    "placeholder",
    "10",
  );
  await expect(
    settingsField(settings, "Playhead position").getByRole("button", { name: "Right" }),
  ).toHaveAttribute("aria-pressed", "true");
});

/**
 * GIVEN a Plot panel with a Fixed time window from 1 s to 2 s
 * WHEN the user switches to a 1 s Sliding time window centered on the playhead and back to Fixed
 * THEN the min and max are kept
 * WHEN the user switches to the Sliding time window again
 * THEN the window size and playhead position are kept
 */
test("should keep the values of each time window when switching between them", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  // Given
  const settings = await openPlotXAxisSettings(mainWindow);
  const min = settingsField(settings, "Min").getByRole("spinbutton");
  const max = settingsField(settings, "Max").getByRole("spinbutton");
  await min.fill("1");
  await max.fill("2");

  // When
  await useSlidingWindow(mainWindow, settings, "Center");
  await selectTimeWindow(mainWindow, settings, "Fixed");

  // Then
  await expect(min).toHaveValue("1");
  await expect(max).toHaveValue("2");

  // When
  await selectTimeWindow(mainWindow, settings, "Sliding");

  // Then
  await expect(settingsField(settings, "Window size (s)").getByRole("spinbutton")).toHaveValue("1");
  await expect(
    settingsField(settings, "Playhead position").getByRole("button", { name: "Center" }),
  ).toHaveAttribute("aria-pressed", "true");
});

/**
 * GIVEN a Plot panel with a Fixed time window from 0.5 s to 1.5 s, played back to 0.9 s
 * WHEN the playback moves forward to 1.2 s
 * THEN the playback time bar moves to the right while the x-axis range stays the same
 */
test("should keep the x-axis at its min and max while the playback moves in a Fixed time window", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  // Given
  const settings = await openPlotXAxisSettings(mainWindow);
  const player = new PlayerControls(mainWindow);
  await settingsField(settings, "Min").getByRole("spinbutton").fill("0.5");
  await settingsField(settings, "Max").getByRole("spinbutton").fill("1.5");
  await seekTo(mainWindow, player, 0.3);
  await expect.poll(async () => await hoveredSecondsAt(mainWindow, 0.5)).toBeGreaterThan(0.5);
  const middleOfXAxis = await hoveredSecondsAt(mainWindow, 0.5);
  expect(middleOfXAxis).toBeLessThan(1.5);
  const barPositionBefore = await settledPlaybackBarPosition(mainWindow);

  // When
  await seekTo(mainWindow, player, 0.4);

  // Then
  expect(await settledPlaybackBarPosition(mainWindow)).toBeGreaterThan(barPositionBefore);
  expect(await hoveredSecondsAt(mainWindow, 0.5)).toBeCloseTo(middleOfXAxis, 2);
});

/**
 * GIVEN a Plot panel with a 1 s Sliding time window and the playhead on the right
 * WHEN the playback is moved to 2.3 s
 * THEN the x-axis shows the second leading up to the playback time
 * WHEN the playback moves forward
 * THEN the x-axis moves forward with it
 */
test("should show the second leading up to the playback time when the playhead is on the right", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  // Given
  const settings = await openPlotXAxisSettings(mainWindow);
  const player = new PlayerControls(mainWindow);
  await useSlidingWindow(mainWindow, settings, "Right");

  // When
  const playbackTime = await seekTo(mainWindow, player, 0.75);

  // Then
  await expect
    .poll(async () => await hoveredSecondsAt(mainWindow, 0.95))
    .toBeGreaterThan(playbackTime - 0.15);
  const endOfXAxis = await hoveredSecondsAt(mainWindow, 0.95);
  expect(endOfXAxis).toBeLessThanOrEqual(playbackTime + 0.001);
  const visibleSpan = endOfXAxis - (await hoveredSecondsAt(mainWindow, 0.35));
  expect(visibleSpan).toBeGreaterThan(0.5);
  expect(visibleSpan).toBeLessThan(1);

  // When
  const nextPlaybackTime = await seekForward(player, playbackTime);

  // Then
  await expect
    .poll(async () => await hoveredSecondsAt(mainWindow, 0.95))
    .toBeCloseTo(endOfXAxis + (nextPlaybackTime - playbackTime), 2);
});

/**
 * GIVEN a Plot panel with a 1 s Sliding time window centered on the playhead
 * WHEN the playback is moved to 1.6 s
 * THEN the playback time bar is in the middle of the plot, with the time after it shown
 * WHEN the playback moves forward
 * THEN the playback time bar stays in the middle of the plot
 */
test("should keep the playback time in the middle of the x-axis when the playhead is centered", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  // Given
  const settings = await openPlotXAxisSettings(mainWindow);
  const player = new PlayerControls(mainWindow);
  await useSlidingWindow(mainWindow, settings, "Center");

  // When
  const playbackTime = await seekTo(mainWindow, player, 0.5);

  // Then
  await expect
    .poll(async () => await hoveredSecondsAt(mainWindow, 0.95))
    .toBeGreaterThan(playbackTime + 0.25);
  const barPosition = await settledPlaybackBarPosition(mainWindow);
  expect(barPosition).toBeGreaterThan(0.4);
  expect(barPosition).toBeLessThan(0.65);

  // When
  await seekForward(player, playbackTime);

  // Then
  await expect.poll(async () => await playbackBarPosition(mainWindow)).toBeCloseTo(barPosition, 2);
});

/**
 * GIVEN a layout saved before the time window setting, with a Plot following the last second
 * WHEN the layout is imported
 * THEN the Plot uses the Fixed time window
 * WHEN the user selects the Sliding time window
 * THEN the saved range in seconds is the window size
 */
test("should open a Plot saved with a range in seconds as a Fixed time window that keeps the range as its window size", {
  tag: "@regression",
}, async ({ mainWindow }) => {
  const dialog = new DataSourceDialog(mainWindow);
  const sidebar = new Sidebar(mainWindow);
  const layout = new LayoutManager(mainWindow);

  // Given
  await dialog.close();
  await sidebar.openLayoutsTab();
  await loadFromFilePicker(mainWindow, RANGE_LAYOUT_FILENAME);

  // When
  await layout.importLayout();
  await mainWindow
    .getByTestId(`panel-mouseenter-container ${RANGE_LAYOUT_PLOT_ID}`)
    .getByRole("button", { name: "Settings" })
    .click();
  await mainWindow.getByTestId("settings__nodeHeaderToggle__xAxis").click();

  // Then
  const settings = sidebar.getLeftSidebar();
  await expect(settingsField(settings, "Time window")).toHaveText("Fixed");

  // When
  await selectTimeWindow(mainWindow, settings, "Sliding");

  // Then
  await expect(settingsField(settings, "Window size (s)").getByRole("spinbutton")).toHaveValue("1");
});
