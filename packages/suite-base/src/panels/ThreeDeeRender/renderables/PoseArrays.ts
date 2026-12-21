// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { PosesInFrame } from "@foxglove/schemas";
import { t } from "i18next";
import * as _ from "lodash-es";
import * as THREE from "three";

import { toNanoSec } from "@lichtblick/rostime";
import { SettingsTreeAction, SettingsTreeFields, Topic } from "@lichtblick/suite";
import type { RosValue } from "@lichtblick/suite-base/players/types";

import { Axis, AXIS_LENGTH } from "./Axis";
import { createArrowMarker } from "./Poses";
import type { AnyRendererSubscription, IRenderer } from "../IRenderer";
import { BaseUserData, Renderable } from "../Renderable";
import {
  latestMessagePerStream,
  PartialMessage,
  PartialMessageEvent,
  SceneExtension,
} from "../SceneExtension";
import { SettingsTreeEntry } from "../SettingsManager";
import { makeRgba, rgbaGradient, rgbaToCssString, stringToRgba } from "../color";
import { POSES_IN_FRAME_DATATYPES } from "../foxglove";
import { normalizeHeader, normalizePose, normalizeTime } from "../normalizeMessages";
import {
  PoseArray,
  POSE_ARRAY_DATATYPES,
  ColorRGBA,
  NAV_PATH_DATATYPES,
  Marker,
  NavPath,
  MarkerType,
  MarkerAction,
} from "../ros";
import {
  BaseSettings,
  fieldGradient,
  fieldLineWidth,
  fieldScaleVec3,
  fieldSize,
} from "../settings";
import { streamIsConvertibleToSchema } from "../streamIsConvertibleToSchema";
import { makePose, Pose } from "../transforms";
import { RenderableArrow } from "./markers/RenderableArrow";
import { RenderableLineStrip } from "./markers/RenderableLineStrip";

type GradientRgba = [ColorRGBA, ColorRGBA];
type Gradient = [string, string];
type DisplayType = "axis" | "arrow" | "line";

export type LayerSettingsPoseArray = BaseSettings & {
  type: DisplayType;
  axisScale: number;
  arrowScale: [number, number, number];
  lineWidth: number;
  gradient: Gradient;
};

const DEFAULT_TYPE: DisplayType = "axis";
const DEFAULT_AXIS_SCALE = AXIS_LENGTH;
const DEFAULT_ARROW_SCALE: THREE.Vector3Tuple = [1, 0.15, 0.15];
const DEFAULT_LINE_WIDTH = 0.2;
const DEFAULT_GRADIENT: GradientRgba = [
  { r: 124 / 255, g: 107 / 255, b: 1, a: 1 },
  { r: 124 / 255, g: 107 / 255, b: 1, a: 0.5 },
];

const MISMATCHED_FRAME_ID = "MISMATCHED_FRAME_ID";

const TIME_ZERO = { sec: 0, nsec: 0 };
const COLOR_WHITE = { r: 1, g: 1, b: 1, a: 1 };

const DEFAULT_GRADIENT_STR: Gradient = [
  rgbaToCssString(DEFAULT_GRADIENT[0]),
  rgbaToCssString(DEFAULT_GRADIENT[1]),
];

const DEFAULT_SETTINGS: LayerSettingsPoseArray = {
  visible: false,
  type: DEFAULT_TYPE,
  axisScale: DEFAULT_AXIS_SCALE,
  arrowScale: DEFAULT_ARROW_SCALE,
  lineWidth: DEFAULT_LINE_WIDTH,
  gradient: DEFAULT_GRADIENT_STR,
};

const tempColor1 = makeRgba();
const tempColor2 = makeRgba();
const tempColor3 = makeRgba();

export type PoseArrayUserData = BaseUserData & {
  settings: LayerSettingsPoseArray;
  streamId: string;
  poseArrayMessage: PoseArray;
  originalMessage: Record<string, RosValue>;
  axes: Axis[];
  arrows: RenderableArrow[];
  lineStrip?: RenderableLineStrip;
};

export class PoseArrayRenderable extends Renderable<PoseArrayUserData> {
  public override dispose(): void {
    this.userData.axes.forEach((axis) => {
      axis.dispose();
    });
    this.userData.arrows.forEach((arrow) => {
      arrow.dispose();
    });
    this.userData.lineStrip?.dispose();
    super.dispose();
  }

  public override details(): Record<string, RosValue> {
    return this.userData.originalMessage;
  }

  public removeArrows(): void {
    for (const arrow of this.userData.arrows) {
      this.remove(arrow);
      arrow.dispose();
    }
    this.userData.arrows.length = 0;
  }

  public removeAxes(): void {
    for (const axis of this.userData.axes) {
      this.remove(axis);
      axis.dispose();
    }
    this.userData.axes.length = 0;
  }

  public removeLineStrip(): void {
    if (this.userData.lineStrip) {
      this.remove(this.userData.lineStrip);
      this.userData.lineStrip.dispose();
      this.userData.lineStrip = undefined;
    }
  }
}

export class PoseArrays extends SceneExtension<PoseArrayRenderable> {
  public static extensionId = "foxglove.PoseArrays";
  public constructor(renderer: IRenderer, name: string = PoseArrays.extensionId) {
    super(name, renderer);
  }

  public override getSubscriptions(): readonly AnyRendererSubscription[] {
    return [
      {
        type: "schema",
        schemaNames: POSE_ARRAY_DATATYPES,
        subscription: { handler: this.#handlePoseArray, filterQueue: latestMessagePerStream },
      },
      {
        type: "schema",
        schemaNames: POSES_IN_FRAME_DATATYPES,
        subscription: { handler: this.#handlePosesInFrame, filterQueue: latestMessagePerStream },
      },
      {
        type: "schema",
        schemaNames: NAV_PATH_DATATYPES,
        subscription: { handler: this.#handleNavPath, filterQueue: latestMessagePerStream },
      },
    ];
  }

  public override settingsNodes(): SettingsTreeEntry[] {
    const settingsByChannel = this.renderer.getStreamSettingsByChannel();
    const handler = this.handleSettingsAction;
    const entries: SettingsTreeEntry[] = [];
    for (const stream of this.renderer.renderStreams) {
      if (
        !(
          streamIsConvertibleToSchema(stream, POSE_ARRAY_DATATYPES) ||
          streamIsConvertibleToSchema(stream, NAV_PATH_DATATYPES) ||
          streamIsConvertibleToSchema(stream, POSES_IN_FRAME_DATATYPES)
        )
      ) {
        continue;
      }
      const config = (settingsByChannel.get(stream.channelId) ??
        {}) as Partial<LayerSettingsPoseArray>;
      const displayType = config.type ?? getDefaultType(stream);
      const { axisScale, lineWidth } = config;
      const arrowScale = config.arrowScale ?? DEFAULT_ARROW_SCALE;
      const gradient = config.gradient ?? DEFAULT_GRADIENT_STR;

      const fields: SettingsTreeFields = {
        type: {
          label: t("threeDee:type"),
          input: "select",
          options: [
            { label: t("threeDee:poseDisplayTypeAxis"), value: "axis" },
            { label: t("threeDee:poseDisplayTypeArrow"), value: "arrow" },
            { label: t("threeDee:poseDisplayTypeLine"), value: "line" },
          ],
          value: displayType,
        },
      };
      switch (displayType) {
        case "axis":
          fields["axisScale"] = fieldSize(t("threeDee:scale"), axisScale, DEFAULT_AXIS_SCALE);
          break;
        case "arrow":
          fields["arrowScale"] = fieldScaleVec3(t("threeDee:scale"), arrowScale);
          break;
        case "line":
          fields["lineWidth"] = fieldLineWidth(
            t("threeDee:lineWidth"),
            lineWidth,
            DEFAULT_LINE_WIDTH,
          );
          break;
      }

      // Axis does not currently support gradients. This could possibly be done with tinting
      if (displayType !== "axis") {
        fields["gradient"] = fieldGradient(t("threeDee:gradient"), gradient);
      }

      entries.push(
        this.renderer.streamSettingsEntry(stream.channelId, {
          label: this.renderer.getStreamLabel(stream.channelId),
          icon: streamIsConvertibleToSchema(stream, NAV_PATH_DATATYPES) ? "Timeline" : "Flag",
          fields,
          visible: config.visible ?? DEFAULT_SETTINGS.visible,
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

    this.saveSetting(path, action.payload.value);

    // Update the renderable

    const renderable = this.renderables.get(channelId);
    if (renderable) {
      const settings = this.renderer.getStreamSettings(channelId);
      const defaultType = {
        type: getDefaultType(
          this.renderer.renderStreams.find((entry) => entry.channelId === channelId),
        ),
      };
      this.#updatePoseArrayRenderable(
        renderable,
        renderable.userData.poseArrayMessage,
        renderable.userData.originalMessage,
        renderable.userData.receiveTime,
        { ...DEFAULT_SETTINGS, ...defaultType, ...settings },
      );
    }
  };

  #handlePoseArray = (messageEvent: PartialMessageEvent<PoseArray>): void => {
    const poseArrayMessage = normalizePoseArray(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    this.#addPoseArray(
      this.renderer.getRenderStreamId(messageEvent),
      poseArrayMessage,
      messageEvent.message,
      receiveTime,
    );
  };

  #handleNavPath = (messageEvent: PartialMessageEvent<NavPath>): void => {
    if (!validateNavPath(messageEvent, this.renderer)) {
      return;
    }

    const poseArrayMessage = normalizeNavPathToPoseArray(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    this.#addPoseArray(
      this.renderer.getRenderStreamId(messageEvent),
      poseArrayMessage,
      messageEvent.message,
      receiveTime,
    );
  };

  #handlePosesInFrame = (messageEvent: PartialMessageEvent<PosesInFrame>): void => {
    const poseArrayMessage = normalizePosesInFrameToPoseArray(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);
    this.#addPoseArray(
      this.renderer.getRenderStreamId(messageEvent),
      poseArrayMessage,
      messageEvent.message,
      receiveTime,
    );
  };

  #addPoseArray(
    channelId: string,
    poseArrayMessage: PoseArray,
    originalMessage: Record<string, RosValue>,
    receiveTime: bigint,
  ): void {
    let renderable = this.renderables.get(channelId);
    if (!renderable) {
      // Set the initial settings from default values merged with any user settings
      const userSettings = this.renderer.getStreamSettings(channelId);
      const defaultType = {
        type: getDefaultType(
          this.renderer.renderStreams.find((entry) => entry.channelId === channelId),
        ),
      };
      const settings = { ...DEFAULT_SETTINGS, ...defaultType, ...userSettings };

      renderable = new PoseArrayRenderable(channelId, this.renderer, {
        receiveTime,
        messageTime: toNanoSec(poseArrayMessage.header.stamp),
        frameId: this.renderer.normalizeFrameId(poseArrayMessage.header.frame_id),
        pose: makePose(),
        settingsPath: this.renderer.getStreamSettingsPath(channelId),
        settings,
        streamId: channelId,
        poseArrayMessage,
        originalMessage,
        axes: [],
        arrows: [],
      });

      this.add(renderable);
      this.renderables.set(channelId, renderable);
    }

    this.#updatePoseArrayRenderable(
      renderable,
      poseArrayMessage,
      originalMessage,
      receiveTime,
      renderable.userData.settings,
    );
  }

  #createAxesToMatchPoses(
    renderable: PoseArrayRenderable,
    poseArray: PoseArray,
    channelId: string,
  ): void {
    const scale = renderable.userData.settings.axisScale * (1 / AXIS_LENGTH);

    // Update the scale and visibility of existing AxisRenderables as needed
    const existingUpdateCount = Math.min(renderable.userData.axes.length, poseArray.poses.length);
    for (let i = 0; i < existingUpdateCount; i++) {
      const axis = renderable.userData.axes[i]!;
      axis.visible = true;
      axis.scale.set(scale, scale, scale);
    }

    // Create any AxisRenderables as needed
    for (let i = renderable.userData.axes.length; i < poseArray.poses.length; i++) {
      const axis = new Axis(channelId, this.renderer);
      renderable.userData.axes.push(axis);
      renderable.add(axis);

      // Set the scale for each new axis
      axis.scale.set(scale, scale, scale);
    }

    // Hide any AxisRenderables as needed
    for (let i = poseArray.poses.length; i < renderable.userData.axes.length; i++) {
      const axis = renderable.userData.axes[i]!;
      axis.visible = false;
    }
  }

  #createArrowsToMatchPoses(
    renderable: PoseArrayRenderable,
    poseArray: PoseArray,
    channelId: string,
    colorStart: ColorRGBA,
    colorEnd: ColorRGBA,
  ): void {
    // Generate a Marker with the right scale and color
    const createArrowMarkerFromIndex = (i: number): Marker => {
      const color = rgbaGradient(
        tempColor3,
        colorStart,
        colorEnd,
        i / (poseArray.poses.length - 1),
      );
      return createArrowMarker(renderable.userData.settings.arrowScale, color);
    };

    // Update the arrowMarker of existing RenderableArrow as needed
    const existingUpdateCount = Math.min(renderable.userData.arrows.length, poseArray.poses.length);
    for (let i = 0; i < existingUpdateCount; i++) {
      const arrowMarker = createArrowMarkerFromIndex(i);
      const arrow = renderable.userData.arrows[i]!;
      arrow.visible = true;
      arrow.update(arrowMarker, undefined);
    }

    // Create any RenderableArrow as needed
    for (let i = renderable.userData.arrows.length; i < poseArray.poses.length; i++) {
      const arrowMarker = createArrowMarkerFromIndex(i);
      const arrow = new RenderableArrow(channelId, arrowMarker, undefined, this.renderer);
      renderable.userData.arrows.push(arrow);
      renderable.add(arrow);
    }

    // Hide any RenderableArrow as needed
    for (let i = poseArray.poses.length; i < renderable.userData.arrows.length; i++) {
      const arrow = renderable.userData.arrows[i]!;
      arrow.visible = false;
    }
  }

  #updatePoseArrayRenderable(
    renderable: PoseArrayRenderable,
    poseArrayMessage: PoseArray,
    originalMessage: Record<string, RosValue>,
    receiveTime: bigint,
    settings: LayerSettingsPoseArray,
  ): void {
    renderable.userData.receiveTime = receiveTime;
    renderable.userData.messageTime = toNanoSec(poseArrayMessage.header.stamp);
    renderable.userData.frameId = this.renderer.normalizeFrameId(poseArrayMessage.header.frame_id);
    renderable.userData.poseArrayMessage = poseArrayMessage;
    renderable.userData.originalMessage = originalMessage;

    const { streamId: topic, settings: prevSettings } = renderable.userData;
    const axisOrArrowSettingsChanged =
      settings.type !== prevSettings.type ||
      settings.axisScale !== prevSettings.axisScale ||
      !_.isEqual(settings.arrowScale, prevSettings.arrowScale) ||
      !_.isEqual(settings.gradient, prevSettings.gradient) ||
      (renderable.userData.arrows.length === 0 && renderable.userData.axes.length === 0);

    renderable.userData.settings = settings;

    const colorStart = stringToRgba(tempColor1, settings.gradient[0]);
    const colorEnd = stringToRgba(tempColor2, settings.gradient[1]);

    if (axisOrArrowSettingsChanged) {
      switch (renderable.userData.settings.type) {
        case "axis":
          renderable.removeArrows();
          renderable.removeLineStrip();
          break;
        case "arrow":
          renderable.removeAxes();
          renderable.removeLineStrip();
          break;
        case "line":
          {
            renderable.removeArrows();
            renderable.removeAxes();

            const lineStripMarker = createLineStripMarker(
              poseArrayMessage,
              settings.lineWidth,
              colorStart,
              colorEnd,
            );

            // Create a RenderableLineStrip if needed
            if (!renderable.userData.lineStrip) {
              const lineStrip = new RenderableLineStrip(
                topic,
                lineStripMarker,
                undefined,
                this.renderer,
              );
              renderable.userData.lineStrip = lineStrip;
              renderable.add(lineStrip);
            }

            renderable.userData.lineStrip.update(lineStripMarker, undefined);
          }
          break;
      }
    }

    // Update the pose for each pose renderable
    switch (settings.type) {
      case "axis":
        this.#createAxesToMatchPoses(renderable, poseArrayMessage, topic);
        for (let i = 0; i < poseArrayMessage.poses.length; i++) {
          setObjectPose(renderable.userData.axes[i]!, poseArrayMessage.poses[i]!);
        }
        break;
      case "arrow":
        this.#createArrowsToMatchPoses(renderable, poseArrayMessage, topic, colorStart, colorEnd);
        for (let i = 0; i < poseArrayMessage.poses.length; i++) {
          setObjectPose(renderable.userData.arrows[i]!, poseArrayMessage.poses[i]!);
        }
        break;
      case "line": {
        const lineStripMarker = createLineStripMarker(
          poseArrayMessage,
          settings.lineWidth,
          colorStart,
          colorEnd,
        );
        renderable.userData.lineStrip?.update(lineStripMarker, undefined);
        break;
      }
    }
  }
}

function getDefaultType(topic: Pick<Topic, "schemaName"> | undefined): DisplayType {
  return topic != undefined && NAV_PATH_DATATYPES.has(topic.schemaName) ? "line" : DEFAULT_TYPE;
}

function setObjectPose(object: THREE.Object3D, pose: Pose): void {
  const p = pose.position;
  const q = pose.orientation;
  object.position.set(p.x, p.y, p.z);
  object.quaternion.set(q.x, q.y, q.z, q.w);
  object.updateMatrix();
}

function createLineStripMarker(
  message: PoseArray,
  lineWidth: number,
  colorStart: ColorRGBA,
  colorEnd: ColorRGBA,
): Marker {
  // Create a gradient of colors for the line strip
  const colors: ColorRGBA[] = [];
  for (let i = 0; i < message.poses.length; i++) {
    colors.push(rgbaGradient(makeRgba(), colorStart, colorEnd, i / (message.poses.length - 1)));
  }

  return {
    header: message.header,
    ns: "",
    id: 0,
    type: MarkerType.LINE_STRIP,
    action: MarkerAction.ADD,
    pose: makePose(),
    scale: { x: lineWidth, y: 1, z: 1 },
    color: COLOR_WHITE,
    lifetime: TIME_ZERO,
    frame_locked: true,
    points: message.poses.map((pose) => pose.position),
    colors,
    text: "",
    mesh_resource: "",
    mesh_use_embedded_materials: false,
  };
}

function normalizePoseArray(poseArray: PartialMessage<PoseArray>): PoseArray {
  return {
    header: normalizeHeader(poseArray.header),
    poses: poseArray.poses?.map((p) => normalizePose(p)) ?? [],
  };
}

function normalizeNavPathToPoseArray(navPath: PartialMessage<NavPath>): PoseArray {
  return {
    header: normalizeHeader(navPath.header),
    poses: navPath.poses?.map((p) => normalizePose(p?.pose)) ?? [],
  };
}

function normalizePosesInFrameToPoseArray(poseArray: PartialMessage<PosesInFrame>): PoseArray {
  return {
    header: { stamp: normalizeTime(poseArray.timestamp), frame_id: poseArray.frame_id ?? "" },
    poses: poseArray.poses?.map(normalizePose) ?? [],
  };
}

function validateNavPath(messageEvent: PartialMessageEvent<NavPath>, renderer: IRenderer): boolean {
  const { message: navPath } = messageEvent;
  const channelId = renderer.getRenderStreamId(messageEvent);
  if (navPath.poses) {
    const baseFrameId = renderer.normalizeFrameId(navPath.header?.frame_id ?? "");
    for (const pose of navPath.poses) {
      const curFrameId = renderer.normalizeFrameId(pose?.header?.frame_id ?? "");
      if (baseFrameId !== curFrameId) {
        renderer.settings.errors.add(
          renderer.getStreamSettingsPath(channelId),
          MISMATCHED_FRAME_ID,
          `Path poses must all have the same frame_id. "${baseFrameId}" != "${curFrameId}"`,
        );
        return false;
      }
    }
  }
  return true;
}
