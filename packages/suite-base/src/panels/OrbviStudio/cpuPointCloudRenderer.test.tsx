/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { act, fireEvent, render, screen } from "@testing-library/react";

import { LidarPointCloud } from "./LidarPointCloud";
import { createCpuPointCloudRenderer } from "./cpuPointCloudRenderer";
import * as gpu from "./pointCloudRenderer";

function mockCanvas() {
  const ctx = {
    createImageData: (width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: jest.fn(),
  };
  jest
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation((type) =>
      type === "2d" ? (ctx as unknown as CanvasRenderingContext2D) : null,
    );
  jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
  return ctx;
}

const point = (x: number, color: number): gpu.CloudChunk => ({
  positions: new Float32Array([x, 2, 2]),
  colors: new Uint8Array([color, 37, 65]),
  pointCount: 1,
});
const orbit = { yaw: 0, elevation: 0, zoom: 1 };

afterEach(() => {
  jest.restoreAllMocks();
});

it("keeps the nearest RGB point across appended scans and removes evicted and cleared data", () => {
  const ctx = mockCanvas();
  const cpu = createCpuPointCloudRenderer(document.createElement("canvas"))!;
  const pixel = () => {
    const image = ctx.putImageData.mock.calls.at(-1)![0] as ImageData;
    const offset = (28 * 100 + 71) * 4;
    return Array.from(image.data.slice(offset, offset + 4));
  };
  const near = point(2, 240),
    far = point(-1, 60);
  cpu.draw([near], orbit, 4);
  cpu.draw([near, far], orbit, 6, 4);
  expect(pixel()).toEqual([240, 37, 65, 255]);
  cpu.draw([far], orbit, 4);
  expect(pixel()).toEqual([60, 37, 65, 255]);
  cpu.draw([far], { ...orbit, yaw: Math.PI }, 4);
  expect(pixel()).not.toEqual([60, 37, 65, 255]);
  cpu.draw([far], orbit, 4);
  cpu.draw([], orbit, 4);
  expect(pixel()).not.toEqual([60, 37, 65, 255]);
  expect(cpu.needsRedraw()).toBe(false);
});

it("yields on a long redraw and resumes until all scans are painted", () => {
  mockCanvas();
  let time = 0;
  jest.spyOn(performance, "now").mockImplementation(() => (time += 20));
  const cpu = createCpuPointCloudRenderer(document.createElement("canvas"))!;
  const chunks = [point(1, 40), point(2, 70)];
  cpu.draw(chunks, orbit, 4);
  expect(cpu.needsRedraw()).toBe(true);
  cpu.draw(chunks, orbit, 4);
  expect(cpu.needsRedraw()).toBe(false);
});

it.each(["unavailable", "loss", "draw failure"])(
  "uses CPU on GPU %s and returns to a restored GPU",
  (scenario) => {
    const ctx = mockCanvas();
    const frames = jest
      .spyOn(window, "requestAnimationFrame")
      .mockReturnValue(1);
    const primary = {
      draw: jest.fn(),
      needsRedraw: () => false,
      dispose: jest.fn(),
    };
    if (scenario === "draw failure") {
      primary.draw.mockImplementationOnce(() => {
        throw new Error("GPU allocation failed");
      });
    }
    const create = jest.spyOn(gpu, "createPointCloudRenderer");
    if (scenario !== "unavailable") {
      create.mockReturnValueOnce(primary);
    }
    render(<LidarPointCloud colorMode="rgb" connected nowMs={0} />);
    const canvas = screen.getByLabelText("可旋转的 3D 点云画布");
    const tick = (time: number) => {
      act(() => {
        frames.mock.calls.at(-1)![0](time);
      });
    };
    if (scenario === "loss") {
      fireEvent(canvas, new Event("webglcontextlost"));
    } else if (scenario === "draw failure") {
      tick(0);
    }
    tick(20);
    expect(screen.getByText("CPU 渲染")).toBeTruthy();
    expect(ctx.putImageData).toHaveBeenCalled();
    create.mockReturnValueOnce(primary);
    fireEvent(canvas, new Event("webglcontextrestored"));
    tick(40);
    expect(screen.queryByText("CPU 渲染")).toBeNull();
    expect(primary.draw).toHaveBeenCalled();
  },
);
