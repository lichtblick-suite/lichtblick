// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import * as _ from "lodash-es";
import * as THREE from "three";
import { Writable } from "ts-essentials";

import { filterMap } from "@lichtblick/den/collection";
import { selectCameraModel } from "@lichtblick/den/image";
import { CameraModelsMap } from "@lichtblick/den/image/types";
import Logger from "@lichtblick/log";
import { toNanoSec } from "@lichtblick/rostime";
import {
  ICameraModel,
  Immutable,
  MessageEvent,
  SettingsTreeAction,
  SettingsTreeFields,
} from "@lichtblick/suite";
import { PanelContextMenuItem } from "@lichtblick/suite-base/components/PanelContextMenu";
import { DraggedMessagePath } from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import { Path } from "@lichtblick/suite-base/panels/ThreeDeeRender/LayerErrors";
import {
  COMPRESSED_VIDEO_DATATYPES,
  COMPRESSED_IMAGE_DATATYPES,
  RAW_IMAGE_DATATYPES,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/foxglove";
import {
  ALL_SUPPORTED_CALIBRATION_SCHEMAS,
  ALL_SUPPORTED_IMAGE_SCHEMAS,
  CALIBRATION_TOPIC_PATH,
  CALIBRATION_TOPIC_UNAVAILABLE,
  CAMERA_MODEL,
  DEFAULT_FOCAL_LENGTH,
  DEFAULT_IMAGE_CONFIG,
  IMAGE_MODE_HUD_GROUP_ID,
  IMAGE_TOPIC_DIFFERENT_FRAME,
  IMAGE_TOPIC_PATH,
  IMAGE_TOPIC_UNAVAILABLE,
  MAX_BRIGHTNESS,
  MAX_CONTRAST,
  MIN_BRIGHTNESS,
  MIN_CONTRAST,
  MISSING_CAMERA_INFO,
  NO_IMAGE_TOPICS_HUD_ITEM,
  REMOVE_IMAGE_TIMEOUT_MS,
  SUPPORTED_RAW_IMAGE_SCHEMAS,
  BOTH_TOPICS_DO_NOT_EXIST_HUD_ITEM_ID,
  IMAGE_TOPIC_DOES_NOT_EXIST_HUD_ITEM_ID,
  CALIBRATION_TOPIC_DOES_NOT_EXIST_HUD_ITEM_ID,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/ImageMode/constants";
import {
  ConfigWithDefaults,
  ImageModeEventMap,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/ImageMode/types";
import {
  IMAGE_RENDERABLE_DEFAULT_SETTINGS,
  ImageRenderable,
  ImageRenderableSettings,
  ImageUserData,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/Images/ImageRenderable";
import {
  AnyImage,
  CompressedVideo,
  getFrameIdFromImage,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/Images/ImageTypes";
import { filterCompressedVideoQueue } from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/Images/filterCompressedVideoQueue";
import {
  cameraInfosEqual,
  normalizeCameraInfo,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/projections";
import { t3D } from "@lichtblick/suite-base/panels/ThreeDeeRender/t3D";
import { makePose, AnyFrameId } from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms";
import { AppEvent } from "@lichtblick/suite-base/services/IAnalytics";
import { downloadFiles } from "@lichtblick/suite-base/util/download";
import { RenderStream } from "@lichtblick/suite-base/util/renderStreams";

import { ImageModeCamera } from "./ImageModeCamera";
import { IMessageHandler, MessageHandler, MessageRenderState } from "./MessageHandler";
import { ImageAnnotations } from "./annotations/ImageAnnotations";
import type {
  AnyRendererSubscription,
  IRenderer,
  ImageModeConfig,
  RendererConfig,
} from "../../IRenderer";
import { PartialMessageEvent, SceneExtension } from "../../SceneExtension";
import { SettingsTreeEntry } from "../../SettingsManager";
import {
  IMAGE_DATATYPES as ROS_IMAGE_DATATYPES,
  COMPRESSED_IMAGE_DATATYPES as ROS_COMPRESSED_IMAGE_DATATYPES,
  CameraInfo,
} from "../../ros";
import { streamIsConvertibleToSchema } from "../../streamIsConvertibleToSchema";
import { ICameraHandler } from "../ICameraHandler";
import { getTopicMatchPrefix, sortPrefixMatchesToFront } from "../Images/topicPrefixMatching";
import { colorModeSettingsFields } from "../colorMode";

const log = Logger.getLogger(__filename);

export class ImageMode
  extends SceneExtension<ImageRenderable, ImageModeEventMap>
  implements ICameraHandler
{
  public static extensionId = "foxglove.ImageMode";
  #camera: ImageModeCamera;
  #cameraModel:
    | {
        model: ICameraModel;
        info: CameraInfo;
      }
    | undefined;

  readonly #annotations: ImageAnnotations;

  protected imageRenderable: ImageRenderable | undefined;
  #removeImageTimeout: ReturnType<typeof setTimeout> | undefined;

  protected readonly messageHandler: IMessageHandler;

  protected readonly supportedImageSchemas = ALL_SUPPORTED_IMAGE_SCHEMAS;

  #dragStartPanOffset = new THREE.Vector2();
  #dragStartMouseCoords = new THREE.Vector2();
  #hasModifiedView = false;

  public customCameraModels: CameraModelsMap;

  public constructor(renderer: IRenderer, name: string = ImageMode.extensionId) {
    super(name, renderer);

    this.customCameraModels = renderer.customCameraModels;

    this.#camera = new ImageModeCamera();
    const canvasSize = renderer.input.canvasSize;

    const config = this.getImageModeSettings();

    this.#camera.setCanvasSize(canvasSize.width, canvasSize.height);
    this.#camera.setRotation(config.rotation);
    this.#camera.setFlipHorizontal(config.flipHorizontal);
    this.#camera.setFlipVertical(config.flipVertical);

    this.messageHandler = this.initMessageHandler(config);
    this.messageHandler.addListener(this.#updateFromMessageState);

    renderer.settings.errors.on("update", this.#handleErrorChange);
    renderer.settings.errors.on("clear", this.#handleErrorChange);
    renderer.settings.errors.on("remove", this.#handleErrorChange);
    this.#annotations = new ImageAnnotations({
      initialScale: this.#camera.getEffectiveScale(),
      initialCanvasWidth: canvasSize.width,
      initialCanvasHeight: canvasSize.height,
      initialPixelRatio: renderer.getPixelRatio(),
      streams: () => renderer.renderStreams,
      config: () => this.getImageModeSettings(),
      updateConfig: (updateHandler) => {
        renderer.updateConfig((draft) => {
          updateHandler(draft.imageMode);
        });
      },
      updateSettingsTree: () => {
        this.updateSettingsTree();
      },
      labelPool: renderer.labelPool,
      messageHandler: this.messageHandler,
      getMessageChannelId: (event) => renderer.getRenderStreamId(event),
      streamLabel: (channelId) => renderer.getStreamLabel(channelId),
      settingsEntry: (channelId, node) => renderer.streamSettingsEntry(channelId, node),
      settingsPath: (channelId) => renderer.getStreamSettingsPath(channelId),
      settingsPathInfo: (path) => renderer.parseStreamSettingsPath(path),
      setStreamVisibility: (channelId, { visible }) => {
        renderer.saveStreamSettingFromPath(
          [...renderer.getStreamSettingsPath(channelId), "visible"],
          visible,
        );
      },
      addSettingsError(path: Path, errorId: string, errorMessage: string) {
        renderer.settings.errors.add(path, errorId, errorMessage);
      },
      removeSettingsError(path: Path, errorId: string) {
        renderer.settings.errors.remove(path, errorId);
      },
    });
    this.add(this.#annotations);

    renderer.input.on("mousedown", (mouseDownCursorCoords) => {
      this.#camera.getPanOffset(this.#dragStartPanOffset);
      this.#dragStartMouseCoords.copy(mouseDownCursorCoords);

      renderer.input.trackDrag((mouseMoveCursorCoords) => {
        this.#camera.setPanOffset(
          mouseMoveCursorCoords
            .clone()
            .sub(this.#dragStartMouseCoords)
            .add(this.#dragStartPanOffset),
        );
        this.#hasModifiedView = true;
        this.dispatchEvent({ type: "hasModifiedViewChanged" });
        this.renderer.queueAnimationFrame();
      });
    });

    renderer.input.on("wheel", (cursorCoords, _worldSpaceCursorCoords, event) => {
      this.#camera.updateZoomFromWheel(
        // Clamp wheel deltas which can vary wildly across different operating systems, browsers, and input devices.
        1 - 0.01 * THREE.MathUtils.clamp(event.deltaY, -30, 30),
        cursorCoords,
      );
      this.#updateAnnotationsScale();
      this.#hasModifiedView = true;
      this.dispatchEvent({ type: "hasModifiedViewChanged" });
      this.renderer.queueAnimationFrame();
    });

    this.renderer.on("topicsChanged", this.#handleTopicsChanged);
    this.#handleTopicsChanged();
  }

  protected initMessageHandler(config: Immutable<ConfigWithDefaults>): IMessageHandler {
    return new MessageHandler(config, this.hud, (event) => this.renderer.getRenderStreamId(event));
  }

  public hasModifiedView(): boolean {
    return this.#hasModifiedView;
  }

  public resetViewModifications(): void {
    this.#hasModifiedView = false;
    this.#camera.resetModifications();
    this.#updateAnnotationsScale();
    this.dispatchEvent({ type: "hasModifiedViewChanged" });
  }

  public override getSubscriptions(): readonly AnyRendererSubscription[] {
    const subscriptions: AnyRendererSubscription[] = [
      {
        type: "schema",
        schemaNames: ALL_SUPPORTED_CALIBRATION_SCHEMAS,
        subscription: {
          handler: this.messageHandler.handleCameraInfo,
          shouldSubscribe: this.#shouldSubscribeToCameraChannel,
        },
      },
      {
        type: "schema",
        schemaNames: ROS_IMAGE_DATATYPES,
        subscription: {
          handler: this.messageHandler.handleRosRawImage,
          shouldSubscribe: this.imageShouldSubscribe,
          filterQueue: this.#filterMessageQueue.bind(this),
        },
      },
      {
        type: "schema",
        schemaNames: ROS_COMPRESSED_IMAGE_DATATYPES,
        subscription: {
          handler: this.messageHandler.handleRosCompressedImage,
          shouldSubscribe: this.imageShouldSubscribe,
          filterQueue: this.#filterMessageQueue.bind(this),
        },
      },
      {
        type: "schema",
        schemaNames: RAW_IMAGE_DATATYPES,
        subscription: {
          handler: this.messageHandler.handleRawImage,
          shouldSubscribe: this.imageShouldSubscribe,
          filterQueue: this.#filterMessageQueue.bind(this),
        },
      },
      {
        type: "schema",
        schemaNames: COMPRESSED_IMAGE_DATATYPES,
        subscription: {
          handler: this.messageHandler.handleCompressedImage,
          shouldSubscribe: this.imageShouldSubscribe,
          filterQueue: this.#filterMessageQueue.bind(this),
        },
      },
      {
        type: "schema",
        schemaNames: COMPRESSED_VIDEO_DATATYPES,
        subscription: {
          handler: this.messageHandler.handleCompressedVideo,
          shouldSubscribe: this.imageShouldSubscribe,
          filterQueue: this.#filterCompressedVideoMessageQueue.bind(this),
        },
      },
    ];
    return subscriptions.concat(this.#annotations.getSubscriptions());
  }

  #filterMessageQueue<T>(msgs: MessageEvent<T>[]): MessageEvent<T>[] {
    // only take multiple images in if synchronization is enabled
    if (!this.getImageModeSettings().synchronize) {
      return msgs.slice(msgs.length - 1);
    }
    return msgs;
  }

  /**
   * Compressed video filter: same shape as `#filterMessageQueue` but aware that HEVC P-frames
   * cannot be dropped without losing decodability. When synchronization is on we keep every
   * message (sync needs the full timeline); when it is off we delegate to
   * {@link filterCompressedVideoQueue}, which trims to the latest frame for non-HEVC topics and
   * to the active GOP for HEVC topics.
   */
  #filterCompressedVideoMessageQueue(
    msgs: MessageEvent<CompressedVideo>[],
  ): MessageEvent<CompressedVideo>[] {
    if (this.getImageModeSettings().synchronize) {
      return msgs;
    }
    return filterCompressedVideoQueue(msgs);
  }

  public override dispose(): void {
    this.renderer.settings.errors.off("update", this.#handleErrorChange);
    this.renderer.settings.errors.off("clear", this.#handleErrorChange);
    this.renderer.settings.errors.off("remove", this.#handleErrorChange);
    this.renderer.off("topicsChanged", this.#handleTopicsChanged);
    this.#annotations.dispose();
    this.imageRenderable?.dispose();
    super.dispose();
  }

  public override startFrame(
    currentTime: bigint,
    renderFrameId: AnyFrameId,
    fixedFrameId: AnyFrameId,
  ): void {
    // All setImage() calls for this frame have been made by the time startFrame() fires (they
    // happen inside #handleSubscriptionQueues(), which runs before startFrame()). Flushing here
    // means the full GOP batch is already in the queue, so skipRender correctly suppresses every
    // intermediate frame and only the last one triggers a GPU upload.
    this.imageRenderable?.flushPendingDecodes();
    super.startFrame(currentTime, renderFrameId, fixedFrameId);
  }

  public override async settleVideoDecodes(): Promise<void> {
    await this.imageRenderable?.settleVideoDecodes();
  }

  public override removeAllRenderables(): void {
    // To avoid flickering while seeking or changing subscriptions, we avoid clearing the
    // ImageRenderable for a short timeout. When a new image message arrives, we cancel the timeout,
    // so the old image will continue displaying until the new one has been decoded.
    this.imageRenderable?.resetVideoForSeek();
    if (this.#removeImageTimeout == undefined) {
      this.#removeImageTimeout = setTimeout(() => {
        this.#removeImageTimeout = undefined;
        this.#removeImageRenderable();
        this.renderer.queueAnimationFrame();
      }, REMOVE_IMAGE_TIMEOUT_MS);
    }
    // fallback camera model shouldn't ever be stale so we don't need to clear it
    if (!this.#fallbackCameraModelActive()) {
      this.#clearCameraModel();
    }
    this.#annotations.removeAllRenderables();
    this.messageHandler.clear();
    super.removeAllRenderables();
  }

  #removeImageRenderable(): void {
    this.imageRenderable?.dispose();
    this.imageRenderable?.removeFromParent();
    this.imageRenderable = undefined;
  }

  /**
   * If no image topic is selected, automatically select the first available one from `renderer.renderStreams`.
   * Also auto-select a new calibration topic to match the new image topic.
   */
  #handleTopicsChanged = () => {
    this.#annotations.handleStreamsChanged(this.renderer.renderStreams);
    if (this.getImageModeSettings().imageTopic != undefined) {
      return;
    }

    const imageStream = this.renderer.renderStreams.find((stream) =>
      streamIsConvertibleToSchema(stream, this.supportedImageSchemas),
    );

    this.hud.displayIfTrue(imageStream == undefined, NO_IMAGE_TOPICS_HUD_ITEM);

    if (imageStream) {
      this.setImageStream(imageStream);
    }
  };

  /** Sets specified image topic on the config and updates calibration topic if a match is found.
   *  Does not check that image topic is different
   **/
  protected setImageStream(imageStream: RenderStream): void {
    const matchingCalibrationStream = this.#findMatchingCalibrationStream(imageStream.topic);
    // don't want renderables shared across streams to ensure clean state for the new selection
    this.#removeImageRenderable();

    this.renderer.updateConfig((draft) => {
      draft.imageMode.imageTopic = imageStream.channelId;
      if (matchingCalibrationStream != undefined) {
        if (draft.imageMode.calibrationTopic !== matchingCalibrationStream.channelId) {
          this.#clearCameraModel();
        }
        draft.imageMode.calibrationTopic = matchingCalibrationStream.channelId;
      }
    });
    if (matchingCalibrationStream) {
      this.renderer.disableImageOnlySubscriptionMode();
    }
  }

  /** Choose a calibration topic that best matches the real image topic name. */
  #findMatchingCalibrationStream(channelId: string): RenderStream | undefined {
    const prefix = getTopicMatchPrefix(channelId);
    if (prefix == undefined) {
      return undefined;
    }
    return this.renderer.renderStreams.find(
      (stream) =>
        streamIsConvertibleToSchema(stream, ALL_SUPPORTED_CALIBRATION_SCHEMAS) &&
        stream.topic.startsWith(prefix),
    );
  }

  public override settingsNodes(): SettingsTreeEntry[] {
    const handler = this.handleSettingsAction;

    const settings = this.getImageModeSettings();

    const {
      imageTopic: imageChannelId,
      calibrationTopic: calibrationChannelId,
      synchronize,
      flipHorizontal,
      flipVertical,
      rotation,
      brightness,
      contrast,
    } = settings;

    const imageOptions = filterMap(this.renderer.renderStreams, (stream) => {
      if (!streamIsConvertibleToSchema(stream, this.supportedImageSchemas)) {
        return;
      }
      return { label: this.renderer.getStreamLabel(stream.channelId), value: stream.channelId };
    });

    const calibrationOptions: { label: string; value: string | undefined }[] = filterMap(
      this.renderer.renderStreams,
      (stream) => {
        if (!streamIsConvertibleToSchema(stream, ALL_SUPPORTED_CALIBRATION_SCHEMAS)) {
          return;
        }
        return { label: this.renderer.getStreamLabel(stream.channelId), value: stream.channelId };
      },
    );

    // Sort calibration topics with prefixes matching the image topic to the top.
    if (imageChannelId) {
      sortPrefixMatchesToFront(
        calibrationOptions,
        this.renderer.getStreamTopicName(imageChannelId),
        (option) => option.label,
      );
    }

    // add unselected camera calibration option
    calibrationOptions.unshift({ label: "None", value: undefined });

    const imageTopicExists =
      !imageChannelId || imageOptions.some((option) => option.value === imageChannelId);
    this.renderer.settings.errors.errorIfFalse(
      imageTopicExists,
      IMAGE_TOPIC_PATH,
      IMAGE_TOPIC_UNAVAILABLE,
      `${imageChannelId} is not available`,
    );

    const calibrationTopicExists = !(
      calibrationChannelId &&
      !calibrationOptions.some((option) => option.value === calibrationChannelId)
    );

    this.renderer.settings.errors.errorIfFalse(
      calibrationTopicExists,
      CALIBRATION_TOPIC_PATH,
      CALIBRATION_TOPIC_UNAVAILABLE,
      `${calibrationChannelId} is not available`,
    );

    const bothTopicsDoNotExist = !imageTopicExists && !calibrationTopicExists;
    this.hud.displayIfTrue(bothTopicsDoNotExist, {
      id: BOTH_TOPICS_DO_NOT_EXIST_HUD_ITEM_ID,
      displayType: "empty",
      group: "IMAGE_MODE",
      getMessage: () => t3D("imageAndCalibrationDNE"),
    });

    this.hud.displayIfTrue(!imageTopicExists && calibrationChannelId == undefined, {
      id: IMAGE_TOPIC_DOES_NOT_EXIST_HUD_ITEM_ID,
      displayType: "empty",
      group: "IMAGE_MODE",
      getMessage: () => t3D("imageTopicDNE"),
    });

    this.hud.displayIfTrue(imageTopicExists && !calibrationTopicExists, {
      id: CALIBRATION_TOPIC_DOES_NOT_EXIST_HUD_ITEM_ID,
      displayType: "empty",
      group: "IMAGE_MODE",
      getMessage: () => t3D("calibrationTopicDNE"),
    });

    const imageTopicError = this.renderer.settings.errors.errors.errorAtPath(IMAGE_TOPIC_PATH);
    const calibrationTopicError =
      this.renderer.settings.errors.errors.errorAtPath(CALIBRATION_TOPIC_PATH);

    const fields: SettingsTreeFields = {};
    fields.imageTopic = {
      label: t3D("topic"),
      input: "select",
      value: imageChannelId,
      options: imageOptions,
      error: imageTopicError,
    };
    fields.calibrationTopic = {
      label: "Calibration",
      input: "select",
      value: calibrationChannelId,
      options: calibrationOptions,
      error: calibrationTopicError,
    };
    fields.synchronize = {
      input: "boolean",
      label: "Sync annotations",
      value: synchronize,
    };
    fields.flipHorizontal = {
      input: "boolean",
      label: "Flip horizontal",
      value: flipHorizontal,
    };
    fields.flipVertical = {
      input: "boolean",
      label: "Flip vertical",
      value: flipVertical,
    };
    fields.rotation = {
      input: "toggle",
      label: "Rotation",
      value: rotation,
      options: [
        { label: "0°", value: 0 },
        { label: "90°", value: 90 },
        { label: "180°", value: 180 },
        { label: "270°", value: 270 },
      ],
    };
    fields.brightness = {
      input: "slider",
      label: "Brightness",
      min: MIN_BRIGHTNESS,
      max: MAX_BRIGHTNESS,
      value: brightness,
      step: 5,
    };
    fields.contrast = {
      input: "slider",
      label: "Contrast",
      min: MIN_CONTRAST,
      max: MAX_CONTRAST,
      value: contrast,
      step: 5,
    };

    const imageStream =
      imageChannelId != undefined
        ? this.renderer.renderStreams.find((stream) => stream.channelId === imageChannelId)
        : undefined;
    const isRawImageStream =
      imageStream != undefined &&
      streamIsConvertibleToSchema(imageStream, SUPPORTED_RAW_IMAGE_SCHEMAS);

    // color settings only apply to raw image topics, so we can hide them otherwise
    if (isRawImageStream) {
      const colorModeFields = colorModeSettingsFields({
        config: settings as ImageModeConfig,

        defaults: {
          gradient: DEFAULT_IMAGE_CONFIG.gradient,
        },
        modifiers: {
          supportsPackedRgbModes: false,
          supportsRgbaFieldsMode: false,
          hideFlatColor: true,
          hideExplicitAlpha: true,
        },
      });

      Object.assign(fields, colorModeFields);
    }

    const imageOutputNodes: SettingsTreeEntry[] = this.renderer.renderStreams
      .filter((output) => this.supportedImageSchemas.has(output.schemaName))
      .map((stream) =>
        this.renderer.streamSettingsEntry(stream.channelId, {
          label: stream.label,
          visible: imageChannelId === stream.channelId,
          fields: {},
          handler: (action: SettingsTreeAction) => {
            if (action.action !== "update") {
              return;
            }
            const { fields: settingFields } = this.renderer.parseStreamSettingsPath(
              action.payload.path,
            );
            this.saveSetting(action.payload.path, action.payload.value);
            if (settingFields[0] === "visible") {
              if (
                action.payload.value === true ||
                this.getImageModeSettings().imageTopic === stream.channelId
              ) {
                this.handleSettingsAction({
                  action: "update",
                  payload: {
                    path: ["imageMode", "imageTopic"],
                    input: "select",
                    value: action.payload.value === true ? stream.channelId : undefined,
                  },
                });
              }
              return;
            }
            if (this.getImageModeSettings().imageTopic === stream.channelId) {
              this.handleSettingsAction({
                ...action,
                payload: {
                  ...action.payload,
                  path: ["imageMode", ...settingFields],
                },
              });
            }
          },
        }),
      );
    return [
      {
        path: ["imageMode"],
        node: {
          label: "General",
          defaultExpansionState: "expanded",
          handler,
          fields,
        },
      },
      ...imageOutputNodes,
      ...this.#annotations.settingsNodes(),
    ];
  }

  public override handleSettingsAction = (action: SettingsTreeAction): void => {
    if (action.action !== "update" || action.payload.path.length === 0) {
      return;
    }

    const path = action.payload.path;
    const category = path[0]!;
    const value = action.payload.value;

    if (category !== "imageMode") {
      return;
    }

    const prevImageModeConfig = this.getImageModeSettings();
    const selectedOutput = this.renderer.renderStreams.find(
      (stream) => stream.channelId === prevImageModeConfig.imageTopic,
    );
    if (
      selectedOutput != undefined &&
      this.renderer.getStreamSettingsPath(selectedOutput.channelId).length === 3 &&
      !["imageTopic", "calibrationTopic", "synchronize"].includes(path[1] ?? "")
    ) {
      this.saveSetting(
        [...this.renderer.getStreamSettingsPath(selectedOutput.channelId), ...path.slice(1)],
        value,
      );
    } else {
      this.saveSetting(path, value);
    }
    const config = this.getImageModeSettings();

    const calibrationTopicChanged =
      config.calibrationTopic !== prevImageModeConfig.calibrationTopic;
    if (calibrationTopicChanged) {
      const changingToUnselectedCalibration = config.calibrationTopic == undefined;
      if (changingToUnselectedCalibration) {
        this.renderer.enableImageOnlySubscriptionMode();
        if (this.imageRenderable) {
          this.#updateFallbackCameraModel(this.imageRenderable);
        }
      }

      const changingFromUnselectedCalibration = prevImageModeConfig.calibrationTopic == undefined;
      if (changingFromUnselectedCalibration) {
        this.renderer.disableImageOnlySubscriptionMode();
      }
    }

    const imageTopicChanged = config.imageTopic !== prevImageModeConfig.imageTopic;
    if (imageTopicChanged && config.imageTopic == undefined) {
      this.#removeImageRenderable();
    }
    if (imageTopicChanged && config.imageTopic != undefined) {
      const imageStream = this.renderer.renderStreams.find(
        (stream) => stream.channelId === config.imageTopic,
      );
      if (imageStream) {
        this.setImageStream(imageStream);
      }
    }

    if (config.rotation !== prevImageModeConfig.rotation) {
      this.#camera.setRotation(config.rotation);
    }
    if (config.flipHorizontal !== prevImageModeConfig.flipHorizontal) {
      this.#camera.setFlipHorizontal(config.flipHorizontal);
    }
    if (config.flipVertical !== prevImageModeConfig.flipVertical) {
      this.#camera.setFlipVertical(config.flipVertical);
    }
    this.imageRenderable?.setSettings({
      ...this.imageRenderable.userData.settings,
      colorMode: config.colorMode,
      flatColor: config.flatColor,
      gradient: config.gradient as [string, string],
      colorMap: config.colorMap,
      explicitAlpha: config.explicitAlpha,
      minValue: config.minValue,
      maxValue: config.maxValue,
      brightness: config.brightness,
      contrast: config.contrast,
    });
    if (config.synchronize !== prevImageModeConfig.synchronize) {
      this.hud.removeGroup(IMAGE_MODE_HUD_GROUP_ID);
      this.#removeImageRenderable();
      if (config.synchronize) {
        this.#annotations.removeAllRenderables();
      }
    }
    this.messageHandler.setConfig(config);

    this.#updateViewAndRenderables();

    // Update the settings sidebar
    this.updateSettingsTree();
  };

  public override getDropEffectForPath = (
    path: DraggedMessagePath,
  ): "add" | "replace" | undefined => {
    if (!path.isTopic || path.rootSchemaName == undefined) {
      return undefined;
    }
    if (this.supportedImageSchemas.has(path.rootSchemaName)) {
      return "replace";
    } else if (this.#annotations.supportedAnnotationSchemas.has(path.rootSchemaName)) {
      return "add";
    }
    return undefined;
  };

  public override updateConfigForDropPath = (
    draft: Writable<RendererConfig>,
    path: DraggedMessagePath,
  ): void => {
    if (path.rootSchemaName == undefined) {
      return;
    }
    if (this.supportedImageSchemas.has(path.rootSchemaName)) {
      draft.imageMode.imageTopic = path.topicName;
    } else if (this.#annotations.supportedAnnotationSchemas.has(path.rootSchemaName)) {
      draft.imageMode.annotations ??= {};
      draft.imageMode.annotations[path.topicName] = { visible: true };
    }
  };

  #shouldSubscribeToCameraChannel = (channelId: string): boolean => {
    return this.getImageModeSettings().calibrationTopic === channelId;
  };

  protected imageShouldSubscribe = (channelId: string): boolean => {
    return this.getImageModeSettings().imageTopic === channelId;
  };

  public supportsImageModeSchema(schemaName: string): boolean {
    return (
      this.supportedImageSchemas.has(schemaName) ||
      this.#annotations.supportedAnnotationSchemas.has(schemaName)
    );
  }

  #updateFromMessageState = (
    newState: MessageRenderState,
    oldState: MessageRenderState | undefined,
  ): void => {
    if (newState.missingAnnotationChannelIds) {
      this.#removeImageRenderable();
    }
    if (newState.image != undefined && newState.image.message !== oldState?.image?.message) {
      this.#handleImageChange(newState.image, newState.image.message);
    }
    if (newState.cameraInfo != undefined && newState.cameraInfo !== oldState?.cameraInfo) {
      this.#handleCameraInfoChange(newState.cameraInfo);
    }
  };

  /** Processes camera info messages and updates state */
  #handleCameraInfoChange = (cameraInfo: CameraInfo): void => {
    // Store the last camera info on each channel, when processing an image message we'll look up
    // the camera info by the camera channel configured for the image
    this.#updateCameraModel(cameraInfo);
    this.#updateViewAndRenderables();
  };

  #handleImageChange = (messageEvent: PartialMessageEvent<AnyImage>, image: AnyImage): void => {
    const channelId = this.renderer.getRenderStreamId(messageEvent);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    const frameId = "header" in image ? image.header.frame_id : image.frame_id;

    if (this.#removeImageTimeout != undefined) {
      clearTimeout(this.#removeImageTimeout);
      this.#removeImageTimeout = undefined;
    }

    const renderable = this.#getImageRenderable(channelId, receiveTime, image, frameId);

    if (this.#cameraModel) {
      renderable.userData.cameraInfo = this.#cameraModel.info;
      renderable.setCameraModel(this.#cameraModel.model);
    }

    renderable.userData.receiveTime = receiveTime;
    renderable.setImage(image, /*resizeWidth=*/ undefined, () => {
      if (this.#fallbackCameraModelActive()) {
        this.#updateFallbackCameraModel(renderable);
        this.#updateViewAndRenderables();
      }
    });
  };

  /** Creates a fallback camera model based off of the renderable with a decoded image and updates the camera.
   * Will no-op if there is not a decodedImage on the renderable.
   * Be sure to call `#updateViewAndRenderables` after calling this method to update the camera and renderable.
   */
  #updateFallbackCameraModel(renderable: ImageRenderable) {
    const decodedImage = renderable.getDecodedImage();
    const lastImageMessage = renderable.userData.image;
    // if we've already received an image, use it to create a fallback camera model
    // otherwise we would need to wait for the next image
    if (decodedImage && lastImageMessage) {
      const frameId = getFrameIdFromImage(lastImageMessage);
      const { width, height } = decodedImage;
      const cameraInfo = createFallbackCameraInfoForImage({
        frameId,
        height,
        width,
        focalLength: DEFAULT_FOCAL_LENGTH,
      });
      this.#updateCameraModel(cameraInfo);
    }
  }

  #fallbackCameraModelActive = (): boolean => {
    // Don't use #getImageModeSettings here for performance reasons
    return this.renderer.config.imageMode.calibrationTopic == undefined;
  };

  #clearCameraModel = (): void => {
    this.#cameraModel = undefined;
    this.#camera.updateCamera(undefined);
    this.#camera.updateProjectionMatrix();
  };

  #getImageRenderable(
    channelId: string,
    receiveTime: bigint,
    image: AnyImage | undefined,
    frameId: string,
  ): ImageRenderable {
    let renderable = this.imageRenderable;
    if (renderable) {
      return renderable;
    }
    const config = this.getImageModeSettings();

    const userSettings: ImageRenderableSettings = {
      ...IMAGE_RENDERABLE_DEFAULT_SETTINGS,
      colorMode: config.colorMode,
      gradient: config.gradient as [string, string],
      colorMap: config.colorMap,
      minValue: config.minValue,
      maxValue: config.maxValue,
      // planarProjectionFactor must be 1 to avoid imprecise projection due to small number of grid subdivisions
      planarProjectionFactor: 1,
    };
    const messageTime = image
      ? toNanoSec("header" in image ? image.header.stamp : image.timestamp)
      : 0n;
    renderable = this.initRenderable(channelId, {
      receiveTime,
      messageTime,
      firstMessageTime: messageTime,
      frameId: this.renderer.normalizeFrameId(frameId),
      pose: makePose(),
      settingsPath: this.renderer.getStreamSettingsPath(channelId),
      streamId: channelId,
      settings: userSettings,
      cameraInfo: undefined,
      cameraModel: undefined,
      image,
      texture: undefined,
      material: undefined,
      geometry: undefined,
      mesh: undefined,
    });

    this.add(renderable);
    this.imageRenderable = renderable;
    renderable.setRenderBehindScene();
    renderable.visible = true;
    return renderable;
  }

  protected initRenderable(channelId: string, userData: ImageUserData): ImageRenderable {
    return new ImageRenderable(channelId, this.renderer, userData);
  }

  /** Gets frame from active info or image message if info does not have one*/
  #getCurrentFrameId(): string | undefined {
    const { imageMode } = this.renderer.config;
    const { calibrationTopic: calibrationChannelId, imageTopic } = imageMode;

    if (calibrationChannelId == undefined && imageTopic == undefined) {
      return undefined;
    }

    const selectedCameraInfo = this.#cameraModel?.info;
    const selectedImage = this.imageRenderable?.userData.image;

    const cameraInfoFrameId = selectedCameraInfo?.header.frame_id;

    const imageFrameId = selectedImage && getFrameIdFromImage(selectedImage);

    if (imageFrameId != undefined) {
      if (imageFrameId !== cameraInfoFrameId) {
        this.renderer.settings.errors.add(
          IMAGE_TOPIC_PATH,
          IMAGE_TOPIC_DIFFERENT_FRAME,
          `Image topic's frame id (${imageFrameId}) does not match camera info's frame id (${cameraInfoFrameId})`,
        );
      } else {
        this.renderer.settings.errors.remove(IMAGE_TOPIC_PATH, IMAGE_TOPIC_DIFFERENT_FRAME);
      }
    }

    return cameraInfoFrameId ?? imageFrameId;
  }

  protected getImageModeSettings(): Immutable<ConfigWithDefaults> {
    const config = { ...this.renderer.config.imageMode };
    config.imageTopic = this.renderer.resolveStreamSelection(
      config.imageTopic,
      this.supportedImageSchemas,
    );
    config.calibrationTopic = this.renderer.resolveStreamSelection(
      config.calibrationTopic,
      ALL_SUPPORTED_CALIBRATION_SCHEMAS,
    );
    const annotations: Record<string, { visible?: boolean } | undefined> = {
      ...config.annotations,
    };
    for (const stream of this.renderer.renderStreams) {
      annotations[stream.channelId] = {
        ...annotations[stream.topic],
        ...annotations[stream.channelId],
        ...this.renderer.getStreamSettings(stream.channelId),
      };
    }
    config.annotations = annotations;
    const selectedSettings =
      config.imageTopic == undefined
        ? undefined
        : this.renderer.getStreamSettings(config.imageTopic);

    const colorMode =
      config.colorMode === "rgba-fields"
        ? DEFAULT_IMAGE_CONFIG.colorMode
        : (config.colorMode ?? DEFAULT_IMAGE_CONFIG.colorMode);

    // Ensures that no required fields are left undefined
    // rightmost values are applied last and have the most precedence
    return _.merge({}, DEFAULT_IMAGE_CONFIG, { colorMode }, config, selectedSettings);
  }

  /**
   * Updates renderable, frame, and camera to be in sync with current camera model
   */
  #updateViewAndRenderables(): void {
    const cameraInfo = this.#cameraModel?.info;
    if (!this.#fallbackCameraModelActive() && !cameraInfo) {
      this.renderer.settings.errors.add(
        CALIBRATION_TOPIC_PATH,
        MISSING_CAMERA_INFO,
        "Missing camera info for topic",
      );
      return;
    } else {
      this.renderer.settings.errors.remove(CALIBRATION_TOPIC_PATH, MISSING_CAMERA_INFO);
    }

    // set the render frame id to the camera info's frame id
    this.renderer.setFollowFrameId(this.#getCurrentFrameId());
    if (this.#cameraModel?.model) {
      this.#camera.updateCamera(this.#cameraModel.model);
      this.#updateAnnotationsScale();
      const imageRenderable = this.imageRenderable;
      if (imageRenderable) {
        imageRenderable.userData.cameraInfo = this.#cameraModel.info;
        imageRenderable.setCameraModel(this.#cameraModel.model);
        imageRenderable.update();
      }
    }
  }

  /**
   * update this.cameraModel with a new model if the camera info has changed
   */
  #updateCameraModel(newCameraInfo: CameraInfo) {
    // If the camera info has not changed, we don't need to make a new model and can return the existing one
    const currentCameraInfo = this.#cameraModel?.info;
    const dataEqual = cameraInfosEqual(currentCameraInfo, newCameraInfo);

    if (dataEqual && currentCameraInfo != undefined) {
      return;
    }

    const model = this.#getCameraModel(newCameraInfo);

    if (model) {
      this.#cameraModel = {
        model,
        info: newCameraInfo,
      };
      this.#annotations.updateCameraModel(model);
    }
  }

  /**
   * Returns ICameraModel for given CameraInfo
   * This function will set a topic error on the image topic if the camera model creation fails.
   * @param cameraInfo - CameraInfo to create model from
   */
  #getCameraModel(cameraInfo: CameraInfo): ICameraModel | undefined {
    let model = undefined;
    try {
      model = selectCameraModel(cameraInfo, this.customCameraModels);
      this.renderer.settings.errors.remove(CALIBRATION_TOPIC_PATH, CAMERA_MODEL);
    } catch (errUnk) {
      this.#cameraModel = undefined;
      const err = errUnk as Error;
      this.renderer.settings.errors.add(CALIBRATION_TOPIC_PATH, CAMERA_MODEL, err.message);
    }
    return model;
  }

  public getActiveCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.#camera;
  }

  public handleResize(width: number, height: number, _pixelRatio: number): void {
    this.#camera.setCanvasSize(width, height);
    this.#updateAnnotationsScale();
  }

  #updateAnnotationsScale(): void {
    this.#annotations.updateScale(
      this.#camera.getEffectiveScale(),
      this.renderer.input.canvasSize.width,
      this.renderer.input.canvasSize.height,
      this.renderer.getPixelRatio(),
    );
  }

  public setCameraState(): void {
    this.#updateViewAndRenderables();
  }

  public getCameraState(): undefined {
    return undefined;
  }

  #handleErrorChange = (): void => {
    this.updateSettingsTree();
  };

  #getDownloadImageCallback = (): (() => Promise<void>) => {
    return async () => {
      if (!this.imageRenderable) {
        return;
      }
      const currentImage = this.imageRenderable.getDecodedImage();
      if (!currentImage) {
        return;
      }

      const { topic, image: imageMessage } = this.imageRenderable.userData;
      if (!imageMessage) {
        return;
      }
      const settings = this.getImageModeSettings();
      const { rotation, flipHorizontal, flipVertical } = settings;
      const stamp = "header" in imageMessage ? imageMessage.header.stamp : imageMessage.timestamp;
      try {
        const width =
          rotation === 90 || rotation === 270 ? currentImage.height : currentImage.width;
        const height =
          rotation === 90 || rotation === 270 ? currentImage.width : currentImage.height;

        // re-render the image onto a new canvas to download the original image
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Unable to create rendering context for image download");
        }
        // Need to transform ImageData to bitmap because ctx.putImageData does not support canvas transformations
        const bitmap =
          currentImage instanceof ImageData ? await createImageBitmap(currentImage) : currentImage;

        // Draw the image in the selected orientation so it aligns with the canvas viewport
        ctx.translate(width / 2, height / 2);
        ctx.scale(flipHorizontal ? -1 : 1, flipVertical ? -1 : 1);
        ctx.rotate((rotation / 180) * Math.PI);
        ctx.translate(-currentImage.width / 2, -currentImage.height / 2);
        ctx.drawImage(bitmap, 0, 0);

        // read the canvas data as an image (png)
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((result) => {
            if (result) {
              resolve(result);
            } else {
              reject(new Error(`Failed to create an image from ${width}x${height} canvas`));
            }
          }, "image/png");
        });
        // name the image the same name as the topic
        // note: the / characters in the file name will be replaced with _ by the browser
        // remove any leading / so the image name doesn't start with _
        const topicName = (topic ?? "image").replace(/^\/+/, "");
        const fileName = `${topicName}-${stamp.sec}-${stamp.nsec}`;
        this.renderer.analytics?.logEvent(AppEvent.IMAGE_DOWNLOAD);
        if (this.renderer.testOptions.onDownloadImage) {
          this.renderer.testOptions.onDownloadImage(blob, fileName);
        } else {
          downloadFiles([{ blob, fileName }]);
        }
      } catch (error) {
        log.error(error);
        if (this.renderer.displayTemporaryError) {
          this.renderer.displayTemporaryError((error as Error).toString());
        }
      }
    };
  };

  public override getContextMenuItems(): PanelContextMenuItem[] {
    return [
      {
        type: "item",
        label: "Download image",
        onclick: this.#getDownloadImageCallback(),
        disabled: this.imageRenderable?.getDecodedImage() == undefined,
      },
    ];
  }

  public setCustomCameraModels(newCameraModels: CameraModelsMap): void {
    this.customCameraModels = newCameraModels;
  }
}

const createFallbackCameraInfoForImage = (options: {
  // should be over ~50 for a fallback at least, otherwise warping can occur in the center
  focalLength: number;
  frameId: string;
  width: number;
  height: number;
}): CameraInfo => {
  const { width, height, focalLength, frameId } = options;
  const cx = width / 2;
  const cy = height / 2;
  const fx = focalLength;
  const fy = focalLength;
  const cameraInfo = normalizeCameraInfo({
    header: { seq: 0, stamp: { sec: 0, nsec: 0 }, frame_id: frameId },
    height,
    width,
    distortion_model: "",
    R: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    D: [],
    // prettier-ignore
    K: [fx, 0, cx, 0, fy, cy, 0, 0, 1],
    // prettier-ignore
    P: [fx, 0, cx, 0, 0, fy, cy, 0, 0, 0, 1, 0],
  });
  return cameraInfo;
};
