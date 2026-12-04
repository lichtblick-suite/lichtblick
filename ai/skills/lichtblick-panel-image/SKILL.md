---
name: lichtblick-panel-image
description: "Use when working on the Image panel in the Lichtblick monorepo (`packages/suite-base/src/panels/Image/`, `ThreeDeeRender/renderables/ImageMode/` and `ThreeDeeRender/renderables/Images/`): `ImageMode` and `ImageModeCamera`, `ImageRenderable`, `WorkerImageDecoder`, `decodeImage.ts`, compressed image and H.264/H.265 video decoding with `VideoPlayer` and WebCodecs, camera models (`PinholeCameraModel`, `registerCameraModel`), `CameraInfo` calibration, rotation/flip and image annotation overlays."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Image panel (ImageMode)

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

The Image panel is **not** a separate panel implementation — it is a specialized mode of the 3D panel
(`ThreeDeeRender`) that uses the 3D renderer with a 2D camera projection.
`packages/suite-base/src/panels/Image/index.tsx` only re-exports `ImagePanel`, which `ThreeDeeRender/index.tsx`
defines as the 3D panel with `interfaceMode` set to `"image"`. Unless noted otherwise, paths below are relative
to `packages/suite-base/src/panels/ThreeDeeRender/`.

## Architecture

```text
ImagePanel (re-export wrapper, panels/Image/)
    │
    ▼
ThreeDeeRender (Renderer.ts)
    │
    ▼
ImageMode SceneExtension (camera handler in image mode)
    │
    ├── ImageRenderable (routes each image message by type)
    │   ├── WorkerImageDecoder (raw images — in a Worker, via Comlink)
    │   ├── createImageBitmap() (compressed JPEG/PNG/… — browser decode)
    │   └── VideoPlayer + H.264/H.265 NALU parsers (video — main thread, WebCodecs API)
    ├── Camera-model projection (pinhole, or extension-provided models such as fisheye)
    └── Annotation overlays (bounding boxes, points, segments, text)
```

## ImageMode in the renderer

- Dual-mode panel: 3D scene OR 2D camera view — `InterfaceMode` is `"3d"` | `"image"` (`types.ts`)
- In `"image"` mode the reserved `ImageMode` extension (`renderables/ImageMode/ImageMode.ts`, created through
  `DEFAULT_SCENE_EXTENSION_CONFIG.reserved.imageMode`) implements `ICameraHandler` and replaces
  `CameraStateSettings`; 3D-only extensions (`Images`, `Cameras`, `PublishSettings`) are not loaded
- `ImageMode` extension: handles image display, camera calibration overlay
- `ImageModeCamera`: custom perspective projection from calibration intrinsics
- Supports pan/zoom, rotation (0°/90°/180°/270°), flip H/V — `ImageModeConfig` fields `rotation`,
  `flipHorizontal`, `flipVertical`
- Annotations overlaid in image space
- Without a `calibrationTopic`, `enableImageOnlySubscriptionMode()` clears the transforms and keeps only the
  `ImageMode` subscriptions, so no 3D content is rendered from insufficient camera info

## Core components

| File | Role |
|------|------|
| `renderables/ImageMode/ImageMode.ts` | SceneExtension for image display; camera handler in image mode |
| `renderables/ImageMode/ImageModeCamera.ts` | 2D camera: projection from calibration, rotation, flips |
| `renderables/ImageMode/annotations/` | Overlay rendering (boxes, points, text) |
| `renderables/Images/ImageRenderable.ts` | Owns decoding (and the `VideoPlayer`); routes video vs still image messages |
| `renderables/Images/decodeImage.ts` | Decode helpers for compressed images, raw images and video frames |
| `renderables/Images/WorkerImageDecoder.ts` | Worker-based raw image decoding (Comlink) |
| `renderables/Images/WorkerImageDecoder.worker.ts` | Worker-side decode implementation |

## Image decoding pipeline (still images)

1. Image message arrives (compressed JPEG/PNG or raw bytes); `ImageRenderable.decodeImage()` routes it
2. Compressed images (a `format` that is not a video codec): `decodeCompressedImageToBitmap()` wraps the bytes
   in a `Blob` of type `image/<format>` and calls `createImageBitmap()` — they do not go through the Worker
3. Raw images: sent to `WorkerImageDecoder` via Comlink (off the main thread). The input is copied to the
   Worker, `decodeRawImage()` converts the encoding (RGB/BGR, mono8/mono16, Bayer, YUV, float) into
   `ImageData`, and the result is transferred back
4. Decoded to an `ImageBitmap` (compressed) or a raw pixel buffer (`ImageData`)
5. Applied as a THREE.js texture on a plane geometry
6. The camera model determines UV mapping (handles distortion)

## Video decoding (compressed video)

Video frames arrive as `foxglove.CompressedVideo` messages, e.g. with `format: "h264"`.
`@lichtblick/den/video` has first-class parsers for H.264 and H.265: `canonicalVideoCodec()` maps `format` to
`VideoCodec.H264` (`"h264"`) or `VideoCodec.H265` (prefixes in `H265_CODEC_FORMAT_STRINGS`: `h265`, `hevc`,
`hvc1`, `hev1`). Any other `format` is handed to `decodeCompressedImageToBitmap()` as a still image, so other
WebCodecs codecs are not decoded as video.

**Supported message types:** `foxglove.CompressedVideo`, `sensor_msgs/CompressedImage` (when `format` is
`"h264"` or an H.265 format) — the codec is derived from `format`, not from the schema.

**Key difference from still images:** video frames are decoded on the **main thread** via the W3C
`VideoDecoder` Web API — they do NOT go through `WorkerImageDecoder` (which handles only raw/uncompressed
images).

### Decoding pipeline

```text
foxglove.CompressedVideo (format: "h264" or an H.265 format)
    │
    ▼
canonicalVideoCodec(format) → VideoCodec.H264 | VideoCodec.H265
    │
    ▼
prepareVideoFrame() → frame type + decoder config
    ├── H.264: H264.IsKeyframe(data)          [NALU IDR scan]
    │          H264.ParseDecoderConfig(data)  [SPS extraction, keyframes only]
    └── H.265: H265.InspectFrame(data)        [keyframe, B-frame detection]
    │
    ▼ (VideoPlayer initialized from the first keyframe's config)
VideoPlayer.decode(data, timestampMicros, "key"|"delta")
    │
    ▼
Browser VideoDecoder → VideoFrame
    │
    ▼
decodeCompressedVideoToBitmap(): createImageBitmap(videoFrame) → ImageBitmap → THREE.js texture
```

### Key files

| File | Role |
|------|------|
| `renderables/Images/decodeImage.ts` | `isCompressedVideoKeyframe()` (wraps `isVideoKeyframe()`), `getVideoDecoderConfig()`, `prepareVideoFrame()`, `decodeCompressedVideoToBitmap()` |
| `packages/den/video/codec.ts` | `VideoCodec`, `canonicalVideoCodec()`, `isVideoKeyframe()` — shared with the player-side seek backfill |
| `packages/den/video/VideoPlayer.ts` | Wraps `VideoDecoder` with mutex, frame buffering, event emitters |
| `packages/den/video/h264/H264.ts` | NALU parsing: keyframe detection, SPS extraction, Annex B support |
| `packages/den/video/h264/SPS.ts` | SPS parser — extracts coded dimensions and aspect ratio |
| `packages/den/video/h265/H265.ts` | H.265 parsing: keyframes, decoder config, `InspectFrame()` |
| `renderables/Images/ImageRenderable.ts` | Owns the `VideoPlayer` instance; routes video vs still image messages |

### H.264 implementation details

- Supports Annex B bitstream format (3- and 4-byte start codes)
- Keyframes identified by IDR NALU (type 5)
- Decoder config derived from SPS NALU — codec string, coded width/height, display aspect ratio
- `VideoPlayer` must be initialized from a keyframe; delta frames before first keyframe are skipped
- Only one `VideoPlayer` instance per `ImageRenderable` — no parallel decode streams
- `VideoPlayer.IsSupported()` gates the video path; without WebCodecs the renderable fails with
  `WebCodecs VideoDecoder is not available in this browser`

### H.265 differences

- B frames are not supported (`PreparedVideoFrameStatus.UnsupportedBFrame`; the last bitmap stays on screen)
- `videoCodecNeedsKeyframeReplay()` is true only for H.265: the renderable serializes submission through its
  decode queue, while H.264 frames decode in parallel

## Camera models

- **Pinhole** — standard perspective projection: `PinholeCameraModel` (`packages/den/image/PinholeCameraModel.ts`)
  is the only built-in model; it supports the `plumb_bob` and `rational_polynomial` distortion models (an
  empty `distortion_model` means no distortion) and throws for any other model name
- **Custom** — extensions register additional camera models with `registerCameraModel({ name, modelBuilder })`;
  they are collected in the extension catalog as `installedCameraModels` and passed to `ImageMode` as
  `customCameraModels`
- **Fisheye** — there is no built-in fisheye model: equidistant / equisolid / stereographic projections need
  a custom camera model registered by an extension
- `selectCameraModel()` (`packages/den/image/selectCameraModel.ts`) picks the model by
  `CameraInfo.distortion_model`: a registered custom model wins, otherwise `PinholeCameraModel`

`CameraInfo` intrinsics map pixels to 3D rays correctly (`ICameraModel.projectPixelTo3dRay()` and
`projectPixelTo3dPlane()`).

## Annotations

Overlaid on the image plane as THREE.js objects in screen space (`renderables/ImageMode/annotations/`):

- Bounding boxes (2D rectangles with labels)
- Point annotations
- Text overlays
- Sources: `foxglove.ImageAnnotations` and ROS `ImageMarker`/`ImageMarkerArray` (plus legacy
  `ImageMarkerArray` schemas), normalized by `normalizeAnnotations.ts` into `CircleAnnotation`,
  `PointsAnnotation` (styles `points`, `polygon`, `line_strip`, `line_list`) and `TextAnnotation`
  (`annotations/types.ts`)

## Performance considerations

1. **Worker decoding**: raw-image conversion is CPU-heavy → always in the `WorkerImageDecoder` Worker.
   JPEG/PNG decompression is delegated to the browser through the asynchronous `createImageBitmap()`
2. **Texture upload**: `ImageBitmap` enables GPU-side decode path in supported browsers
3. **Resolution**: Large images (4K+) can strain GPU memory — consider downscaling (the decode helpers accept
   a `resizeWidth`)
4. **Frame skip**: At high frame rates, skip decode if previous frame not yet displayed. Without
   `synchronize`, the `ImageMode` queue filter keeps only the newest image per frame and
   `filterCompressedVideoQueue()` keeps the newest video frame (or the active GOP for H.265); raw-image
   decodes run in parallel and late results are dropped by sequence number

## Key files

- `packages/suite-base/src/panels/ThreeDeeRender/renderables/ImageMode/`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/Images/`
- `packages/suite-base/src/panels/ThreeDeeRender/renderables/Images/WorkerImageDecoder.ts`
- `packages/suite-base/src/panels/Image/` (re-export wrapper)
- `packages/den/video/` (codecs, `VideoPlayer`)
- `packages/den/image/` (`PinholeCameraModel`, `selectCameraModel`, raw decodings)

## Common pitfalls

- `ImageMode` and its `annotations/` live in `renderables/ImageMode/`; `renderables/Images/` holds the decoding
  code (`ImageRenderable`, `decodeImage.ts`, `WorkerImageDecoder`).
- `WorkerImageDecoder` only handles raw images — compressed images and video never reach it.
- Unknown `distortion_model` values fall back to `PinholeCameraModel`, which throws; they need a registered
  custom camera model.

## Related skills

- `lichtblick-3d-rendering` — THREE.js fundamentals, `Renderer`/SceneExtension and ImageMode rendering internals
- `lichtblick-web-workers` — Worker/Comlink patterns for image decode offloading
- `lichtblick-performance` — image decode and render performance profiling
- `lichtblick-extensions-internals` — extension catalog and `registerCameraModel` contributions
