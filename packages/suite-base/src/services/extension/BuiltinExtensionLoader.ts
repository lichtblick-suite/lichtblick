// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ExtensionModule } from "@lichtblick/suite";
import { ExtensionInfo } from "@lichtblick/suite-base/types/Extensions";

import { IExtensionLoader, InstallExtensionProps, LoadedExtension } from "./IExtensionLoader";

export class BuiltinExtensionLoader implements IExtensionLoader {
  public readonly namespace = "local";
  public readonly type = "builtin";

  public constructor(private readonly extensions: readonly { info: ExtensionInfo; module: ExtensionModule }[]) {}

  public async getExtensions(): Promise<ExtensionInfo[]> {
    return this.extensions.map(({ info }) => ({ ...info, source: "builtin" }));
  }

  public async getExtension(id: string): Promise<ExtensionInfo | undefined> {
    const info = this.extensions.find(({ info: entry }) => entry.id === id)?.info;
    return info ? { ...info, source: "builtin" } : undefined;
  }

  public getModule(id: string): ExtensionModule {
    const module = this.extensions.find(({ info }) => info.id === id)?.module;
    if (!module) { throw new Error(`Unknown built-in extension: ${id}`); }
    return module;
  }

  public async loadExtension(_id: string): Promise<LoadedExtension> {
    throw new Error("Built-in extensions use direct modules");
  }

  public async installExtension(_data: InstallExtensionProps): Promise<ExtensionInfo> {
    throw new Error("Built-in extensions are shipped with the application");
  }

  public async uninstallExtension(_id: string): Promise<void> {
    throw new Error("Built-in extensions cannot be uninstalled");
  }
}
