// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { createOwnershipMatcher, globToRegExp } from "./glob";

describe("globToRegExp", () => {
  it.each([
    ["packages/suite-base/src/players/**", "packages/suite-base/src/players/a/b.ts", true],
    ["packages/suite-base/src/players/**", "packages/suite-base/src/playersX/a.ts", false],
    ["**/*.test.ts", "a.test.ts", true],
    ["**/*.test.ts", "packages/x/src/a.test.ts", true],
    ["**/*.test.ts", "packages/x/src/a.test.tsx", false],
    ["packages/*/src/testing/**", "packages/den/src/testing/x.ts", true],
    ["packages/*/src/testing/**", "packages/a/b/src/testing/x.ts", false],
  ])("should match %s against %s: %s", (glob, file, expected) => {
    // Given / When / Then
    expect(globToRegExp(glob).test(file)).toBe(expected);
  });
});

describe("createOwnershipMatcher", () => {
  it("should exclude paths listed with '!' when they also match an owned pattern", () => {
    // Given
    const matcher = createOwnershipMatcher([
      "packages/suite-base/src/players/**",
      "!packages/suite-base/src/players/FoxgloveWebSocketPlayer/**",
    ]);

    // When / Then
    expect(
      matcher.matches("packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts"),
    ).toBe(true);
    expect(
      matcher.matches("packages/suite-base/src/players/FoxgloveWebSocketPlayer/index.ts"),
    ).toBe(false);
  });
});
