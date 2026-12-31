// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as Comlink from "@lichtblick/comlink";

import type { DecodedPixels } from "./types";

jest.mock("@lichtblick/comlink", () => ({
  expose: jest.fn(),
  transfer: jest.fn((value: unknown) => value),
}));

type Service = typeof import("./WorkerImageDecoder.worker")["service"];

async function loadService(): Promise<Service> {
  let service: Service | undefined;
  await jest.isolateModulesAsync(async () => {
    ({ service } = await import("./WorkerImageDecoder.worker"));
  });
  return service!;
}

function makeContext() {
  return {
    clearRect: jest.fn(),
    drawImage: jest.fn(),
    getImageData: jest.fn((_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    })),
  };
}

describe("WorkerImageDecoder.worker decodeCompressed", () => {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  let context: ReturnType<typeof makeContext> | undefined;
  let canvases: { width: number; height: number }[];
  let bitmapClose: jest.Mock;
  let bitmapHeight: number;

  beforeEach(() => {
    context = makeContext();
    canvases = [];
    bitmapClose = jest.fn();
    bitmapHeight = 2;
    globalThis.OffscreenCanvas = jest.fn((width: number, height: number) => {
      const canvas = { width, height, getContext: () => context ?? null };
      canvases.push(canvas);
      return canvas;
    }) as unknown as typeof OffscreenCanvas;
    globalThis.createImageBitmap = jest.fn(async (_blob: Blob, options?: ImageBitmapOptions) => ({
      width: options?.resizeWidth ?? 4,
      height: bitmapHeight,
      close: bitmapClose,
    })) as unknown as typeof createImageBitmap;
  });

  afterEach(() => {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  });

  it("decodes the bytes to RGBA pixels and reuses the canvas across sizes", async () => {
    const service = await loadService();
    const data = new Uint8Array([1, 2, 3]);

    const first = (await service.decodeCompressed(data, "png", undefined, 4096)) as DecodedPixels;

    const [blob, options] = (globalThis.createImageBitmap as jest.Mock).mock.calls[0] as [
      Blob,
      ImageBitmapOptions,
    ];
    expect(blob.type).toBe("image/png");
    expect(options).toEqual({ resizeWidth: undefined });
    expect(first.width).toBe(4);
    expect(first.height).toBe(2);
    expect(first.pixels).toHaveLength(4 * 2 * 4);
    expect(context!.drawImage).toHaveBeenCalledTimes(1);

    const second = (await service.decodeCompressed(data, "jpeg", 8, 4096)) as DecodedPixels;

    expect(second.width).toBe(8);
    expect(second.pixels).toHaveLength(8 * 2 * 4);
    expect(canvases).toHaveLength(1);
    expect(canvases[0]).toMatchObject({ width: 8, height: 2 });
    expect(bitmapClose).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: "wide", width: 8, height: 2 },
    { name: "tall", width: 2, height: 8 },
  ])("returns the unscaled bitmap for a $name image over the max texture size", async (size) => {
    bitmapHeight = size.height;
    const service = await loadService();

    const result = await service.decodeCompressed(new Uint8Array([1]), "jpeg", size.width, 4);

    const bitmap = await (globalThis.createImageBitmap as jest.Mock).mock.results[0]!.value;
    expect(result).toBe(bitmap);
    expect(result).toMatchObject({ width: size.width, height: size.height });
    expect(Comlink.transfer).toHaveBeenLastCalledWith(bitmap, [bitmap]);
    expect(bitmapClose).not.toHaveBeenCalled();
  });

  it("throws and closes the bitmap when no 2D context is available", async () => {
    context = undefined;
    const service = await loadService();

    await expect(
      service.decodeCompressed(new Uint8Array([1]), "png", undefined, 4096),
    ).rejects.toThrow("OffscreenCanvas 2D context is not available");
    expect(bitmapClose).toHaveBeenCalledTimes(1);
  });
});
