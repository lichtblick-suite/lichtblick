// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

export type CloudChunk = {
  positions: Float32Array;
  colors: Uint8Array;
  pointCount: number;
};

export type CloudOrbit = { yaw: number; elevation: number; zoom: number };
export type PointCloudRenderer = {
  draw: (
    chunks: readonly CloudChunk[],
    orbit: CloudOrbit,
    radius: number,
    viewRadius?: number,
  ) => void;
  /** Request another draw while the last GPU submission/error check is pending. */
  needsRedraw: () => boolean;
  dispose: () => void;
};

// Column-major orthographic observation transform. Stored XYZ stays in the
// source world frame; the matrix only moves the viewer around that world.
export function pointCloudProjection(
  orbit: CloudOrbit,
  radius: number,
  width: number,
  height: number,
  viewRadius = radius,
): Float32Array {
  // Framing can favor the main scene while depth still covers every source point.
  const scale = (Math.min(width, height) * 0.43 * orbit.zoom) / viewRadius;
  const x = (2 * scale) / width;
  const y = (2 * scale) / height;
  const z = 1 / Math.max(100, radius * 4);
  const cosine = Math.cos(orbit.yaw),
    sine = Math.sin(orbit.yaw);
  const tilt = Math.sin(orbit.elevation),
    lift = Math.cos(orbit.elevation);
  return new Float32Array([
    -sine * x,
    -tilt * cosine * y,
    -lift * cosine * z,
    0,
    cosine * x,
    -tilt * sine * y,
    -lift * sine * z,
    0,
    0,
    lift * y,
    -tilt * z,
    0,
    0,
    0,
    0,
    1,
  ]);
}

function vertexShader(version: "webgl" | "webgl2"): string {
  const webgl2 = version === "webgl2";
  return `${webgl2 ? "#version 300 es\n" : ""}
${webgl2 ? "in" : "attribute"} vec3 a_position;
${webgl2 ? "in" : "attribute"} vec3 a_color;
uniform mat4 u_projection;
uniform float u_point_size;
${webgl2 ? "out" : "varying"} mediump vec3 v_color;
void main() {
  gl_Position = u_projection * vec4(a_position, 1.0);
  gl_PointSize = u_point_size;
  v_color = a_color;
}`;
}

function fragmentShader(version: "webgl" | "webgl2"): string {
  const webgl2 = version === "webgl2";
  return `${webgl2 ? "#version 300 es\n" : ""}
precision mediump float;
${webgl2 ? "in" : "varying"} mediump vec3 v_color;
${webgl2 ? "out vec4 output_color;" : ""}
uniform float u_opacity;
void main() {
  ${webgl2 ? "output_color" : "gl_FragColor"} = vec4(v_color, u_opacity);
}`;
}

type GpuChunk = {
  positions: WebGLBuffer;
  colors: WebGLBuffer;
  pointCount: number;
};

// Some DOM typings declare these WebGL allocations non-null even though the
// runtime can return null after resource exhaustion or context loss.
function allocated<T>(resource: T | null, message: string): T {
  if (resource == undefined) {
    throw new Error(message);
  }
  return resource;
}

export function gridGeometry(radius: number): { grid: CloudChunk; axes: CloudChunk } {
  const step = Math.max(1, Math.pow(10, Math.floor(Math.log10(radius / 3))));
  const extent = Math.ceil(radius / step) * step;
  const vertices: number[] = [];
  for (let value = -extent; value <= extent; value += step) {
    vertices.push(value, -extent, 0, value, extent, 0, -extent, value, 0, extent, value, 0);
  }
  const gridCount = vertices.length / 3;
  const colors = new Uint8Array(vertices.length);
  for (let index = 0; index < gridCount; index++) {
    colors.set([111, 148, 158], index * 3);
  }
  return {
    grid: {
      positions: new Float32Array(vertices),
      colors,
      pointCount: gridCount,
    },
    axes: {
      positions: new Float32Array([
        0,
        0,
        0,
        radius / 3,
        0,
        0,
        0,
        0,
        0,
        0,
        radius / 3,
        0,
        0,
        0,
        0,
        0,
        0,
        radius / 3,
      ]),
      colors: new Uint8Array([
        238, 134, 111, 238, 134, 111, 119, 213, 156, 119, 213, 156, 119, 184, 242, 119, 184, 242,
      ]),
      pointCount: 6,
    },
  };
}

/**
 * Each immutable scan owns two GPU buffers. History is neither copied nor
 * sampled on redraw; camera changes update the matrix and small reference grid.
 * A draw-time allocation failure throws after releasing resources so the panel
 * can show an error instead of silently dropping part of an accumulated cloud.
 */
export function createPointCloudRenderer(
  canvas: HTMLCanvasElement,
): PointCloudRenderer | undefined {
  const attributes: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: true,
    failIfMajorPerformanceCaveat: true,
    premultipliedAlpha: false,
  };
  let webgl2: WebGL2RenderingContext | null = null;
  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  try {
    webgl2 = canvas.getContext("webgl2", attributes);
  } catch {
    /* Older engines can reject the context name. */
  }
  try {
    gl = webgl2 ?? canvas.getContext("webgl", attributes);
  } catch {
    return undefined;
  }
  if (gl == undefined || gl.isContextLost()) {
    return undefined;
  }
  // Some Linux drivers expose software rasterizers even with the caveat flag.
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  if (info && /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(
    String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)),
  )) {
    return undefined;
  }
  const context = gl;
  const buffers = new Set<WebGLBuffer>();
  const shaders: WebGLShader[] = [];
  const cached = new Map<CloudChunk, GpuChunk>();
  let program: WebGLProgram | null = null;
  let disposed = false;
  let pendingSync: WebGLSync | undefined;
  let pendingUploadCheck = false;

  const remove = (chunk: GpuChunk): void => {
    context.deleteBuffer(chunk.positions);
    context.deleteBuffer(chunk.colors);
    buffers.delete(chunk.positions);
    buffers.delete(chunk.colors);
  };
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (pendingSync != undefined) {
      webgl2?.deleteSync(pendingSync);
      pendingSync = undefined;
    }
    for (const buffer of buffers) {
      context.deleteBuffer(buffer);
    }
    buffers.clear();
    cached.clear();
    for (const shader of shaders) {
      context.deleteShader(shader);
    }
    shaders.length = 0;
    if (program != undefined) {
      context.deleteProgram(program);
    }
    program = null;
  };
  const compile = (type: number, source: string): WebGLShader => {
    const shader = allocated(context.createShader(type), "无法创建点云着色器");
    shaders.push(shader);
    context.shaderSource(shader, source);
    context.compileShader(shader);
    if (context.getShaderParameter(shader, context.COMPILE_STATUS) !== true) {
      throw new Error("无法编译点云着色器");
    }
    return shader;
  };
  const upload = (chunk: CloudChunk): GpuChunk => {
    if (
      !Number.isSafeInteger(chunk.pointCount) ||
      chunk.pointCount < 0 ||
      chunk.positions.length !== chunk.pointCount * 3 ||
      chunk.colors.length !== chunk.pointCount * 3
    ) {
      throw new Error("点云绘制数据不完整");
    }
    const positions = allocated(context.createBuffer(), "点云显存不足");
    buffers.add(positions);
    const colors = allocated(context.createBuffer(), "点云显存不足");
    buffers.add(colors);
    context.bindBuffer(context.ARRAY_BUFFER, positions);
    context.bufferData(context.ARRAY_BUFFER, chunk.positions, context.STATIC_DRAW);
    context.bindBuffer(context.ARRAY_BUFFER, colors);
    context.bufferData(context.ARRAY_BUFFER, chunk.colors, context.STATIC_DRAW);
    return { positions, colors, pointCount: chunk.pointCount };
  };
  const checkUpload = (): void => {
    if (context.getError() !== context.NO_ERROR) {
      throw new Error("点云显存上传失败");
    }
  };

  try {
    const version = webgl2 == undefined ? "webgl" : "webgl2";
    const vertex = compile(context.VERTEX_SHADER, vertexShader(version));
    const fragment = compile(context.FRAGMENT_SHADER, fragmentShader(version));
    program = allocated(context.createProgram(), "无法创建点云渲染程序");
    context.attachShader(program, vertex);
    context.attachShader(program, fragment);
    context.linkProgram(program);
    if (context.getProgramParameter(program, context.LINK_STATUS) !== true) {
      throw new Error("无法链接点云渲染程序");
    }
    const position = context.getAttribLocation(program, "a_position");
    const color = context.getAttribLocation(program, "a_color");
    const projection = context.getUniformLocation(program, "u_projection");
    const pointSize = context.getUniformLocation(program, "u_point_size");
    const opacity = context.getUniformLocation(program, "u_opacity");
    if (
      position < 0 ||
      color < 0 ||
      projection == undefined ||
      pointSize == undefined ||
      opacity == undefined
    ) {
      throw new Error("点云渲染程序缺少参数");
    }
    let gridRadius: number | undefined;
    let grid: GpuChunk | undefined;
    let axes: GpuChunk | undefined;
    let submitted:
      | {
          chunks: readonly CloudChunk[];
          yaw: number;
          elevation: number;
          zoom: number;
          radius: number;
          viewRadius: number;
          width: number;
          height: number;
          pixelWidth: number;
          pixelHeight: number;
        }
      | undefined;
    const paint = (chunk: GpuChunk, mode: number): void => {
      context.bindBuffer(context.ARRAY_BUFFER, chunk.positions);
      context.vertexAttribPointer(position, 3, context.FLOAT, false, 0, 0);
      context.bindBuffer(context.ARRAY_BUFFER, chunk.colors);
      // Normalized uint8 attributes preserve every source RGB channel value.
      context.vertexAttribPointer(color, 3, context.UNSIGNED_BYTE, true, 0, 0);
      context.drawArrays(mode, 0, chunk.pointCount);
    };
    return {
      draw(chunks, orbit, radius, viewRadius = radius): void {
        if (disposed || context.isContextLost()) {
          return;
        }
        try {
          if (webgl2 != undefined && pendingSync != undefined) {
            // Keep one complete render in flight. A fence after upload alone
            // would leave newer point draws ahead of getError and still block.
            const status = webgl2.clientWaitSync(pendingSync, 0, 0);
            if (status === webgl2.TIMEOUT_EXPIRED) {
              return;
            }
            webgl2.deleteSync(pendingSync);
            pendingSync = undefined;
            if (status !== webgl2.ALREADY_SIGNALED && status !== webgl2.CONDITION_SATISFIED) {
              throw new Error("点云 GPU 同步失败");
            }
            if (pendingUploadCheck) {
              pendingUploadCheck = false;
              checkUpload();
            }
          }
          const width = canvas.clientWidth,
            height = canvas.clientHeight;
          if (width <= 0 || height <= 0) {
            return;
          }
          const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 20;
          const safeViewRadius =
            Number.isFinite(viewRadius) && viewRadius > 0 ? viewRadius : safeRadius;
          const ratio =
            typeof window === "undefined"
              ? 1
              : Math.min(window.devicePixelRatio > 0 ? window.devicePixelRatio : 1, 2);
          const pixelWidth = Math.round(width * ratio),
            pixelHeight = Math.round(height * ratio);
          if (
            submitted?.chunks === chunks &&
            submitted.yaw === orbit.yaw &&
            submitted.elevation === orbit.elevation &&
            submitted.zoom === orbit.zoom &&
            submitted.radius === safeRadius &&
            submitted.viewRadius === safeViewRadius &&
            submitted.width === width &&
            submitted.height === height &&
            submitted.pixelWidth === pixelWidth &&
            submitted.pixelHeight === pixelHeight
          ) {
            return;
          }
          if (canvas.width !== pixelWidth) {
            canvas.width = pixelWidth;
          }
          if (canvas.height !== pixelHeight) {
            canvas.height = pixelHeight;
          }
          let uploaded = false;
          const retained = new Set(chunks);
          for (const [chunk, gpu] of cached) {
            if (!retained.has(chunk)) {
              remove(gpu);
              cached.delete(chunk);
            }
          }
          for (const chunk of chunks) {
            if (!cached.has(chunk)) {
              cached.set(chunk, upload(chunk));
              uploaded = true;
            }
          }
          // Keep the reference grid useful while zooming out to a large map.
          // Its Float32 coordinates must remain finite even near the source format's limit.
          const visibleRadius = Math.min(safeViewRadius / orbit.zoom, 1.7e38);
          if (gridRadius !== visibleRadius) {
            if (grid != undefined) {
              remove(grid);
            }
            if (axes != undefined) {
              remove(axes);
            }
            const geometry = gridGeometry(visibleRadius);
            grid = upload(geometry.grid);
            axes = upload(geometry.axes);
            gridRadius = visibleRadius;
            uploaded = true;
          }
          // WebGL1 has no nonblocking completion fence. Preserve its explicit
          // allocation check, once for the whole newly uploaded batch.
          if (webgl2 == undefined && uploaded) {
            checkUpload();
          }
          context.viewport(0, 0, pixelWidth, pixelHeight);
          context.clearColor(9 / 255, 19 / 255, 27 / 255, 1);
          context.clear(context.COLOR_BUFFER_BIT | context.DEPTH_BUFFER_BIT);
          context.useProgram(program);
          context.enableVertexAttribArray(position);
          context.enableVertexAttribArray(color);
          context.uniformMatrix4fv(
            projection,
            false,
            pointCloudProjection(orbit, safeRadius, width, height, safeViewRadius),
          );
          context.uniform1f(pointSize, 2 * ratio);
          context.disable(context.DEPTH_TEST);
          context.depthMask(false);
          context.enable(context.BLEND);
          context.blendFunc(context.SRC_ALPHA, context.ONE_MINUS_SRC_ALPHA);
          context.uniform1f(opacity, 0.2);
          if (grid != undefined) {
            paint(grid, context.LINES);
          }
          context.disable(context.BLEND);
          context.depthMask(true);
          context.enable(context.DEPTH_TEST);
          context.depthFunc(context.LEQUAL);
          context.uniform1f(opacity, 1);
          for (const chunk of chunks) {
            paint(cached.get(chunk)!, context.POINTS);
          }
          if (axes != undefined) {
            paint(axes, context.LINES);
          }
          submitted = {
            chunks,
            ...orbit,
            radius: safeRadius,
            viewRadius: safeViewRadius,
            width,
            height,
            pixelWidth,
            pixelHeight,
          };
          if (webgl2 != undefined) {
            pendingSync = allocated(
              webgl2.fenceSync(webgl2.SYNC_GPU_COMMANDS_COMPLETE, 0),
              "无法检查点云 GPU 上传结果",
            );
            pendingUploadCheck = uploaded;
            webgl2.flush();
          }
        } catch (error) {
          dispose();
          throw error;
        }
      },
      needsRedraw: () => !disposed && !context.isContextLost() && pendingSync != undefined,
      dispose,
    };
  } catch {
    dispose();
    return undefined;
  }
}
