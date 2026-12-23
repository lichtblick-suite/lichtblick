---
name: "3d-rendering"
description: "3D panel (ThreeDeeRender) and THREE.js rendering: Renderer, SceneExtension plugins, TransformTree/TF, camera handlers and follow modes, GPU picking, DynamicBufferGeometry, point clouds, markers, scene entities, URDFs, settings tree and render-loop performance. Use when adding a renderable/SceneExtension, debugging TF or frame errors, camera, picking, GPU memory or 3D render performance, or when editing packages/suite-base/src/panels/ThreeDeeRender/** or patches/three.patch."
---

# 3D Rendering Skill

The 3D panel (`ThreeDeeRender`) is a real-time visualization engine built on THREE.js. The Image
panel is the same renderer in `"image"` interface mode — see [panel-image](../panel-image/SKILL.md)
for image decoding, video, camera models and annotations.

All paths below are relative to `packages/suite-base/src/panels/ThreeDeeRender/` unless absolute.

## Architecture

```
ThreeDeeRender.tsx (React component, Extension API bridge)
    │
    ▼
Renderer (THREE.WebGLRenderer, scene management, EventEmitter<RendererEvents>)
    │
    ├── TransformTree (coordinate frame hierarchy with time interpolation)
    ├── sceneExtensions: Map<string, SceneExtension> (pluggable content renderers)
    │   ├── PointClouds / LaserScans / VelodyneScans
    │   ├── Markers (ROS visualization_msgs)
    │   ├── FoxgloveSceneEntities (foxglove.SceneUpdate)
    │   ├── Images (images projected in 3D space)
    │   ├── ImageMode (2D camera view — also the camera handler in image mode)
    │   ├── FrameAxes (TF visualization)
    │   ├── Grids / FoxgloveGrid
    │   ├── Poses / PoseArrays
    │   ├── OccupancyGrids
    │   ├── Cameras (frustum visualization)
    │   ├── Urdfs (robot model)
    │   ├── Polygons
    │   └── MeasurementTool / PublishClickTool
    ├── SettingsManager (settings tree construction)
    ├── Input (mouse/touch/keyboard event handling)
    ├── Picker (GPU-based object picking)
    ├── CameraStateSettings (3D-mode ICameraHandler: OrbitControls, perspective/ortho)
    └── ModelCache (GLTF/STL/… mesh loading)
```

## Core Files

| File | Role |
|------|------|
| `ThreeDeeRender.tsx` | React component; bridges Extension API `renderState` to `Renderer` |
| `Renderer.ts` | Owns WebGLRenderer, Scene, extension registry, render loop, TF processing |
| `IRenderer.ts` | `IRenderer` interface, `RendererEvents`, `RendererSubscription`, `AnyRendererSubscription`, `FollowMode` |
| `SceneExtension.ts` | Base class for all 3D content plugins |
| `SceneExtensionConfig.ts` | Extension registry: `DEFAULT_SCENE_EXTENSION_CONFIG.extensionsById` |
| `Renderable.ts` | Base `THREE.Object3D` with `BaseUserData` (frameId, pose, settings, settingsPath) |
| `DynamicBufferGeometry.ts` | Resizable `BufferGeometry` (see growth rules below) |
| `DynamicInstancedMesh.ts` | Resizable `InstancedMesh` with per-instance colors |
| `Input.ts` | Mouse/touch/keyboard → normalized events |
| `Picker.ts` | GPU color-ID object picking |
| `SettingsManager.ts` | Builds the settings tree from all extensions |
| `LayerErrors.ts` | Per-path error display in the settings tree |
| `camera.ts` | `CameraState` type + `DEFAULT_CAMERA_STATE` |
| `settings.ts` | Shared settings types (`BaseSettings`, `CustomLayerSettings`, …) |
| `lod.ts` | `DetailLevel` enum, `msaaSamples()`, LOD-based geometry subdivisions |
| `transforms/TransformTree.ts`, `transforms/CoordinateFrame.ts` | TF tree and per-frame transform history |
| `renderables/CameraStateSettings.ts` | 3D-mode camera handler |
| `renderables/ImageMode/ImageMode.ts`, `renderables/ImageMode/ImageModeCamera.ts` | Image-mode extension + camera |
| `renderables/Images/WorkerImageDecoder.ts` | Raw-image decode in a Worker (Comlink) |

## THREE.js Integration

### Renderer Setup (`Renderer.ts`)
```typescript
this.gl = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
if (!this.gl.capabilities.isWebGL2) {
  throw new Error("WebGL2 is not supported");
}
this.gl.autoClear = false;
this.gl.info.autoReset = false;
this.gl.shadowMap.type = THREE.VSMShadowMap;
this.gl.sortObjects = true;
this.gl.setPixelRatio(window.devicePixelRatio);
```

- WebGL2 is required.
- Output color space is left at the THREE default; textures carrying linear data (e.g. image
  textures in `renderables/Images/ImageRenderable.ts`, `renderables/OccupancyGrids.ts`) set
  `THREE.LinearSRGBColorSpace` explicitly.

### Render Loop (on demand, not continuous)
- `queueAnimationFrame()` schedules one `requestAnimationFrame(animationFrame)` if none is pending;
  anything that changes the scene must call it.
- `animationFrame()` cancels a pending rAF (avoids a redundant second paint when called
  synchronously) and runs the frame handler.
- Frame handler: process subscription queues → update frame errors / fixed frame / resolution →
  `gl.clear()` → emit `startFrame` → each extension's `startFrame(currentTime, renderFrameId,
  fixedFrameId)` → `gl.render(scene, camera)` (plus selection pass) → emit `endFrame`.
- `RendererEvents` (in `IRenderer.ts`) include `startFrame`, `endFrame`, `cameraMove`,
  `renderablesClicked`, `selectedRenderable`, `renderableHovered`, `transformTreeUpdated`,
  `settingsTreeChange`, `configChange`, `schemaSubscriptionsChanged`, `topicSubscriptionsChanged`,
  `topicsChanged`, among others.

## SceneExtension Pattern

Every 3D content type extends `SceneExtension<TRenderable extends Renderable>` (itself a
`THREE.Object3D`):

```typescript
class SceneExtension<TRenderable extends Renderable> extends THREE.Object3D {
  public readonly extensionId: string;            // e.g. "foxglove.Markers"
  protected readonly renderer: IRenderer;
  public readonly renderables: Map<string, TRenderable>;

  public getSubscriptions(): readonly AnyRendererSubscription[];
  public settingsNodes(): SettingsTreeEntry[];
  public handleSettingsAction: (action: SettingsTreeAction) => void;
  public startFrame(currentTime: bigint, renderFrameId: AnyFrameId, fixedFrameId: AnyFrameId): void;
  public removeAllRenderables(): void;
  public dispose(): void;                         // release GPU resources
}
```

### Subscriptions (`IRenderer.ts`)
```typescript
type AnyRendererSubscription =
  | { type: "schema"; schemaNames: Set<string>; subscription: RendererSubscription }
  | { type: "topic"; topicName: string; subscription: RendererSubscription };

type RendererSubscription<T> = {
  handler: (messageEvent: MessageEvent<T>) => void;
  preload?: boolean;                               // best-effort full topic history
  shouldSubscribe?: (topic: string) => boolean;    // default: only when topic visible in settings
  queue?: MessageEvent<T>[];                       // messages since last frame
  filterQueue?: (queue: MessageEvent<T>[]) => MessageEvent<T>[];
};
```

- The renderer tracks them in `schemaSubscriptions` / `topicSubscriptions` maps.
- `filterQueue` trims the per-frame queue before handlers run — e.g. `onlyLastByTopicMessage` for
  `OccupancyGrids` and still `Images`; `renderables/Images/filterCompressedVideoQueue.ts` keeps the
  GOP chain for compressed video.

### Lifecycle
1. Extension registered in `SceneExtensionConfig.ts` → instantiated by `Renderer`
2. `getSubscriptions()` → renderer subscribes to topics/schemas
3. Messages arrive → handler normalizes and creates/updates `Renderable`s in `this.renderables`
4. Each frame: `startFrame()` syncs `visible` from settings and updates each renderable's pose via TF
5. Panel unmount → `dispose()` frees GPU resources

### Creating a New SceneExtension
1. Create `renderables/MyExtension.ts` extending `SceneExtension<MyRenderable>`
2. Implement `getSubscriptions()` with schema/topic handlers
3. In the handler: normalize message → create/update a `Renderable` → store in `this.renderables`
4. Implement `settingsNodes()` (and handle actions) for settings tree entries
5. Register it in `SceneExtensionConfig.ts` (`extensionsById`)
6. Override `startFrame()` for custom per-frame logic — call `super.startFrame()` to keep pose updates
7. Override `dispose()` to free geometries/materials/textures

## DynamicBufferGeometry Details

`DynamicBufferGeometry.ts`:

```typescript
class DynamicBufferGeometry extends THREE.BufferGeometry {
  createAttribute(name, arrayConstructor, itemSize, normalized?): void;
  // Grows to EXACTLY itemCount when capacity is exceeded — no geometric doubling.
  resize(itemCount: number): void {
    this.setDrawRange(0, itemCount);
    if (itemCount <= this.#itemCapacity) {
      return; // capacity sufficient — only the draw range changed
    }
    // For each attribute, allocate a NEW typed array of exactly itemCount * itemSize
    // (old data is NOT copied; callers refill the buffer after resize)
    this.#itemCapacity = itemCount;
  }
}
```

### Growth Behavior (Important)
- Attributes must be created with `createAttribute()`; `resize()` throws for unknown constructors
- `resize(itemCount)` always calls `setDrawRange(0, itemCount)` first
- If `itemCount <= itemCapacity`, it returns early — buffers are reused, only the draw range moves
- If `itemCount > itemCapacity`, each attribute is reallocated to **exactly** `itemCount * itemSize`
  (no `* 2` over-allocation, no copy of existing data)
- Capacity only ever grows; it is never shrunk below a previous high-water mark
- Write data after `resize()`, then set `needsUpdate = true` on the changed attributes

> ⚠️ Do not assume geometric/amortized doubling here. Repeatedly increasing the count by small
> increments reallocates every time, so callers that know a target size should resize to it once.
> (`DynamicInstancedMesh` is different: it grows by `capacity + capacity/2 + 16` and copies.)

## Point Cloud Rendering

Shared code for `PointClouds`, `LaserScans` and `VelodyneScans` lives in
`renderables/pointExtensionUtils.ts` (`PointsRenderable`, `RenderObjectHistory`, settings helpers);
field decoding is in `renderables/pointClouds/fieldReaders.ts`, color modes in
`renderables/colorMode.ts` (flat, colormap, RGB/RGBA packed fields; a color field is auto-selected
on the first message when none is configured).

### Data Flow
```text
Raw message (PointCloud2)
    │
    ▼
Decode fields (x, y, z, rgb, intensity)
    │
    ▼
Fill position / color buffers (DynamicBufferGeometry)
    │
    ▼
Upload to GPU (BufferAttribute.needsUpdate = true)
    │
    ▼
Render with THREE.Points
```

### Decay History (`RenderObjectHistory`)
- Configurable `decayTime` (seconds, default `0`)
- Each received message becomes a history entry with its own renderable; entries are pushed
  on arrival
- `updateHistoryFromCurrentTime()` shifts out and disposes entries whose `receiveTime` is older
  than `currentTime - decayTime`, always keeping at least the latest entry
- `updatePoses()` re-applies TF to every entry each frame using its own `messageTime`
- Large decay windows multiply GPU memory and per-frame pose work by the number of retained scans

## Transform Resolution

### TransformTree / CoordinateFrame
```typescript
class TransformTree {
  addTransform(frameId, parentId, time, translation, rotation): AddTransformResult;
  apply(output, input, frameId, rootFrameId, srcFrameId, dstTime, srcTime, maxDelta?): Pose | undefined;
}
```

- `CoordinateFrame` stores transform history per frame, capped at
  `DEFAULT_MAX_CAPACITY_PER_FRAME = 10_000`; when full, old TFs are evicted and a
  "Transform history is at capacity" warning is added to the settings tree
- Interpolates between stored transforms at query time
- Adding a transform that would create a cycle is detected and rejected
- `ObjectPool<Transform>` (`@lichtblick/den/collection`) avoids allocations on insert
- `getDefaultFollowFrameId()` prefers REP-105 frames in order: `base_link`, `odom`, `map`, `earth`
- ROS mode: frame IDs with a leading `/` are normalized (stripped) in `Renderer.ts`

### TF Tree Structure (example)
```text
world (root)
├── base_link
│   ├── lidar_link
│   ├── camera_link
│   └── imu_link
└── map
    └── odom
        └── base_link (loop via static transform)
```

### Time-based Lookup
```typescript
// TransformTree.apply has an 8-argument signature:
const pose = transformTree.apply(
  output,       // Pose written in place (returned, or undefined on failure)
  input,        // Readonly<Pose> source pose
  frameId,      // destination/target frame
  rootFrameId,  // optional explicit root frame (defaults to frame.root())
  srcFrameId,   // source frame
  dstTime,      // Time to evaluate the destination frame at
  srcTime,      // Time to evaluate the source frame at
  maxDelta,     // optional Duration cap on extrapolation
);
```

- Writes into the provided `output` Pose and returns it (or `undefined` if a frame is missing)
- `maxDelta` caps extrapolation from stale data
- Renderables normally go through `updatePose.ts`, which adds a missing-transform error to the
  settings tree on failure

## Camera System

### CameraState (`camera.ts`)
```typescript
type CameraState = {
  distance: number;
  perspective: boolean;
  phi: number;                 // degrees
  target: readonly [number, number, number];
  targetOffset: readonly [number, number, number];
  targetOrientation: readonly [number, number, number, number];
  thetaOffset: number;         // degrees
  fovy: number;
  near: number;
  far: number;
};
```

### ICameraHandler (`renderables/ICameraHandler.ts`)
```typescript
getActiveCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera;
setCameraState(state: CameraState | undefined): void;
getCameraState(): CameraState | undefined;
handleResize(width: number, height: number, pixelRatio: number): void;
```

- `CameraStateSettings` — 3D mode: OrbitControls, perspective/orthographic
- `ImageMode` — image mode: `ImageModeCamera` builds a projection from camera calibration
- `FollowMode` (`IRenderer.ts`): `"follow-pose"` (follows and rotates with the frame),
  `"follow-position"` (follows position only), `"follow-none"` (stationary)

## ImageMode (summary)

- `InterfaceMode = "3d" | "image"` (`types.ts`)
- `renderables/ImageMode/ImageMode.ts` displays the image, acts as the camera handler, and owns
  annotation overlays (`renderables/ImageMode/annotations/`)
- `ImageModeCamera`: projection from calibration; rotation `0 | 90 | 180 | 270`, flip H/V, pan/zoom
- Decoding, video, camera models and annotations: [panel-image](../panel-image/SKILL.md)

## GPU Picking (`Picker.ts`)

1. Normal render populates `WebGLRenderer.renderLists`
2. Picking pass renders into a `PIXEL_WIDTH = 31` × 31 offscreen `WebGLRenderTarget` around the cursor
3. Each object renders with a unique color (objectId → RGB)
4. `readPixels()` → decode color → identify the `Renderable`
5. `pickInstance()` resolves an `instanceIndex` for instanced geometry
6. Hover picking is throttled by `HOVER_PICK_THROTTLE_MS = 100` (`constants.ts`)

## Content Extensions

- **Markers** (`renderables/Markers.ts`, `TopicMarkers.ts`, `markers/`): `Marker`/`MarkerArray`;
  topic → namespace → `RenderableMarker` (Arrow, Cube, CubeList, Sphere, SphereList, Cylinder,
  LineList, LineStrip, Points, TextViewFacing, MeshResource, TriangleList); lifetime expiry,
  per-namespace visibility; renderables reused via `MarkerPool`
- **Scene entities** (`renderables/SceneEntities.ts` → `FoxgloveSceneEntities`, `TopicEntities.ts`,
  `primitives/`): `foxglove.SceneUpdate` add/delete (`SceneEntityDeletionType`: matching ID or all); primitives Arrows, Cubes,
  Cylinders, Lines, Models, Spheres, Texts, Triangles; reused via `PrimitivePool`
- **URDF** (`renderables/Urdfs.ts`): parses URDF XML into a link/visual hierarchy, animates joints
  from `JointState`, loads meshes through `ModelCache` (GLTF/STL/…); custom layers via URL or
  `package://` path
- **Labels**: `LabelPool` from `@lichtblick/three-text` (exposed as `renderer.labelPool`)

## Input System (`Input.ts`)

- `Input extends EventEmitter<InputEvents>`: `resize`, `click`, `mousedown`, `mousemove`,
  `mouseup`, `wheel`, `keydown`
- Mouse events carry normalized cursor coords plus world-space raycast coords
- Touch events are mapped to mouse equivalents for orbit control compatibility
- Canvas size tracked with a debounced `ResizeObserver`

## Settings System

- `SettingsManager` aggregates `SettingsTreeEntry[]` from each extension's `settingsNodes()`
- Each node carries a `handler`; extensions process actions in `handleSettingsAction`
- `LayerErrors` (`renderer.settings.errors`) shows per-path errors (e.g. missing transform)
- Topic-level settings: visibility, color override, `frameLocked` (point clouds, grids, scene entities)

## Instanced Rendering

For many identical objects (cube/sphere lists, primitives, axes):
```typescript
const mesh = new THREE.InstancedMesh(geometry, material, maxCount);
mesh.setMatrixAt(index, matrix);
mesh.instanceMatrix.needsUpdate = true;
```

- Single draw call for all instances (100 markers → 1 draw call)
- Prefer `DynamicInstancedMesh.ts` when the count varies
- `maxCount` determines GPU buffer allocation — avoid over-allocation

## Shader Considerations

- Custom materials extend `THREE.ShaderMaterial` or `THREE.RawShaderMaterial`
- Point size attenuation: points shrink with distance (`sizeAttenuation: true`)
- Color mapping: intensity → color lookup via uniform texture
- Vertex colors: per-point coloring via `vertexColors: true`
- `patches/three.patch` lets THREE cache shader programs by `vertexShaderKey` / `fragmentShaderKey`
  instead of full source; `Renderer.ts` defines these keys on `LabelMaterial` so label shaders
  are not recompiled per instance

## Performance Optimization Checklist

1. ✅ Use `DynamicBufferGeometry` — never `new BufferGeometry()` per frame
2. ✅ Set `needsUpdate = true` only on changed attributes
3. ✅ Use `InstancedMesh` / `DynamicInstancedMesh` for repeated geometries (>10 instances)
4. ✅ Dispose materials/geometries/textures on removal (prevents GPU memory leaks)
5. ✅ Frustum culling enabled (default in THREE.js)
6. ✅ Reuse module-level temporaries (e.g. `tempVec3`, `tempQuaternion`) in hot paths
7. ✅ Pool renderables: `MarkerPool`, `PrimitivePool`, `LabelPool`, `ObjectPool<Transform>`
8. ✅ Limit point count with `decayTime` and `filterQueue`
9. ✅ Offload raw-image decode to `WorkerImageDecoder` (Comlink)
10. ✅ Respect `DetailLevel` / `msaaSamples()` (`lod.ts`) for quality vs. cost
11. ❌ Never create new `THREE.Material` per frame
12. ❌ Never render when the scene hasn't changed — call `queueAnimationFrame()` instead
13. ❌ Never use `traverse()` in hot paths — cache node references

## Related Skills
- Image panel / ImageMode internals: [panel-image](../panel-image/SKILL.md)
- Worker/Comlink patterns (image decode offloading): [web-workers](../web-workers/SKILL.md)
- Profiling and GPU/CPU optimization: [performance](../performance/SKILL.md)
- Panel bridge (`renderState`, `pauseFrame`): [panel-extension-api](../panel-extension-api/SKILL.md)
