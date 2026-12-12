// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

export type AppSettingsSectionKey = "documentation" | "legal";

export type AppSettingsTab =
  | "general"
  | "session"
  | "privacy"
  | "extensions"
  | "experimental-features"
  | "about";
