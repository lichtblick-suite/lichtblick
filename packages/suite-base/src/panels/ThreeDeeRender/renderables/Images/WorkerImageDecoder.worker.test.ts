// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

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

    const first = await service.decodeCompressed(data, "png", undefined, 4096);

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

    const second = await service.decodeCompressed(data, "jpeg", 8, 4096);

    expect(second.width).toBe(8);
    expect(second.pixels).toHaveLength(8 * 2 * 4);
    expect(canvases).toHaveLength(1);
    expect(canvases[0]).toMatchObject({ width: 8, height: 2 });
    expect(bitmapClose).toHaveBeenCalledTimes(2);
  });

  it("scales images larger than the max texture size down to fit, keeping the aspect ratio", async () => {
    const service = await loadService();

    const wide = await service.decodeCompressed(new Uint8Array([1]), "jpeg", 8, 4);

    expect(wide).toMatchObject({ width: 4, height: 1 });
    expect(wide.pixels).toHaveLength(4 * 1 * 4);
    expect(context!.drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 4, 1);

    bitmapHeight = 8;
    const tall = await service.decodeCompressed(new Uint8Array([1]), "jpeg", 2, 4);

    expect(tall).toMatchObject({ width: 1, height: 4 });
    expect(context!.drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 1, 4);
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
