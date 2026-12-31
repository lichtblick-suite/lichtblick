// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { RawImage } from "@foxglove/schemas";

import * as Comlink from "@lichtblick/comlink";
import { ComlinkWrap } from "@lichtblick/den/worker";

import type { CompressedImageTypes } from "./ImageTypes";
import type { RawImageOptions } from "./decodeImage";
import { Image as RosImage } from "../../ros";

/**
 * Provides a worker that can decode RawImages and compressed images on a background thread.
 *
 * The input image data must be **copied** to the worker, because image messages may be used
 * concurrently by other panels and features of the app. However, the resulting decoded data is
 * [transferred](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects)
 * back to the main thread.
 */

type WorkerService = typeof import("./WorkerImageDecoder.worker")["service"];
export class WorkerImageDecoder {
  #remote: Comlink.Remote<WorkerService>;
  #dispose: () => void;

  public constructor() {
    const { remote, dispose } = ComlinkWrap<WorkerService>(
      new Worker(
        // foxglove-depcheck-used: babel-plugin-transform-import-meta
        new URL("./WorkerImageDecoder.worker", import.meta.url),
      ),
    );
    this.#remote = remote;
    this.#dispose = dispose;
  }

  /**
   * Copies `image` to the worker, and transfers the decoded result back to the main thread.
   */
  public async decode(
    image: RosImage | RawImage,
    options: Partial<RawImageOptions>,
  ): Promise<ImageData> {
    return await this.#remote.decode(image, options);
  }

  /**
   * Copies the compressed bytes of `image` to the worker, decodes them there, and transfers the
   * decoded pixels back to the main thread. Images larger than `maxTextureSize` are returned as an
   * `ImageBitmap`, which three.js can resize when it uploads the texture.
   */
  public async decodeCompressed(
    image: CompressedImageTypes,
    resizeWidth: number | undefined,
    maxTextureSize: number,
  ): Promise<ImageData | ImageBitmap> {
    const data = new Uint8Array(image.data);
    const result = await this.#remote.decodeCompressed(
      Comlink.transfer(data, [data.buffer]),
      image.format,
      resizeWidth,
      maxTextureSize,
    );
    if (result instanceof ImageBitmap) {
      return result;
    }
    return new ImageData(result.pixels, result.width, result.height);
  }

  public terminate(): void {
    this.#dispose();
  }
}
