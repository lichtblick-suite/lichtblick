/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as THREE from "three";

import { ModelCache } from "./ModelCache";
import {
  COLLADA_AXES_MESH_RESOURCE,
  GLTF_AXES_MESH_RESOURCE,
  OBJ_AXES_MESH_RESOURCE,
  STL_AXES_MESH_RESOURCE,
} from "./stories/common";

jest.mock("three/examples/jsm/libs/draco/draco_decoder.wasm", () => "");

// GLTFLoader checks for fetch even when a model has no external textures.
globalThis.fetch = jest.fn();

describe("ModelCache up axes", () => {
  it.each([
    ["z_up", "z_up"],
    ["z_up", "y_up"],
    ["y_up", "z_up"],
    ["y_up", "y_up"],
  ] as const)("uses %s for STL/OBJ and %s for glTF", async (meshUpAxis, gltfUpAxis) => {
    const cache = new ModelCache({
      meshUpAxis,
      gltfUpAxis,
      ignoreColladaUpAxis: false,
      edgeMaterial: new THREE.LineBasicMaterial(),
      fetchAsset: async (uri) => ({
        uri,
        mediaType: uri.slice(5, uri.indexOf(";")),
        data: Uint8Array.from(Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64")),
      }),
    });
    const reportError = jest.fn();
    const rotation = async (uri: string) => (await cache.load(uri, {}, reportError))?.rotation.x;
    const meshRotation = meshUpAxis === "y_up" ? Math.PI / 2 : 0;

    expect(await rotation(STL_AXES_MESH_RESOURCE)).toBeCloseTo(meshRotation);
    expect(await rotation(OBJ_AXES_MESH_RESOURCE)).toBeCloseTo(meshRotation);
    expect(await rotation(GLTF_AXES_MESH_RESOURCE)).toBeCloseTo(
      gltfUpAxis === "y_up" ? Math.PI / 2 : 0,
    );
    expect(await rotation(COLLADA_AXES_MESH_RESOURCE)).toBeCloseTo(Math.PI / 2);
    expect(reportError).not.toHaveBeenCalled();
    cache.dispose();
  });
});
