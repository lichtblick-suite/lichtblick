---
name: lichtblick-3d-rendering
description: "Use when building or debugging the 3D panel in the Lichtblick monorepo (`packages/suite-base/src/panels/ThreeDeeRender/`): `Renderer`, `SceneExtension` and `SceneExtensionConfig`, `Renderable`, `TransformTree`/`CoordinateFrame`, camera handling (`CameraStateSettings`, `ICameraHandler`), the GPU `Picker`, `Input`, `SettingsManager`, `DynamicBufferGeometry`, point clouds, markers, scene entities, URDF, the `ImageMode` entry point, or adding a new SceneExtension. Covers the THREE.js render loop, buffers, instancing, shaders and 3D performance."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# 3D panel rendering (ThreeDeeRender)

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The 3D panel (`ThreeDeeRender`) is the real-time 3D visualization engine of Lichtblick, built on THREE.js
(the repo pins a patched `three@0.156.1`). All code lives in `packages/suite-base/src/panels/ThreeDeeRender/`.
The Image panel is the same renderer running in image mode (see "ImageMode (Image panel entry)" below).

## Architecture

```text
ThreeDeeRender.tsx (React component, Extension API bridge)
    │
    ▼
Renderer (THREE.WebGLRenderer, scene management, event emitter)
    │
    ├── TransformTree (coordinate frame hierarchy with time interpolation)
    ├── SceneExtensions Map (pluggable content renderers)
    │   ├── PointClouds / LaserScans / VelodyneScans
    │   ├── Markers (ROS visualization_msgs)
    │   ├── SceneEntities (Foxglove SceneUpdate)
    │   ├── Images (projected in 3D space)
    │   ├── ImageMode (2D camera view with custom projection)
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
    ├── CameraStateSettings (OrbitControls, perspective/ortho camera)
    └── ModelCache (GLTF/mesh loading)
```

## Core components

| File | Role |
|------|------|
| `ThreeDeeRender.tsx` | React component, bridges Extension API `renderState` to `Renderer` |
| `Renderer.ts` | Owns WebGLRenderer, Scene, extension registry, render loop, TF processing |
| `IRenderer.ts` | Interface + event types (`RendererEvents`) for the renderer |
| `SceneExtension.ts` | Base class for all 3D content plugins |
| `SceneExtensionConfig.ts` | Extension registry, `DEFAULT_SCENE_EXTENSION_CONFIG` |
| `Renderable.ts` | Base THREE.Object3D with `BaseUserData` (frameId, pose, settings) |
| `DynamicBufferGeometry.ts` | GPU buffer management for variable-size data |
| `Input.ts` | Mouse/touch/keyboard → normalized events (click, mousemove, wheel) |
| `Picker.ts` | GPU color-based object picking (renders object IDs to offscreen RT) |
| `SettingsManager.ts` | Builds settings tree from all extensions |
| `camera.ts` | `CameraState` type + `DEFAULT_CAMERA_STATE` |
| `settings.ts` | Shared settings types (`BaseSettings`, `CustomLayerSettings`) |
| `types.ts` | `InterfaceMode` and shared panel types |
| `constants.ts` | Shared constants such as `HOVER_PICK_THROTTLE_MS` |
| `lod.ts` | `DetailLevel` and `msaaSamples()` |

## Renderer

The central orchestrator (`Renderer extends EventEmitter<RendererEvents>`):

- Owns `THREE.WebGLRenderer`, `THREE.Scene`, lighting
- Maintains `sceneExtensions: Map<string, SceneExtension>` — all content plugins
- Processes TF messages → builds `TransformTree`
- Emits events: `startFrame`, `endFrame`, `cameraMove`, `renderablesClicked`, `selectedRenderable`,
  `transformTreeUpdated`, `settingsTreeChange`, `configChange`
- Manages subscriptions via `schemaSubscriptions` and `topicSubscriptions` maps

### WebGL setup

```typescript
// Renderer.ts constructor (excerpt)
this.gl = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
if (!this.gl.capabilities.isWebGL2) {
  throw new Error("WebGL2 is not supported");
}
this.gl.setPixelRatio(window.devicePixelRatio);
// outputColorSpace is left at the THREE.js default (THREE.SRGBColorSpace)
```

- WebGL2 is required; textures that carry linear data (the custom image shader, occupancy grids) set
  `THREE.LinearSRGBColorSpace` explicitly.

### Render loop

- Driven by `requestAnimationFrame`: `queueAnimationFrame()` keeps at most one pending frame, so
  nothing is rendered unless a frame was requested
- Per frame: drain the subscription queues (`filterQueue`, then each `handler`) → update the fixed
  frame → `startFrame` event → every extension's `startFrame()` (applies TF via `updatePose()`) →
  render → selection pass → `endFrame` event
- No double-buffering needed (WebGL handles swap)

## SceneExtension pattern

Every 3D content type extends `SceneExtension<TRenderable>`:

```typescript
class SceneExtension<TRenderable extends Renderable = Renderable> extends THREE.Object3D {
  readonly extensionId: string; // e.g. "foxglove.Markers"
  protected readonly renderer: IRenderer;
  readonly renderables: Map<string, TRenderable>;

  // Override these:
  getSubscriptions(): readonly AnyRendererSubscription[]; // Declare topic/schema subscriptions
  settingsNodes(): SettingsTreeEntry[];                   // Contribute to settings tree
  startFrame(currentTime: bigint, renderFrameId: AnyFrameId, fixedFrameId: AnyFrameId): void;
  dispose(): void;                                        // Cleanup GPU resources
}
```

### Subscription types

```typescript
type AnyRendererSubscription =
  | { type: "schema"; schemaNames: Set<string>; subscription: RendererSubscription }
  | { type: "topic"; topicName: string; subscription: RendererSubscription };

type RendererSubscription<T = unknown> = {
  handler: (messageEvent: MessageEvent<T>) => void; // called for each matching message
  preload?: boolean;                                // best-effort preload of the full topic history
  shouldSubscribe?: (topic: string) => boolean;     // default: only while the topic is visible
  queue?: MessageEvent<T>[];                        // messages received since the last frame
  filterQueue?: (queue: MessageEvent<T>[]) => MessageEvent<T>[]; // e.g. onlyLastByTopicMessage
};
```

### Lifecycle

1. Extension registered in `SceneExtensionConfig` → instantiated by `Renderer`
2. `getSubscriptions()` called → renderer subscribes to topics/schemas
3. Messages arrive → handler processes + creates/updates `Renderable` instances
4. Each frame: `startFrame()` → `updatePose()` for all renderables (applies TF)
5. Panel unmount → `dispose()` cleans GPU resources

## TransformTree

Maintains the coordinate frame hierarchy with interpolation
(`packages/suite-base/src/panels/ThreeDeeRender/transforms/TransformTree.ts`):

```typescript
class TransformTree {
  constructor(transformPool: ObjectPool<Transform>, maxStorageTime?: Duration, maxCapacityPerFrame?: number);
  addTransform(frameId: string, parentFrameId: string, time: Time, transform: Transform): AddTransformResult;
  apply(/* 8 arguments, see below */): Pose | undefined;
}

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

- `apply` writes into the provided `output` Pose and returns it (or `undefined` if a frame is missing)
- `CoordinateFrame` (`transforms/CoordinateFrame.ts`): stores the history of transforms (max 10,000 per frame,
  `DEFAULT_MAX_CAPACITY_PER_FRAME = 10_000`); when full, the oldest quarter (`MAX_CAPACITY_EVICT_PORTION = 0.25`)
  is evicted, and lookups older than the history use the oldest stored transform
- Time interpolation between stored transforms for smooth visualization; `maxDelta` caps extrapolation from stale data
- Cycle detection on frame insertion: `addTransform` returns `AddTransformResult.CYCLE_DETECTED` and ignores the
  transform. Each frame has exactly one parent — a transform with a different parent re-parents the frame
- `ObjectPool<Transform>` to avoid allocation during frame updates; a `Transform` holds the translation and rotation
- REP-105 default frames: `base_link`, `odom`, `map`, `earth` — `getDefaultFollowFrameId()` prefers
  them, otherwise the root frame with the most children
- ROS mode: strips leading `/` from frame IDs (`renderer.normalizeFrameId()`)

Example of a valid tree (static and dynamic transforms share the same single-parent rule):

```text
map (fixed frame)
└── odom
    └── base_link
        ├── lidar_link
        ├── camera_link
        └── imu_link
```

## Camera system

### CameraState

```typescript
type CameraState = {
  distance: number;       // Distance from target
  perspective: boolean;   // Perspective vs orthographic
  phi: number;            // Vertical angle (degrees)
  thetaOffset: number;    // Horizontal angle (degrees)
  target: readonly [x, y, z];              // Look-at point
  targetOffset: readonly [x, y, z];
  targetOrientation: readonly [x, y, z, w];
  fovy: number;           // Field of view Y (degrees)
  near: number; far: number;
};
```

### ICameraHandler interface

```typescript
interface ICameraHandler extends SceneExtension {
  getActiveCamera(): PerspectiveCamera | OrthographicCamera;
  setCameraState(state: CameraState | undefined): void;
  getCameraState(): CameraState | undefined;
  handleResize(width: number, height: number, pixelRatio: number): void;
}
```

- `CameraStateSettings`: 3D mode camera with OrbitControls, follow modes
- `ImageModeCamera`: 2D camera mode with custom projection matrix from camera calibration

### Follow modes

`FollowMode` is `"follow-pose" | "follow-position" | "follow-none"`:

- **Pose** (`follow-pose`): camera follows and rotates with the follow frame
- **Position** (`follow-position`): camera follows frame position, no rotation
- **Fixed** (`follow-none`): camera stays stationary, frame moves underneath

## GPU picking (Picker)

Object selection via a color-encoded render pass:

1. Normal render populates `WebGLRenderer.renderLists`
2. Picking pass renders to a 31×31px offscreen `WebGLRenderTarget`
3. Each object renders with a unique color (objectId → RGB)
4. `readPixels()` at the cursor (via `readRenderTargetPixels()`) → decode color → identify `Renderable`
5. Supports instance picking (`pickInstance()`, for instanced geometry like point clouds)
6. Throttled at `HOVER_PICK_THROTTLE_MS` for hover detection

## ImageMode (Image panel entry)

Dual-mode panel: 3D scene OR 2D camera view, selected by `InterfaceMode` (`"3d"` | `"image"`). In
`"image"` mode the reserved `ImageMode` extension (`renderables/ImageMode/ImageMode.ts`) is the
camera handler (via `ImageModeCamera`) instead of `CameraStateSettings`, and extensions whose
`supportedInterfaceModes` is `["3d"]` (`Images`, `Cameras`, `PublishSettings`) are not loaded. Image
decoding, video, camera models, pan/zoom/rotation/flip and annotations are covered by the
`lichtblick-panel-image` skill.

## DynamicBufferGeometry

GPU-friendly buffer management for variable-size data
(`packages/suite-base/src/panels/ThreeDeeRender/DynamicBufferGeometry.ts`):

```typescript
class DynamicBufferGeometry extends THREE.BufferGeometry {
  constructor(usage: THREE.Usage = THREE.DynamicDrawUsage);
  createAttribute(name, arrayConstructor, itemSize, normalized?): THREE.BufferGeometry;
  // Attributes accessed via geometry.attributes[name]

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

### Growth behavior (important)

- `resize(itemCount)` always calls `setDrawRange(0, itemCount)` first
- If `itemCount <= itemCapacity`, it returns early — buffers are reused, only the draw range moves
- If `itemCount > itemCapacity`, each attribute is reallocated to **exactly** `itemCount * itemSize`
  (no `* 2` over-allocation, no copy of existing data)
- Capacity only ever grows; it is never shrunk below a previous high-water mark
- Attributes must be created with `createAttribute()` (it records the typed-array constructor);
  `resize()` throws for attributes added any other way
- Used by PointClouds, LaserScans and VelodyneScans (point buffers), the points and triangle-list markers
  (`RenderablePoints`, `RenderableTriangleList`), `RenderableTriangles` and the image
  `RenderablePointsAnnotation`; line markers use `LineSegments2` instead
- Call `resize()` before writing, then `needsUpdate = true` on attributes

## Point clouds and laser scans

- `pointExtensionUtils.ts`: shared code for PointClouds, LaserScans, VelodyneScans
- `PointsRenderable`: wraps a `THREE.Points` over a `DynamicBufferGeometry` + material
- `RenderObjectHistory`: manages decay (time-windowed point display)
- Color modes (`colorMode.ts`): flat, gradient, colormap (turbo/rainbow), RGB/RGBA packed fields
  (`rgb`, `rgba`, `rgba-fields`)
- Auto-selects color field on first message if none configured (`autoSelectColorSettings()`)

### Data flow

```text
Raw message (PointCloud2)
    │
    ▼
Decode fields (x, y, z, rgb, intensity)
    │
    ▼
Fill position buffer (Float32Array)
Fill color buffer (Uint8Array)
    │
    ▼
Upload to GPU (BufferAttribute.needsUpdate = true)
    │
    ▼
Render with THREE.Points (PointsRenderable)
```

### Decay history

- Configurable `decayTime` in seconds (default `0`: only the latest message is shown, updated in place)
- With `decayTime > 0`, every message becomes a `RenderObjectHistory` entry with its own renderable and
  geometry (`THREE.StaticDrawUsage`); `updateHistoryFromCurrentTime()` shifts entries whose
  `receiveTime` is older than `currentTime - decayTime` off the front and disposes them, always
  keeping the latest entry
- `updatePoses()` poses every entry at its own `messageTime`
- Decay does not slide a `drawRange` over a ring buffer — the cost grows with the number of live entries

### Point count

- Too many points → GPU bottleneck; the point extensions have no automatic point budget or downsampling
- `filterQueue` runs on the messages queued since the last frame: point clouds and laser scans keep
  only the latest message per topic unless `decayTime > 0`, in which case every queued message is
  processed

## Markers (ROS visualization_msgs)

- `Markers` extension handles `Marker` and `MarkerArray` messages
- Groups by topic → `TopicMarkers` → namespaces (`MarkersNamespace`) → individual `RenderableMarker`
  instances
- Marker types: Arrow, Cube, Sphere, Cylinder, LineList, LineStrip, Points, Text, Mesh, TriangleList
  (plus CubeList/SphereList, rendered with `DynamicInstancedMesh`)
- Lifetime-based expiry, namespace visibility, outline rendering
- `MarkerPool`: reuses marker renderables to reduce allocation

## Scene entities (Foxglove schemas)

- `FoxgloveSceneEntities` extension (`renderables/SceneEntities.ts`)
- Handles `foxglove.SceneUpdate` messages (add/remove entities)
- `TopicEntities` groups by topic and keeps, per entity ID, one primitive renderable per primitive
  type (`RenderableArrows`, `RenderableCubes`, `RenderableSpheres`, `RenderableCylinders`,
  `RenderableLines`, `RenderableTexts`, `RenderableTriangles`, `RenderableModels`)
- Primitives: Arrow, Cube, Sphere, Cylinder, Line, Text, TriangleList, Model
- `PrimitivePool`: object pooling for primitive renderables
- Deletion types (`SceneEntityDeletionType`): `MATCHING_ID` (entity ID) and `ALL`, both scoped to the
  topic's `TopicEntities`

## URDF robot model

- `Urdfs` extension: parses URDF XML → builds visual mesh hierarchy
- Joint state messages animate robot links
- Supports mesh resources (GLTF/STL/DAE via `ModelCache`)
- Custom layer: user adds URDF via URL or `package://` path

## Input system

`Input extends EventEmitter<InputEvents>`:

- Normalizes mouse/touch/keyboard → unified events
- Emits: `click`, `mousedown`, `mousemove`, `mouseup`, `wheel`, `keydown`, `resize`
- Converts screen coords → cursor coords (normalized) + world-space raycasting
- Touch events: maps to mouse equivalents for orbit control compatibility
- ResizeObserver (debounced) for canvas size changes

## Settings system

- `SettingsManager`: aggregates `SettingsTreeEntry[]` from all extensions
- Each extension overrides `settingsNodes()` to contribute its settings
- Settings action handling: extension provides `handler` on each node
- `LayerErrors`: per-extension error display in settings tree (e.g., "missing transform")
- Topic-level settings: visibility, color override, frame locking

## Instanced rendering

For many identical objects (markers, arrows):

```typescript
const mesh = new THREE.InstancedMesh(geometry, material, maxCount);
// Update per-instance transform
mesh.setMatrixAt(index, matrix);
mesh.instanceMatrix.needsUpdate = true;
```

- Single draw call for all instances
- Massively reduces draw call overhead (100→1 for 100 markers)
- `maxCount` determines GPU buffer allocation — avoid over-allocation
- In Lichtblick: `DynamicInstancedMesh` (`DynamicInstancedMesh.ts`) for marker cube/sphere lists,
  `THREE.InstancedMesh` in the scene-entity primitives (`RenderableCubes`, `RenderableSpheres`,
  `RenderableArrows`)

## Shader considerations

- Custom materials extend `THREE.ShaderMaterial` or `THREE.RawShaderMaterial`
- Point size attenuation: points shrink with distance (`sizeAttenuation: true`)
- Color mapping: the color field (e.g. intensity) is mapped to RGBA on the CPU by
  `getColorConverter()` (`colorMode.ts`, cached turbo lookup table) and written to the per-vertex
  `color` attribute (`Uint8Array`, normalized)
- Vertex colors: per-point coloring via `vertexColors: true` on material

## Performance

1. **Temp variables at module level**: `tempVec3`, `tempQuat`, `tempColor` — avoid allocations in the
   render loop; reuse temporary Vector3/Matrix4 instances (object pool pattern)
2. **DynamicBufferGeometry**: never `new BufferGeometry()` per frame and never recreate GPU buffers
   per frame; buffers are reused while the item count fits and grow to exactly the requested size
3. **Object pooling**: `MarkerPool`, `LabelPool`, `PrimitivePool`, `ObjectPool<Transform>`
4. **Frustum culling**: THREE.js built-in (enabled by default); `PointsRenderable` sets
   `frustumCulled = false` because it computes no bounding sphere
5. **Instancing**: use `InstancedMesh` for repeated geometries (>10 instances)
6. **Shader key caching**: patched THREE.js (`patches/three.patch`) caches `LabelMaterial` shaders by
   key instead of full source (`vertexShaderKey`/`fragmentShaderKey` set in `Renderer.ts`); point
   materials use `customProgramCacheKey`
7. **Picker throttle**: hover picking throttled to `HOVER_PICK_THROTTLE_MS`
8. **Memoization**: ThreeDeeRender itself uses none — `memoizeWeak` block filtering lives in
   `PanelAPI/useBlocksSubscriptions.ts`, and there is no `lodash` memoize for 3D settings
9. **LOD (Level of Detail)**: the `DetailLevel` enum (Low/Medium/High) selects geometry subdivisions
   (arrows and cylinders use 12/20/32); `msaaSamples()` returns the GPU's maximum MSAA sample count
10. **Worker image decoding**: `WorkerImageDecoder` offloads raw image → ImageData to background
    thread via Comlink
11. **Point count**: keep `decayTime` short — every decay entry is a full point buffer

Do and don't:

- ✅ Set `needsUpdate = true` only on changed attributes
- ✅ Dispose materials/geometries on removal (prevents GPU memory leak)
- ❌ Never create new `THREE.Material` per frame
- ❌ Never call `renderer.render()` if scene hasn't changed
- ❌ Never use `traverse()` in hot path — cache node references

## Creating a new SceneExtension

1. Create `renderables/MyExtension.ts` extending `SceneExtension<MyRenderable>`
2. Implement `getSubscriptions()` with schema/topic handlers
3. In handler: normalize message → create/update `Renderable` → add to `this.renderables`
4. Implement `settingsNodes()` for settings tree entries
5. Register in `SceneExtensionConfig.ts` (`extensionsById` map); set `supportedInterfaceModes`
   (e.g. `["3d"]`) if the extension must not load in image mode
6. Override `startFrame()` if custom per-frame logic needed (call `super.startFrame()` for pose updates)
7. Override `dispose()` for GPU resource cleanup

## Key files

- `packages/suite-base/src/panels/ThreeDeeRender/ThreeDeeRender.tsx`
- `packages/suite-base/src/panels/ThreeDeeRender/Renderer.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/IRenderer.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/SceneExtension.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/SceneExtensionConfig.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/Renderable.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/DynamicBufferGeometry.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/transforms/TransformTree.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/transforms/CoordinateFrame.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/Input.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/Picker.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/camera.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/SettingsManager.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/CameraStateSettings.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/ImageMode/ImageMode.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/PointClouds.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/pointExtensionUtils.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/Markers.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/SceneEntities.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/Urdfs.ts`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/Images/WorkerImageDecoder.ts`

## Common pitfalls

- Do not assume geometric/amortized doubling in `DynamicBufferGeometry`. Repeatedly increasing the count
  by small increments reallocates every time, so callers that know a target size should resize to it once.
- `TransformTree.apply()` takes the destination `frameId` before the optional `rootFrameId` and the
  `srcFrameId`, followed by two times (`dstTime`, `srcTime`) and the optional `maxDelta`.
- A transform that would close a loop in the TF tree is rejected (`CYCLE_DETECTED`), not stored.
- Point-cloud decay allocates one renderable and geometry per message: long `decayTime` values on
  high-rate topics multiply GPU memory.
- Renderables read `frame_id` through `renderer.normalizeFrameId()` so ROS frame IDs with a leading
  `/` match the TF tree; new extensions should do the same.

## Related skills

- `lichtblick-panel-image` — Image panel / ImageMode: image and video decoding, camera models, annotations
- `lichtblick-web-workers` — Worker/Comlink patterns for image decode offloading (`WorkerImageDecoder`)
- `lichtblick-performance` — performance rules, profiling and GPU/CPU optimization
- `lichtblick-panel-extension-api` — the panel Extension API that `ThreeDeeRender.tsx` bridges to `Renderer`
