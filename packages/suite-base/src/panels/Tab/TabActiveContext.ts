// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { createContext } from "react";

// False if this panel is inside any inactive tab, including nested Tab panels.
export const TabActiveContext = createContext(true);
