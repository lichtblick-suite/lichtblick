// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { defineProject } from "vitest/config";

// Base settings shared by every Vitest project in the monorepo.
// Per-package configs merge this with mergeConfig() and add package-specific options.
export const sharedProjectConfig = defineProject({
  test: {
    globals: true,
    environment: "node",
    include: ["**/*.test.ts?(x)"],
  },
});
