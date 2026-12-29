---
name: "panel-image"
description: "Image panel = ThreeDeeRender in image mode: ImageMode SceneExtension, ImageRenderable decode routing, raw-image WorkerImageDecoder, compressed images, H.264/H.265 WebCodecs video decoding and seek/GOP handling, camera models (pinhole + extension-provided), calibration and image annotations. Use when debugging image display, video decoding, camera calibration or annotation overlays, or when editing packages/suite-base/src/panels/Image/**, ThreeDeeRender/renderables/ImageMode/**, ThreeDeeRender/renderables/Images/**, packages/den/video/** or packages/den/image/**."
---

# Panel Image Skill

The Image panel is **not** a separate panel — `packages/suite-base/src/panels/Image/index.tsx` just
re-exports `ImagePanel` from `../ThreeDeeRender`. It is the 3D renderer running with
`InterfaceMode = "image"` and a 2D camera projection. For renderer, SceneExtension, render-loop and
picking internals see [3d-rendering](../3d-rendering/SKILL.md).

Paths below are relative to `packages/suite-base/src/panels/ThreeDeeRender/` unless absolute.

## Architecture

```
ImagePanel (re-export, panels/Image/index.tsx)
    │
    ▼
ThreeDeeRender (Renderer.ts, interfaceMode "image")
    │
    ▼
ImageMode SceneExtension (renderables/ImageMode/ImageMode.ts — also the ICameraHandler)
    │
    ├── MessageHandler (image + calibration + annotations state, optional synchronization)
    ├── ImageModeCamera (projection from calibration; rotation / flip / pan / zoom)
    ├── ImageRenderable (renderables/Images/ImageRenderable.ts — decode routing + texture/geometry)
    │     ├── raw images       → WorkerImageDecoder (Worker, Comlink) → ImageData
    │     ├── compressed images → createImageBitmap (main thread)       → ImageBitmap
    │     └── compressed video  → VideoPlayer (WebCodecs, main thread)   → ImageBitmap
    └── ImageAnnotations (renderables/ImageMode/annotations/)
```

`renderables/Images.ts` is the sibling extension that draws images projected into the 3D scene;
it reuses `ImageRenderable` and the same decode paths.

## Core Files

| File | Role |
|------|------|
| `renderables/ImageMode/ImageMode.ts` | SceneExtension for image mode; subscriptions, settings, camera handler |
| `renderables/ImageMode/ImageModeCamera.ts` | Camera built from calibration; rotation `0/90/180/270`, flip H/V |
| `renderables/ImageMode/MessageHandler.ts` | Tracks latest image/calibration/annotations; `synchronize` mode; HUD "waiting for …" items |
| `renderables/ImageMode/constants.ts` | `ALL_SUPPORTED_IMAGE_SCHEMAS`, `SUPPORTED_RAW_IMAGE_SCHEMAS`, calibration schemas |
| `renderables/ImageMode/annotations/` | `ImageAnnotations`, `normalizeAnnotations`, renderable point/line/text annotations |
| `renderables/Images/ImageRenderable.ts` | Owns the `VideoPlayer`; routes video vs. still images; uploads texture; rebuilds geometry from the camera model |
| `renderables/Images/decodeImage.ts` | `decodeCompressedImageToBitmap`, `decodeRawImage`, `getVideoDecoderConfig`, `prepareVideoFrame`, `decodeCompressedVideoToBitmap` |
| `renderables/Images/WorkerImageDecoder.ts` / `.worker.ts` | Raw-image decode in a Worker |
| `renderables/Images/filterCompressedVideoQueue.ts` | Per-frame queue filter preserving the GOP for video |
| `packages/den/video/codec.ts` | `VideoCodec`, `canonicalVideoCodec`, `isVideoKeyframe`, replay/backfill predicates |
| `packages/den/video/VideoPlayer.ts` | Wraps WebCodecs `VideoDecoder` |
| `packages/den/video/h264/`, `packages/den/video/h265/` | NALU parsing: keyframes, SPS → decoder config |
| `packages/den/image/` | `PinholeCameraModel`, `selectCameraModel`, `CameraModelsMap` |
| `packages/suite-base/src/players/IterablePlayer/videoSeekBackfill.ts` | Player-side GOP backfill on seek |

## Supported Inputs

- Images: ROS `Image` / `CompressedImage`, `foxglove.RawImage` / `foxglove.CompressedImage`,
  `foxglove.CompressedVideo` (`COMPRESSED_VIDEO_DATATYPES`)
- Calibration: ROS `CameraInfo` and `foxglove.CameraCalibration`
- Annotations: `foxglove.ImageAnnotations`, ROS `ImageMarker` / `ImageMarkerArray`

## Image Decoding Pipeline

`ImageRenderable.setImage()` → `decodeImage()` picks one of three paths:

| Input | Path | Thread | Output |
|-------|------|--------|--------|
| Raw (`Image`, `RawImage`) | `WorkerImageDecoder.decode()` (input **copied** to the worker, result transferred back) | Worker | `ImageData` |
| Compressed still (JPEG/PNG/…) | `decodeCompressedImageToBitmap()` → `createImageBitmap(Blob)` | Main (browser-native decode) | `ImageBitmap` |
| Image whose `format` maps to a `VideoCodec` | `VideoPlayer` + `decodeCompressedVideoToBitmap()` | Main (WebCodecs) | `ImageBitmap` |

Then the result becomes a THREE.js texture; geometry is rebuilt from the camera model (handles
distortion). Raw images decode in parallel and late results are dropped via a sequence-number
guard; video frames go through a serial drain queue.

## Video Decoding (Compressed Video)

- Codecs: `canonicalVideoCodec(format)` → `VideoCodec.H264` for `"h264"`, `VideoCodec.H265` for
  formats starting with `h265`, `hevc`, `hvc1`, `hev1` (`H265_CODEC_FORMAT_STRINGS`). Anything
  else is not treated as video.
- Decoded on the **main thread** via the WebCodecs `VideoDecoder`; never through
  `WorkerImageDecoder`. If `VideoPlayer.IsSupported()` is false, an error is raised.

```
CompressedVideo
    │
    ▼
prepareVideoFrame()          H.264: IsKeyframe (IDR NALU) + SPS config on keyframes
    │                        H.265: InspectFrame → normalize bitstream, B-frames unsupported
    ▼
VideoPlayer.init(decoderConfig)   only from a keyframe (else "Waiting for keyframe")
    │
    ▼
VideoPlayer.decode(data, timestampMicros, "key" | "delta")
    │
    ▼
VideoFrame → createImageBitmap → ImageBitmap → texture
```

- Timestamps passed to the decoder are integer microseconds relative to the first frame.
- One `VideoPlayer` per `ImageRenderable`; a `format`/codec change resets codec state.
- All video frames are queued and drained serially (`#pendingVideoDecodeQueue`); bursts collapse to
  a single GPU upload, and pausing stops painting at the current frame.
- Backward seeks (timestamp jump beyond `VIDEO_TIMESTAMP_JITTER_NS`) drop queued pre-seek frames.
- Delta frames while waiting for a keyframe are either GOP-replayed (when available) or rendered as
  the last/empty frame. Duplicate exact-timestamp resubmissions are skipped.
- `filterCompressedVideoQueue` keeps the chain from the latest keyframe so the decoder can produce
  the newest frame; `videoSeekBackfill.ts` attaches the preceding GOP when a seek lands on a
  P-frame. H.265 additionally needs keyframe replay (`videoCodecNeedsKeyframeReplay`).
- Empty frames show the last bitmap (or black); H.265 B-frames are skipped.

## Camera Models

- `selectCameraModel(cameraInfo, cameraModels)` (`packages/den/image/selectCameraModel.ts`) looks up
  `cameraInfo.distortion_model` in the `CameraModelsMap`; falls back to `PinholeCameraModel`.
- Built-in `PinholeCameraModel` supports `plumb_bob` and `rational_polynomial` distortion.
- Other models (e.g. fisheye) come from extensions: `installedCameraModels`
  (`ExtensionCatalogProvider`) → `renderer.setCustomCameraModels()` /
  `ImageMode.setCustomCameraModels()`.

## Annotations

- Normalized by `annotations/normalizeAnnotations.ts` into `Annotation = CircleAnnotation |
  PointsAnnotation | TextAnnotation` (`annotations/types.ts`); points styles: `points`,
  `polygon`, `line_strip`, `line_list`
- Rendered as THREE.js objects in image space (`RenderablePointsAnnotation`,
  `RenderableLineAnnotation`, `RenderableTextAnnotation`), labels from `LabelPool`
- With `synchronize` enabled, `MessageHandler` only shows image + annotations with matching
  timestamps and shows a "waiting for sync" HUD item otherwise

## Performance Notes

- Raw-image conversion is CPU-heavy → always in `WorkerImageDecoder` (input copy is required since
  messages are shared with other panels)
- Compressed stills use `createImageBitmap`, which lets the browser decode off the JS path
- `resizeWidth` downsizes bitmaps at decode time; large images (4K+) strain GPU memory
- Per-frame `filterQueue`: still images keep only the newest message (ImageMode keeps all when
  `synchronize` is on; `Images.ts` uses `onlyLastByTopicMessage`); video keeps everything from the
  latest keyframe per topic (both H.264 and H.265 — the "HEVC only" comment in `ImageMode.ts` is
  stale versus `filterCompressedVideoQueue.ts`)
- Video bursts are coalesced to one texture upload per drain

## Related Skills
- Renderer, SceneExtension, TF, picking: [3d-rendering](../3d-rendering/SKILL.md)
- Worker/Comlink patterns: [web-workers](../web-workers/SKILL.md)
- Player-side seek/backfill: [player-internals](../player-internals/SKILL.md)
- Decode/render profiling: [performance](../performance/SKILL.md)
