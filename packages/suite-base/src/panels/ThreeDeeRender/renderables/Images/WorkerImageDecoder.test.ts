/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ComlinkWrap } from "@lichtblick/den/worker";

import { CompressedImageTypes } from "./ImageTypes";
import { WorkerImageDecoder } from "./WorkerImageDecoder";

jest.mock("@lichtblick/den/worker", () => ({
  ComlinkWrap: jest.fn(),
}));

describe("WorkerImageDecoder", () => {
  const originalWorker = globalThis.Worker;
  let remote: { decode: jest.Mock; decodeCompressed: jest.Mock };
  let dispose: jest.Mock;

  beforeEach(() => {
    remote = { decode: jest.fn(), decodeCompressed: jest.fn() };
    dispose = jest.fn();
    globalThis.Worker = jest.fn();
    (ComlinkWrap as jest.Mock).mockReturnValue({ remote, dispose });
  });

  afterEach(() => {
    globalThis.Worker = originalWorker;
  });

  it("sends a copy of the compressed bytes and wraps the returned pixels without copying", async () => {
    const pixels = new Uint8ClampedArray(3 * 2 * 4);
    remote.decodeCompressed.mockResolvedValue({ width: 3, height: 2, pixels });
    const image: CompressedImageTypes = {
      timestamp: { sec: 0, nsec: 0 },
      frame_id: "camera",
      format: "jpeg",
      data: new Uint8Array([1, 2, 3, 4]),
    };

    const result = await new WorkerImageDecoder().decodeCompressed(image, 100, 4096);

    expect(remote.decodeCompressed).toHaveBeenCalledWith(expect.any(Uint8Array), "jpeg", 100, 4096);
    const [sent] = remote.decodeCompressed.mock.calls[0] as [Uint8Array];
    expect(sent).toEqual(image.data);
    expect(sent.buffer).not.toBe(image.data.buffer);
    expect(result).toBeInstanceOf(ImageData);
    expect(result.width).toBe(3);
    expect(result.height).toBe(2);
    expect((result as ImageData).data).toBe(pixels);
  });

  it("returns an ImageBitmap from the worker as is", async () => {
    const bitmap = new ImageBitmap();
    remote.decodeCompressed.mockResolvedValue(bitmap);
    const image: CompressedImageTypes = {
      timestamp: { sec: 0, nsec: 0 },
      frame_id: "camera",
      format: "jpeg",
      data: new Uint8Array([1, 2, 3, 4]),
    };

    const result = await new WorkerImageDecoder().decodeCompressed(image, undefined, 4096);

    expect(result).toBe(bitmap);
  });

  it("disposes the worker on terminate", () => {
    new WorkerImageDecoder().terminate();

    expect(dispose).toHaveBeenCalled();
  });
});
