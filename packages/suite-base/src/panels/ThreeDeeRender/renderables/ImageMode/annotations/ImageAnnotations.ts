// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { ImageAnnotations as FoxgloveImageAnnotations } from "@foxglove/schemas";
import { t } from "i18next";
import * as THREE from "three";
import { Opaque } from "ts-essentials";

import { filterMap } from "@lichtblick/den/collection";
import { ICameraModel, Immutable, MessageEvent, SettingsTreeAction } from "@lichtblick/suite";
import { Path } from "@lichtblick/suite-base/panels/ThreeDeeRender/LayerErrors";
import { latestMessagePerStream } from "@lichtblick/suite-base/panels/ThreeDeeRender/SceneExtension";
import {
  ImageMarker as RosImageMarker,
  ImageMarkerArray as RosImageMarkerArray,
} from "@lichtblick/suite-base/types/Messages";
import { RenderStream } from "@lichtblick/suite-base/util/renderStreams";
import { LabelPool } from "@lichtblick/three-text";

import { RenderableStreamAnnotations } from "./RenderableStreamAnnotations";
import { Annotation } from "./types";
import { AnyRendererSubscription, ImageModeConfig } from "../../../IRenderer";
import { SettingsTreeEntry } from "../../../SettingsManager";
import { IMAGE_ANNOTATIONS_DATATYPES } from "../../../foxglove";
import { IMAGE_MARKER_ARRAY_DATATYPES, IMAGE_MARKER_DATATYPES } from "../../../ros";
import { streamIsConvertibleToSchema } from "../../../streamIsConvertibleToSchema";
import { sortPrefixMatchesToFront } from "../../Images/topicPrefixMatching";
import { IMessageHandler, MessageRenderState } from "../MessageHandler";

const MISSING_SYNCHRONIZED_ANNOTATION = "MISSING_SYNCHRONIZED_ANNOTATION";

type ChannelId = Opaque<string, "ChannelId">;

interface ImageAnnotationsContext {
  initialScale: number;
  initialCanvasWidth: number;
  initialCanvasHeight: number;
  initialPixelRatio: number;
  streams(): readonly RenderStream[];
  getMessageChannelId?: (
    event: Pick<MessageEvent, "topic" | "schemaName" | "origin" | "channelId">,
  ) => string;
  streamLabel?: (channelId: string) => string;
  settingsEntry?: (channelId: string, node: SettingsTreeEntry["node"]) => SettingsTreeEntry;
  settingsPath?: (channelId: string) => string[];
  settingsPathInfo?: (path: Path) => import("../../../IRenderer").StreamSettingsPath;
  setStreamVisibility?: (channelId: string, options: { visible: boolean }) => void;
  config(): Immutable<ImageModeConfig>;
  updateConfig(updateHandler: (draft: ImageModeConfig) => void): void;
  updateSettingsTree(): void;
  labelPool: LabelPool;
  messageHandler: IMessageHandler;
  addSettingsError(path: Path, errorId: string, errorMessage: string): void;
  removeSettingsError(path: Path, errorId: string): void;
}

/** For backwards compatibility with previously published type definitions, older studio versions, and webviz */
const LEGACY_ANNOTATION_SCHEMAS = new Set([
  "foxglove_msgs/ImageMarkerArray",
  "foxglove_msgs/msg/ImageMarkerArray",
  "studio_msgs/ImageMarkerArray",
  "studio_msgs/msg/ImageMarkerArray",
  "webviz_msgs/ImageMarkerArray",
]);

const ALL_SUPPORTED_ANNOTATION_SCHEMAS = new Set([
  ...IMAGE_ANNOTATIONS_DATATYPES,
  ...IMAGE_MARKER_DATATYPES,
  ...IMAGE_MARKER_ARRAY_DATATYPES,
  ...LEGACY_ANNOTATION_SCHEMAS,
]);

/**
 * This class handles settings and rendering for ImageAnnotations/ImageMarkers.
 */
export class ImageAnnotations extends THREE.Object3D {
  #context: ImageAnnotationsContext;

  #renderablesByChannel = new Map<ChannelId, RenderableStreamAnnotations>();
  #cameraModel?: ICameraModel;

  #scale: number;
  #canvasWidth: number;
  #canvasHeight: number;
  #pixelRatio: number;

  public supportedAnnotationSchemas = ALL_SUPPORTED_ANNOTATION_SCHEMAS;

  public constructor(context: ImageAnnotationsContext) {
    super();
    this.#context = context;
    this.#scale = context.initialScale;
    this.#canvasWidth = context.initialCanvasWidth;
    this.#canvasHeight = context.initialCanvasHeight;
    this.#pixelRatio = context.initialPixelRatio;
    context.messageHandler.addListener(this.#updateFromMessageState);
  }

  public getSubscriptions(): readonly AnyRendererSubscription[] {
    return [
      {
        type: "schema",
        schemaNames: ALL_SUPPORTED_ANNOTATION_SCHEMAS,
        subscription: {
          handler: this.#context.messageHandler.handleAnnotations,
          filterQueue: this.#filterMessageQueue.bind(this),
        },
      },
    ];
  }

  public handleStreamsChanged(streams: readonly RenderStream[] | undefined): void {
    if (!streams) {
      return;
    }
    const availableAnnotationChannelIds = filterMap(streams, (stream) => {
      if (streamIsConvertibleToSchema(stream, ALL_SUPPORTED_ANNOTATION_SCHEMAS)) {
        return stream.channelId;
      }
      return undefined;
    });

    this.#context.messageHandler.setAvailableAnnotationChannels(availableAnnotationChannelIds);
  }

  #filterMessageQueue<T>(msgs: MessageEvent<T>[]): MessageEvent<T>[] {
    // if sync annotations not active, only take the last message for each stream
    if (this.#context.config().synchronize !== true) {
      return latestMessagePerStream(msgs);
    }
    return msgs;
  }

  public dispose(): void {
    for (const renderable of this.#renderablesByChannel.values()) {
      renderable.dispose();
    }
    this.children.length = 0;
    this.#renderablesByChannel.clear();
  }

  /** Called when seeking or a new data source is loaded.  */
  public removeAllRenderables(): void {
    for (const renderable of this.#renderablesByChannel.values()) {
      renderable.dispose();
      this.remove(renderable);
    }
    this.#renderablesByChannel.clear();
  }

  public updateScale(
    scale: number,
    canvasWidth: number,
    canvasHeight: number,
    pixelRatio: number,
  ): void {
    this.#scale = scale;
    this.#canvasWidth = canvasWidth;
    this.#canvasHeight = canvasHeight;
    this.#pixelRatio = pixelRatio;
    for (const renderable of this.#renderablesByChannel.values()) {
      renderable.setScale(scale, canvasWidth, canvasHeight, pixelRatio);
      renderable.update();
    }
  }

  public updateCameraModel(cameraModel: ICameraModel): void {
    this.#cameraModel = cameraModel;
    for (const renderable of this.#renderablesByChannel.values()) {
      renderable.setCameraModel(cameraModel);
      renderable.update();
    }
  }

  #updateFromMessageState = (newState: MessageRenderState) => {
    if (newState.annotationsByChannel != undefined) {
      for (const { originalMessage, annotations } of newState.annotationsByChannel.values()) {
        this.#handleMessage(originalMessage, annotations);

        // Hide any remaining errors for annotations we are able to render
        this.#context.removeSettingsError(
          this.#settingsPath(
            this.#context.getMessageChannelId?.(originalMessage) ?? originalMessage.topic,
          ),
          MISSING_SYNCHRONIZED_ANNOTATION,
        );
      }
    }
    for (const channelId of newState.presentAnnotationChannelIds ?? []) {
      // Even if a full synchronized set is not found, hide errors for annotations that were present
      this.#context.removeSettingsError(
        this.#settingsPath(channelId),
        MISSING_SYNCHRONIZED_ANNOTATION,
      );
    }
    for (const channelId of newState.missingAnnotationChannelIds ?? []) {
      this.#context.addSettingsError(
        this.#settingsPath(channelId),
        MISSING_SYNCHRONIZED_ANNOTATION,
        "Waiting for annotation message with timestamp matching image. Turn off “Sync annotations” to display annotations regardless of timestamp.",
      );
    }
    if (newState.missingAnnotationChannelIds) {
      this.removeAllRenderables();
    }
  };

  #handleMessage(
    messageEvent: MessageEvent<FoxgloveImageAnnotations | RosImageMarker | RosImageMarkerArray>,
    annotations: Annotation[],
  ) {
    let renderable = this.#renderablesByChannel.get(
      (this.#context.getMessageChannelId?.(messageEvent) ?? messageEvent.topic) as ChannelId,
    );
    if (!renderable) {
      renderable = new RenderableStreamAnnotations(messageEvent.topic, this.#context.labelPool);
      renderable.setScale(this.#scale, this.#canvasWidth, this.#canvasHeight, this.#pixelRatio);
      renderable.setCameraModel(this.#cameraModel);
      this.#renderablesByChannel.set(
        (this.#context.getMessageChannelId?.(messageEvent) ?? messageEvent.topic) as ChannelId,
        renderable,
      );
      this.add(renderable);
    }

    renderable.setOriginalMessage(messageEvent.message);
    renderable.setAnnotations(annotations);
    renderable.update();
  }

  #handleSettingsAction(action: SettingsTreeAction): void {
    if (action.action !== "update" || action.payload.path.length < 2) {
      return;
    }
    const { value, path } = action.payload;
    const category = path[0];
    if (category !== "imageAnnotations" && category !== "topics") {
      return;
    }
    const { channelId, fields } = this.#context.settingsPathInfo?.(path) ?? {
      channelId: path[1]!,
      fields: path.slice(2),
    };
    if (channelId != undefined && fields[0] === "visible" && typeof value === "boolean") {
      const annotationChannelId = channelId as ChannelId;
      this.#handleStreamVisibilityChange(annotationChannelId, value);
    }
    this.#context.updateSettingsTree();
  }

  #handleStreamVisibilityChange(
    channelId: ChannelId,
    visible: boolean, // eslint-disable-line @lichtblick/no-boolean-parameters
  ): void {
    if (this.#context.setStreamVisibility != undefined) {
      this.#context.setStreamVisibility(channelId, { visible });
    } else {
      this.#context.updateConfig((draft) => {
        draft.annotations ??= {};
        const settings = (draft.annotations[channelId] ??= {});
        settings.visible = visible;
      });
    }
    this.#context.messageHandler.setConfig(this.#context.config());
    const renderable = this.#renderablesByChannel.get(channelId);
    if (renderable) {
      renderable.visible = visible;
    }
  }

  #settingsPath(channelId: string): string[] {
    return this.#context.settingsPath?.(channelId) ?? ["imageAnnotations", channelId];
  }

  public settingsNodes(): SettingsTreeEntry[] {
    const entries: SettingsTreeEntry[] = [];

    entries.push({
      path: ["imageAnnotations"],
      node: {
        label: t("threeDee:imageAnnotations"),
        enableVisibilityFilter: true,
        defaultExpansionState: "expanded",
      },
    });
    const config = this.#context.config();

    const annotationStreams = this.#context
      .streams()
      .filter((stream) => streamIsConvertibleToSchema(stream, ALL_SUPPORTED_ANNOTATION_SCHEMAS));

    // Sort annotation topics with prefixes matching the image topic to the top.
    if (config.imageTopic) {
      const imageTopic =
        this.#context.streams().find((stream) => stream.channelId === config.imageTopic)?.topic ??
        config.imageTopic;
      sortPrefixMatchesToFront(annotationStreams, imageTopic, (topic) => topic.topic);
    }

    for (const stream of annotationStreams) {
      const settings = config.annotations?.[stream.channelId];
      const node: SettingsTreeEntry["node"] = {
        label: this.#context.streamLabel?.(stream.channelId) ?? stream.channelId,
        visible: settings?.visible ?? false,
        handler: this.#handleSettingsAction.bind(this),
      };
      entries.push(
        this.#context.settingsEntry?.(stream.channelId, node) ?? {
          path: this.#settingsPath(stream.channelId),
          node,
        },
      );
    }
    return entries;
  }
}
