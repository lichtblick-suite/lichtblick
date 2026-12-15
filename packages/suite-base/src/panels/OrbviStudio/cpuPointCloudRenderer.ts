// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  CloudChunk,
  PointCloudRenderer,
  gridGeometry,
  pointCloudProjection,
} from "./pointCloudRenderer";

// Bound work per animation frame when a camera change invalidates a large map.
const BATCH_POINTS = 16_384;
const FRAME_BUDGET_MS = 8;

export function createCpuPointCloudRenderer(
  canvas: HTMLCanvasElement,
): PointCloudRenderer | undefined {
  const context = canvas.getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  });
  if (context == undefined) {
    return undefined;
  }
  let image: ImageData | undefined;
  let depth = new Float32Array(0);
  let projection: Float32Array | undefined;
  let previous: readonly CloudChunk[] = [];
  let chunkIndex = 0;
  let offset = 0;
  let pending = false;

  return {
    draw(chunks, orbit, radius, viewRadius = radius) {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      pending = false;
      if (width <= 0 || height <= 0) {
        return;
      }
      // One sample per CSS pixel bounds CPU and memory usage on HiDPI monitors.
      const resized = image?.width !== width || image.height !== height;
      if (resized || image == undefined) {
        canvas.width = width;
        canvas.height = height;
        image = context.createImageData(width, height);
        depth = new Float32Array(width * height);
      }
      const pixels = image.data;
      const extent =
        Number.isFinite(viewRadius) && viewRadius > 0 ? viewRadius : 20;
      // A fixed depth scale keeps cached depths comparable as the map grows.
      const matrix = pointCloudProjection(orbit, 1, width, height, extent);
      const reset =
        resized ||
        !projection ||
        matrix.some((v, i) => v !== projection?.[i]) ||
        previous.length > chunks.length ||
        previous.some((chunk, i) => chunks[i] !== chunk);
      previous = chunks;
      projection = matrix;
      const xx = (matrix[0]! * width) / 2,
        xy = (matrix[4]! * width) / 2;
      const yx = (-matrix[1]! * height) / 2,
        yy = (-matrix[5]! * height) / 2,
        yz = (-matrix[9]! * height) / 2;
      const zx = matrix[2]!,
        zy = matrix[6]!,
        zz = matrix[10]!;
      const put = (
        index: number,
        z: number,
        r: number,
        g: number,
        b: number,
      ) => {
        if (z <= depth[index]!) {
          depth[index] = z;
          pixels[index * 4] = r;
          pixels[index * 4 + 1] = g;
          pixels[index * 4 + 2] = b;
        }
      };
      if (reset) {
        chunkIndex = 0;
        offset = 0;
        depth.fill(Infinity);
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = 9;
          pixels[i + 1] = 19;
          pixels[i + 2] = 27;
          pixels[i + 3] = 255;
        }
        const { grid, axes } = gridGeometry(
          Math.min(extent / orbit.zoom, 1.7e38),
        );
        for (const lines of [grid, axes]) {
          const { positions: p, colors } = lines;
          for (let i = 0; i < p.length; i += 6) {
            const x = p[i]!,
              y = p[i + 1]!,
              z = p[i + 2]!;
            const dx = p[i + 3]! - x,
              dy = p[i + 4]! - y,
              dz = p[i + 5]! - z;
            const steps = Math.max(
              1,
              Math.ceil(
                Math.max(
                  Math.abs(xx * dx + xy * dy),
                  Math.abs(yx * dx + yy * dy + yz * dz),
                ),
              ),
            );
            for (let j = 0; j <= steps; j++) {
              const t = j / steps;
              const a = x + dx * t,
                b = y + dy * t,
                c = z + dz * t;
              const u = Math.floor(width / 2 + xx * a + xy * b);
              const v = Math.floor(height / 2 + yx * a + yy * b + yz * c);
              if (u >= 0 && v >= 0 && u < width && v < height) {
                if (lines === grid) {
                  put(v * width + u, Infinity, 29, 45, 53);
                } else {
                  put(
                    v * width + u,
                    zx * a + zy * b + zz * c,
                    colors[i]!,
                    colors[i + 1]!,
                    colors[i + 2]!,
                  );
                }
              }
            }
          }
        }
      }
      const deadline = performance.now() + FRAME_BUDGET_MS;
      while (chunkIndex < chunks.length) {
        const { positions, colors, pointCount } = chunks[chunkIndex]!;
        const end = Math.min(pointCount, offset + BATCH_POINTS);
        for (let i = offset * 3; i < end * 3; i += 3) {
          const x = positions[i]!,
            y = positions[i + 1]!,
            z = positions[i + 2]!;
          const u = Math.floor(width / 2 + xx * x + xy * y);
          const v = Math.floor(height / 2 + yx * x + yy * y + yz * z);
          if (u < 0 || u >= width || v < 0 || v >= height) {
            continue;
          }
          const d = Math.fround(zx * x + zy * y + zz * z);
          const r = colors[i]!,
            g = colors[i + 1]!,
            b = colors[i + 2]!;
          const index = v * width + u;
          put(index, d, r, g, b);
          if (u > 0) {
            put(index - 1, d, r, g, b);
          }
          if (v > 0) {
            put(index - width, d, r, g, b);
            if (u > 0) {
              put(index - width - 1, d, r, g, b);
            }
          }
        }
        offset = end;
        if (end === pointCount) {
          chunkIndex++;
          offset = 0;
        }
        if (performance.now() >= deadline) {
          break;
        }
      }
      pending = chunkIndex < chunks.length;
      context.putImageData(image, 0, 0);
    },
    needsRedraw: () => pending,
    dispose() {
      previous = [];
      image = undefined;
      depth = new Float32Array(0);
      pending = false;
    },
  };
}
