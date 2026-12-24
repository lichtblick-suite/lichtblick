// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { protocol } from "electron";
import path from "path";

import {
  findRosPackage,
  registerRosPackageProtocolSchemes,
  rosPackageNameAtPath,
} from "./rosPackageResources";

jest.mock("electron", () => ({
  protocol: { registerSchemesAsPrivileged: jest.fn() },
}));

const FIXTURES_ROOT = path.join(__dirname, "./fixtures");
const PACKAGES_ROOT = path.join(FIXTURES_ROOT, "./packages");

describe("rosPackageResources", () => {
  describe("rosPackageNameAtPath", () => {
    it("should read package name from package.xml file at path", async () => {
      const name = await rosPackageNameAtPath(path.join(PACKAGES_ROOT, "./foo"));
      expect(name).toEqual("foo");
    });
  });

  describe("findRosPackage", () => {
    it("should find package within rosPackagePath", async () => {
      const packagePath = await findRosPackage("foo", { rosPackagePath: PACKAGES_ROOT });
      expect(packagePath).toEqual(path.join(PACKAGES_ROOT, "./foo"));
    });

    it("should find package within multiple rosPackagePaths", async () => {
      const packagePath = await findRosPackage("foo", {
        rosPackagePath: `${FIXTURES_ROOT}${path.delimiter}${PACKAGES_ROOT}`,
      });
      expect(packagePath).toEqual(path.join(PACKAGES_ROOT, "./foo"));

      expect(console.error).toHaveBeenCalled();
      (console.error as jest.Mock).mockClear();
    });

    it("should find package within process.env.ROS_PACKAGE_PATH", async () => {
      process.env.ROS_PACKAGE_PATH = `${FIXTURES_ROOT}${path.delimiter}${PACKAGES_ROOT}`;
      try {
        const packagePath = await findRosPackage("foo");
        expect(packagePath).toEqual(path.join(PACKAGES_ROOT, "./foo"));
      } finally {
        process.env.ROS_PACKAGE_PATH = undefined;
      }

      expect(console.error).toHaveBeenCalled();
      (console.error as jest.Mock).mockClear();
    });

    it("should find packages recursively within rosPackagePath", async () => {
      const packagePath = await findRosPackage("nested-child", {
        rosPackagePath: PACKAGES_ROOT,
      });
      expect(packagePath).toEqual(path.join(PACKAGES_ROOT, "nested", "child"));

      expect(console.error).toHaveBeenCalled();
      (console.error as jest.Mock).mockClear();
    });
  });

  describe("registerRosPackageProtocolSchemes", () => {
    it.each(["package", "x-foxglove-converted-tiff"])(
      "should allow cross-origin fetches of %s urls",
      (scheme) => {
        // Given
        const registerSchemes = jest.spyOn(protocol, "registerSchemesAsPrivileged");
        registerSchemes.mockClear();

        // When
        registerRosPackageProtocolSchemes();

        // Then
        expect(registerSchemes).toHaveBeenCalledTimes(1);
        expect(registerSchemes.mock.calls[0]![0]).toContainEqual({
          scheme,
          privileges: { supportFetchAPI: true, corsEnabled: true },
        });
      },
    );
  });
});
