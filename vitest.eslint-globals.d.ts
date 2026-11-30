// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Transitional typings for the Jest -> Vitest migration.
// tsconfig.eslint.json type-checks every package in one program, which auto-loads @types/jest.
// vitest/globals cannot be loaded alongside it (both declare describe/it/expect), so only the
// Vitest-specific `vi` global is declared here. Remove this file once Jest is fully removed and
// tsconfig.eslint.json uses "vitest/globals" instead.
declare global {
  const vi: typeof import("vitest")["vi"];
}

export {};
