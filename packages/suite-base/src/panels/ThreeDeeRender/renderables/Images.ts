// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { CompressedImage, RawImage } from "@foxglove/schemas";
import { t } from "i18next";
import { assert } from "ts-essentials";

import { MultiMap, filterMap } from "@lichtblick/den/collection";
import { selectCameraModel } from "@lichtblick/den/image";
import { CameraModelsMap } from "@lichtblick/den/image/types";
import Logger from "@lichtblick/log";
import { toNanoSec } from "@lichtblick/rostime";
import { SettingsTreeAction, SettingsTreeFields } from "@lichtblick/suite";
import { ALL_SUPPORTED_IMAGE_SCHEMAS } from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/ImageMode/constants";

import {
  IMAGE_RENDERABLE_DEFAULT_SETTINGS,
  ImageRenderable,
  ImageUserData,
} from "./Images/ImageRenderable";
import { ALL_CAMERA_INFO_SCHEMAS, AnyImage, CompressedVideo } from "./Images/ImageTypes";
import { filterCompressedVideoQueue } from "./Images/filterCompressedVideoQueue";
import {
  normalizeCompressedImage,
  normalizeCompressedVideo,
  normalizeRawImage,
  normalizeRosCompressedImage,
  normalizeRosImage,
} from "./Images/imageNormalizers";
import { getTopicMatchPrefix, sortPrefixMatchesToFront } from "./Images/topicPrefixMatching";
import { cameraInfosEqual, normalizeCameraInfo } from "./projections";
import type { AnyRendererSubscription, IRenderer } from "../IRenderer";
import { PartialMessageEvent, SceneExtension, latestMessagePerStream } from "../SceneExtension";
import { SettingsTreeEntry } from "../SettingsManager";
import {
  CAMERA_CALIBRATION_DATATYPES,
  COMPRESSED_IMAGE_DATATYPES,
  COMPRESSED_VIDEO_DATATYPES,
  RAW_IMAGE_DATATYPES,
} from "../foxglove";
import {
  CAMERA_INFO_DATATYPES,
  CameraInfo,
  COMPRESSED_IMAGE_DATATYPES as ROS_COMPRESSED_IMAGE_DATATYPES,
  IMAGE_DATATYPES as ROS_IMAGE_DATATYPES,
  CompressedImage as RosCompressedImage,
  Image as RosImage,
} from "../ros";
import { BaseSettings, PRECISION_DISTANCE } from "../settings";
import { streamIsConvertibleToSchema } from "../streamIsConvertibleToSchema";
import { makePose, AnyFrameId } from "../transforms";

const log = Logger.getLogger(__filename);
void log;

export type LayerSettingsImage = BaseSettings & {
  cameraInfoTopic: string | undefined;
  distance: number;
  planarProjectionFactor: number;
  color: string;
};

const DEFAULT_BITMAP_WIDTH = 512;
const NO_CAMERA_INFO_ERR = "NoCameraInfo";
const CAMERA_MODEL = "CameraModel";

export class Images extends SceneExtension<ImageRenderable> {
  public static extensionId = "foxglove.Images";
  /* All known camera info topics */
  #cameraChannelIds = new Set<string>();

  /**
   * A bi-directional mapping between cameraInfo topics and image topics. This
   * is used for retrieving an image renderable, which is indexed by image
   * topic, when receiving a camera info message.
   */
  #imageChannelsByCamera = new MultiMap<string, string>();

  /**
   * Map of camera info topic name -> normalized CameraInfo message
   *
   * This stores the last camera info message on each topic so it can be applied when rendering the image
   */
  #cameraInfoByChannel = new Map<string, CameraInfo>();

  public customCameraModels: CameraModelsMap;

  protected supportedImageSchemas = ALL_SUPPORTED_IMAGE_SCHEMAS;

  public constructor(renderer: IRenderer, name: string = Images.extensionId) {
    super(name, renderer);
    this.customCameraModels = renderer.customCameraModels;
    this.renderer.on("topicsChanged", this.#handleTopicsChanged);
    this.#handleTopicsChanged();
  }

  public override dispose(): void {
    this.renderer.off("topicsChanged", this.#handleTopicsChanged);
    super.dispose();
  }

  public override startFrame(
    currentTime: bigint,
    renderFrameId: AnyFrameId,
    fixedFrameId: AnyFrameId,
  ): void {
    // All setImage() calls for this frame have been made by the time startFrame() fires (they
    // happen inside #handleSubscriptionQueues(), which runs before startFrame()). Flushing here
    // means the full GOP batch is already in each queue, so skipRender correctly suppresses every
    // intermediate frame and only the last one triggers a GPU upload.
    for (const renderable of this.renderables.values()) {
      renderable.flushPendingDecodes();
    }
    super.startFrame(currentTime, renderFrameId, fixedFrameId);
  }

  public override async settleVideoDecodes(): Promise<void> {
    await Promise.all(
      Array.from(this.renderables.values(), async (renderable) => {
        await renderable.settleVideoDecodes();
      }),
    );
  }

  public override getSubscriptions(): readonly AnyRendererSubscription[] {
    return [
      {
        type: "schema",
        schemaNames: ALL_CAMERA_INFO_SCHEMAS,
        subscription: {
          handler: this.#handleCameraInfo,
          shouldSubscribe: this.#shouldSubscribeToCameraChannel,
        },
      },
      {
        type: "schema",
        schemaNames: ROS_IMAGE_DATATYPES,
        subscription: { handler: this.#handleRosRawImage, filterQueue: latestMessagePerStream },
      },
      {
        type: "schema",
        schemaNames: ROS_COMPRESSED_IMAGE_DATATYPES,
        subscription: {
          handler: this.#handleRosCompressedImage,
          filterQueue: latestMessagePerStream,
        },
      },
      {
        type: "schema",
        schemaNames: RAW_IMAGE_DATATYPES,
        subscription: {
          handler: this.#handleRawImage,
          filterQueue: latestMessagePerStream,
        },
      },
      {
        type: "schema",
        schemaNames: COMPRESSED_IMAGE_DATATYPES,
        subscription: {
          handler: this.#handleCompressedImage,
          filterQueue: latestMessagePerStream,
        },
      },
      {
        type: "schema",
        schemaNames: COMPRESSED_VIDEO_DATATYPES,
        subscription: {
          handler: this.#handleCompressedVideo,
          // For non-HEVC streams this collapses to the original latestMessagePerStream behavior.
          // For HEVC, the filter preserves the active GOP so P-frames are still decodable.
          filterQueue: filterCompressedVideoQueue,
        },
      },
    ];
  }

  /**
   * Update cameraChannelIds cache with latest set of camera info messages
   */
  #handleTopicsChanged = () => {
    this.#cameraChannelIds = new Set();
    for (const stream of this.renderer.renderStreams) {
      if (
        streamIsConvertibleToSchema(stream, CAMERA_INFO_DATATYPES) ||
        streamIsConvertibleToSchema(stream, CAMERA_CALIBRATION_DATATYPES)
      ) {
        this.#cameraChannelIds.add(stream.channelId);
      }
    }
  };

  public override settingsNodes(): SettingsTreeEntry[] {
    const settingsByChannel = this.renderer.getStreamSettingsByChannel();
    const handler = this.handleSettingsAction;
    const entries: SettingsTreeEntry[] = [];
    for (const stream of this.renderer.renderStreams) {
      if (!streamIsConvertibleToSchema(stream, this.supportedImageSchemas)) {
        continue;
      }
      const imageChannelId = stream.channelId;
      const config = (settingsByChannel.get(imageChannelId) ?? {}) as Partial<LayerSettingsImage>;

      // Build a list of all matching CameraInfo topics
      const cameraInfoOptions = Array.from(this.#cameraChannelIds, (channelId) => ({
        label: this.renderer.getStreamLabel(channelId),
        value: channelId,
      }));
      cameraInfoOptions.sort();
      sortPrefixMatchesToFront(cameraInfoOptions, stream.topic, (option) => option.label);

      const fields: SettingsTreeFields = {
        cameraInfoTopic: {
          label: t("threeDee:cameraInfo"),
          input: "select",
          options: cameraInfoOptions,
          value: this.renderer.resolveStreamSelection(
            config.cameraInfoTopic,
            new Set([...CAMERA_INFO_DATATYPES, ...CAMERA_CALIBRATION_DATATYPES]),
          ),
        },
        distance: {
          label: t("threeDee:distance"),
          input: "number",
          placeholder: String(IMAGE_RENDERABLE_DEFAULT_SETTINGS.distance),
          step: 0.1,
          precision: PRECISION_DISTANCE,
          value: config.distance,
        },
        planarProjectionFactor: {
          label: t("threeDee:planarProjectionFactor"),
          input: "number",
          placeholder: String(IMAGE_RENDERABLE_DEFAULT_SETTINGS.planarProjectionFactor),
          min: 0,
          max: 1,
          step: 0.1,
          precision: 2,
          value: config.planarProjectionFactor,
        },
        color: { label: t("threeDee:color"), input: "rgba", value: config.color },
      };

      entries.push(
        this.renderer.streamSettingsEntry(imageChannelId, {
          icon: "ImageProjection",
          fields,
          visible: config.visible ?? IMAGE_RENDERABLE_DEFAULT_SETTINGS.visible,
          order: imageChannelId.toLocaleLowerCase(),
          handler,
        }),
      );
    }
    return entries;
  }

  public override handleSettingsAction = (action: SettingsTreeAction): void => {
    const path = action.payload.path;
    const { channelId, fields } = this.renderer.parseStreamSettingsPath(path);
    if (channelId == undefined || action.action !== "update" || fields.length !== 1) {
      return;
    }

    const imageChannelId = channelId;
    const prevSettings = (this.renderer.getStreamSettings(imageChannelId) ??
      {}) as Partial<LayerSettingsImage>;
    const calibrationSchemas = new Set([...CAMERA_INFO_DATATYPES, ...CAMERA_CALIBRATION_DATATYPES]);
    const previousCameraChannelId = this.renderer.resolveStreamSelection(
      prevSettings.cameraInfoTopic,
      calibrationSchemas,
    );

    this.saveSetting(path, action.payload.value);

    const settings = (this.renderer.getStreamSettings(imageChannelId) ??
      {}) as Partial<LayerSettingsImage>;
    const cameraChannelId = this.renderer.resolveStreamSelection(
      settings.cameraInfoTopic,
      calibrationSchemas,
    );

    // Add this camera_info_topic -> image_topic mapping
    if (cameraChannelId !== previousCameraChannelId && cameraChannelId != undefined) {
      this.#imageChannelsByCamera.set(cameraChannelId, imageChannelId);
    }

    const renderable = this.renderables.get(imageChannelId);
    if (!renderable) {
      return;
    }

    renderable.setSettings({
      ...IMAGE_RENDERABLE_DEFAULT_SETTINGS,
      ...settings,
      cameraInfoTopic: cameraChannelId,
    });

    // The camera info topic changed for our renderable
    // Remove the previous camera_info_topic -> image_topic mapping
    if (previousCameraChannelId != undefined) {
      this.#imageChannelsByCamera.delete(previousCameraChannelId, imageChannelId);
    }

    // apply camera info to new renderable
    if (!cameraChannelId) {
      return;
    }

    // Look up the camera info for our image topic
    const cameraInfo = this.#cameraInfoByChannel.get(cameraChannelId);
    if (!cameraInfo) {
      this.renderer.settings.errors.add(
        this.renderer.getStreamSettingsPath(imageChannelId),
        NO_CAMERA_INFO_ERR,
        `No CameraInfo received on ${this.renderer.getStreamLabel(cameraChannelId)}`,
      );
      return;
    }
    this.#recomputeCameraModel(renderable, cameraInfo);
    renderable.update();
  };

  #shouldSubscribeToCameraChannel = (cameraChannelId: string): boolean => {
    // Check whether any visible stream selects the camera channel.
    for (const streamSettings of this.renderer.getStreamSettingsByChannel().values()) {
      const maybeImageConfig = streamSettings as Partial<LayerSettingsImage>;
      if (
        this.renderer.resolveStreamSelection(
          maybeImageConfig.cameraInfoTopic,
          new Set([...CAMERA_INFO_DATATYPES, ...CAMERA_CALIBRATION_DATATYPES]),
        ) === cameraChannelId &&
        maybeImageConfig.visible === true
      ) {
        return true;
      }
    }

    return false;
  };

  #handleRosRawImage = (messageEvent: PartialMessageEvent<RosImage>): void => {
    this.handleImage(messageEvent, normalizeRosImage(messageEvent.message));
  };

  #handleRosCompressedImage = (messageEvent: PartialMessageEvent<RosCompressedImage>): void => {
    this.handleImage(messageEvent, normalizeRosCompressedImage(messageEvent.message));
  };

  #handleRawImage = (messageEvent: PartialMessageEvent<RawImage>): void => {
    this.handleImage(messageEvent, normalizeRawImage(messageEvent.message));
  };

  #handleCompressedImage = (messageEvent: PartialMessageEvent<CompressedImage>): void => {
    this.handleImage(messageEvent, normalizeCompressedImage(messageEvent.message));
  };

  #handleCompressedVideo = (messageEvent: PartialMessageEvent<CompressedVideo>): void => {
    this.handleImage(messageEvent, normalizeCompressedVideo(messageEvent.message));
  };

  protected handleImage = (messageEvent: PartialMessageEvent<AnyImage>, image: AnyImage): void => {
    const imageChannelId = this.renderer.getRenderStreamId(messageEvent);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    const frameId = "header" in image ? image.header.frame_id : image.frame_id;

    const renderable = this.#getImageRenderable(imageChannelId, receiveTime, image, frameId);

    renderable.userData.receiveTime = receiveTime;
    renderable.setImage(image, DEFAULT_BITMAP_WIDTH);
    // Auto-select settings.cameraInfoTopic if it's not already set
    const settings = renderable.userData.settings;
    settings.cameraInfoTopic = this.renderer.resolveStreamSelection(
      settings.cameraInfoTopic,
      new Set([...CAMERA_INFO_DATATYPES, ...CAMERA_CALIBRATION_DATATYPES]),
    );
    if (settings.cameraInfoTopic == undefined) {
      const prefix = getTopicMatchPrefix(this.renderer.getStreamTopicName(imageChannelId));
      const newCameraInfoTopic =
        prefix != undefined
          ? filterMap(this.#cameraChannelIds, (channelId) =>
              this.renderer.getStreamTopicName(channelId).startsWith(prefix)
                ? channelId
                : undefined,
            ).sort()[0]
          : undefined;
      settings.cameraInfoTopic = newCameraInfoTopic;
      renderable.setSettings(settings);

      // With no selected camera info topic, we show a topic error and bail
      // There's no way to render without camera info
      if (newCameraInfoTopic == undefined) {
        this.renderer.settings.errors.add(
          this.renderer.getStreamSettingsPath(imageChannelId),
          NO_CAMERA_INFO_ERR,
          "No CameraInfo topic found",
        );
        return;
      }

      // We auto-selected a camera info topic for this image topic so we need to add the lookup.
      // Without this lookup, the handleCameraInfo won't know what image topics to update when
      // camera info messages arrive after image messages.

      // Update user settings with the newly selected CameraInfo topic
      this.renderer.updateConfig((draft) => {
        const updatedUserSettings = { ...settings };
        updatedUserSettings.cameraInfoTopic = newCameraInfoTopic;
        this.renderer.setStreamSettings(draft, imageChannelId, updatedUserSettings);
      });
      this.updateSettingsTree();
    }

    assert(settings.cameraInfoTopic != undefined);
    this.#imageChannelsByCamera.set(settings.cameraInfoTopic, imageChannelId);

    // Look up the camera info for our renderable
    const cameraInfo = this.#cameraInfoByChannel.get(settings.cameraInfoTopic);
    if (!cameraInfo) {
      this.renderer.settings.errors.add(
        this.renderer.getStreamSettingsPath(imageChannelId),
        NO_CAMERA_INFO_ERR,
        `No CameraInfo received on ${settings.cameraInfoTopic}`,
      );
    } else {
      this.#recomputeCameraModel(renderable, cameraInfo);
    }
  };

  #handleCameraInfo = (messageEvent: PartialMessageEvent<CameraInfo>): void => {
    // Store the last camera info on each topic, when processing an image message we'll look up
    // the camera info by the info topic configured for the image
    const cameraInfo = normalizeCameraInfo(messageEvent.message);
    this.#cameraInfoByChannel.set(this.renderer.getRenderStreamId(messageEvent), cameraInfo);

    // Look up any image topics assigned to our camera info topic and determine if we need to update
    // those renderables since we now have a camera info whereas we may not have previously
    const imageTopics =
      this.#imageChannelsByCamera.get(this.renderer.getRenderStreamId(messageEvent)) ?? [];
    for (const imageChannelId of imageTopics) {
      const renderable = this.renderables.get(imageChannelId);
      if (!renderable) {
        continue;
      }

      // If there's no camera info topic assigned then we don't need to do update this renderable
      const settings = renderable.userData.settings;
      if (
        !settings.cameraInfoTopic ||
        settings.cameraInfoTopic !== this.renderer.getRenderStreamId(messageEvent)
      ) {
        continue;
      }
      this.renderer.settings.errors.remove(
        this.renderer.getStreamSettingsPath(imageChannelId),
        NO_CAMERA_INFO_ERR,
      );

      this.#recomputeCameraModel(renderable, cameraInfo);
      renderable.update();
    }
  };

  /**
   * Recompute a new camera model if the newCameraInfo differs from the current renderable info. If
   * the info is unchanged then the existing camera model is returned.
   *
   * If a camera model could not be created this returns undefined.
   *
   * This function will set a topic error on the image topic if the camera model creation fails.
   */
  #recomputeCameraModel(renderable: ImageRenderable, newCameraInfo: CameraInfo) {
    // If the camera info has not changed, we don't need to make a new model and can return the existing one
    const dataEqual = cameraInfosEqual(renderable.userData.cameraInfo, newCameraInfo);
    if (dataEqual && renderable.userData.cameraModel != undefined) {
      return;
    }

    const imageChannelId = renderable.userData.streamId;

    try {
      const cameraModel = selectCameraModel(newCameraInfo, this.customCameraModels);
      renderable.setCameraModel(cameraModel);
      renderable.userData.cameraInfo = newCameraInfo;
      this.renderer.settings.errors.remove(
        this.renderer.getStreamSettingsPath(imageChannelId),
        CAMERA_MODEL,
      );
    } catch (errUnk) {
      const err = errUnk as Error;
      this.renderer.settings.errors.add(
        this.renderer.getStreamSettingsPath(imageChannelId),
        CAMERA_MODEL,
        err.message,
      );
    }
  }

  // Get or create an image renderable for the imageTopic
  #getImageRenderable(
    imageChannelId: string,
    receiveTime: bigint,
    image: AnyImage | undefined,
    frameId: string,
  ): ImageRenderable {
    let renderable = this.renderables.get(imageChannelId);
    if (renderable) {
      return renderable;
    }

    // Look up any existing settings for the image topic to save as user data with the renderable
    const userSettings = this.renderer.getStreamSettings(imageChannelId);
    const messageTime = image
      ? toNanoSec("header" in image ? image.header.stamp : image.timestamp)
      : 0n;
    renderable = this.initRenderable(imageChannelId, {
      receiveTime,
      messageTime,
      firstMessageTime: messageTime,
      frameId: this.renderer.normalizeFrameId(frameId),
      pose: makePose(),
      settingsPath: this.renderer.getStreamSettingsPath(imageChannelId),
      streamId: imageChannelId,
      settings: { ...IMAGE_RENDERABLE_DEFAULT_SETTINGS, ...userSettings },
      cameraInfo: undefined,
      cameraModel: undefined,
      image,
      texture: undefined,
      material: undefined,
      geometry: undefined,
      mesh: undefined,
    });

    this.add(renderable);
    this.renderables.set(imageChannelId, renderable);
    return renderable;
  }
  protected initRenderable(channelId: string, userData: ImageUserData): ImageRenderable {
    return new ImageRenderable(channelId, this.renderer, userData);
  }

  public setCustomCameraModels(newCameraModels: CameraModelsMap): void {
    this.customCameraModels = newCameraModels;
  }
}
