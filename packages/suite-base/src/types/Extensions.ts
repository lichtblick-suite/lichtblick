// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
import { Namespace } from "@lichtblick/suite-base/types";

/**
 * Metadata describing an extension.
 */
export type ExtensionInfo = {
  id: string;
  readonly source?: "builtin";
  description: string;
  displayName: string;
  homepage: string;
  keywords: readonly string[];
  license: string;
  name: string;
  namespace?: Namespace;
  publisher: string;
  qualifiedName: string;
  version: string;
  size?: number;
  readme?: string;
  changelog?: string;
  externalId?: string;
};
