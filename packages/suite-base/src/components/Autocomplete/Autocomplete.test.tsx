/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";

import { Autocomplete } from "./Autocomplete";

it("renders selectable options without spreading React keys", async () => {
  const onSelect = jest.fn();
  render(<Autocomplete items={["/camera", "/pose"]} onSelect={onSelect} />);

  fireEvent.focus(screen.getByRole("combobox"));
  fireEvent.click(await screen.findByText("/pose"));

  expect(onSelect).toHaveBeenCalledWith("/pose", expect.any(Object));
});
