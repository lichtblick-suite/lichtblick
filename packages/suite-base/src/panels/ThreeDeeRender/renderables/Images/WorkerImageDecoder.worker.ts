// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { RawImage } from "@foxglove/schemas";

import * as Comlink from "@lichtblick/comlink";

import { decodeRawImage, RawImageOptions } from "./decodeImage";
import type { DecodedPixels } from "./types";
import type { Image as RosImage } from "../../ros";

function decode(image: RosImage | RawImage, options: Partial<RawImageOptions>): ImageData {
  const result = new ImageData(image.width, image.height);
  decodeRawImage(image, options, result.data);
  return Comlink.transfer(result, [result.data.buffer]);
}

let canvas: OffscreenCanvas | undefined;
let context: OffscreenCanvasRenderingContext2D | undefined;

async function decodeCompressed(
  data: Uint8Array<ArrayBuffer>,
  format: string,
  resizeWidth: number | undefined,
  maxTextureSize: number,
): Promise<DecodedPixels> {
  const bitmap = await createImageBitmap(new Blob([data], { type: `image/${format}` }), {
    resizeWidth,
  });
  try {
    const scale = Math.min(1, maxTextureSize / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.floor(scale * bitmap.width));
    const height = Math.max(1, Math.floor(scale * bitmap.height));
    canvas ??= new OffscreenCanvas(width, height);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context ??= canvas.getContext("2d", { willReadFrequently: true }) ?? undefined;
    if (!context) {
      throw new Error("OffscreenCanvas 2D context is not available");
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const { data: pixels } = context.getImageData(0, 0, width, height);
    return Comlink.transfer({ width, height, pixels }, [pixels.buffer]);
  } finally {
    bitmap.close();
  }
}

export const service = {
  decode,
  decodeCompressed,
};
Comlink.expose(service);
