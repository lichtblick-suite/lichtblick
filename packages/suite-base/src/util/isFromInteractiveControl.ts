// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

const INTERACTIVE_CONTROL_SELECTOR =
  "button, a[href], select, summary, [role='button'], [role='checkbox'], [role='switch'], [role='radio'], [role='menuitem'], [role='option'], [role='tab'], [role='slider'], [role='combobox']";

/**
 * Returns whether a keyboard event targets a focused control that the key activates itself, such
 * as Space on a button. Global shortcuts should let these events through.
 */
export function isFromInteractiveControl(event: KeyboardEvent): boolean {
  const { target } = event;
  return target instanceof Element && target.closest(INTERACTIVE_CONTROL_SELECTOR) != undefined;
}
