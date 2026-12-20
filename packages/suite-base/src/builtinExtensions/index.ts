// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ExtensionModule } from "@lichtblick/suite";
import { BuiltinExtensionLoader } from "@lichtblick/suite-base/services/extension/BuiltinExtensionLoader";
import { ExtensionInfo } from "@lichtblick/suite-base/types/Extensions";

import HelloWorld from "./HelloWorld";

const extensions: readonly { info: ExtensionInfo; module: ExtensionModule }[] = [
  {
    info: {
      id: "builtin.hello-world",
      name: "hello-world",
      qualifiedName: "builtin.hello-world",
      displayName: "Hello World",
      description: "Built-in example panel",
      homepage: "",
      keywords: [],
      license: "MPL-2.0",
      namespace: "local",
      publisher: "Lichtblick",
      version: "1.0.0",
      source: "builtin",
    },
    module: HelloWorld,
  },
];

export function createBuiltinExtensionLoader(): BuiltinExtensionLoader {
  return new BuiltinExtensionLoader(extensions);
}
