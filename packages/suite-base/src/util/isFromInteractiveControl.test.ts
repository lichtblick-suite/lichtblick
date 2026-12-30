/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { isFromInteractiveControl } from "./isFromInteractiveControl";

function keyDownOn(target: Element): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: " ", bubbles: true });
  target.dispatchEvent(event);
  return event;
}

describe("isFromInteractiveControl", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    { markup: "<button><span id='target'></span></button>", description: "inside a button" },
    { markup: "<div role='menuitem' id='target'></div>", description: "on a menu item" },
    {
      markup: "<div role='combobox' id='target'></div>",
      description: "on a combobox, such as a MUI Select",
    },
  ])("should return true for a key event $description", ({ markup }) => {
    // Given
    document.body.innerHTML = markup;

    // When
    const event = keyDownOn(document.getElementById("target")!);

    // Then
    expect(isFromInteractiveControl(event)).toBe(true);
  });

  it("should return false for a key event on a non-interactive element", () => {
    // Given
    document.body.innerHTML = "<div id='target'></div>";

    // When
    const event = keyDownOn(document.getElementById("target")!);

    // Then
    expect(isFromInteractiveControl(event)).toBe(false);
  });

  it("should return false for a key event on a control inside the element to ignore", () => {
    // Given
    document.body.innerHTML = "<div id='bar'><button><span id='target'></span></button></div>";

    // When
    const event = keyDownOn(document.getElementById("target")!);

    // Then
    expect(isFromInteractiveControl(event, { ignoreWithin: document.getElementById("bar")! })).toBe(
      false,
    );
  });
});
