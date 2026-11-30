// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { defineConfig } from "vitest/config";

// Packages are migrated from Jest to Vitest incrementally. A package listed here must not also
// have a jest.config.json, otherwise its tests would run under both runners.
export default defineConfig({
  test: {
    projects: ["packages/den"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      // Kept separate from Jest's "coverage/" output while both runners coexist.
      reportsDirectory: "coverage/vitest",
    },
  },
});
