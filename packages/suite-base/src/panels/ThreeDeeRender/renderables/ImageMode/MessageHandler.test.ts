// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  CameraCalibration,
  ImageAnnotations,
  PointsAnnotation,
  RawImage,
  TextAnnotation,
} from "@foxglove/schemas";
import * as _ from "lodash-es";
import { DeepPartial } from "ts-essentials";

import { fromNanoSec } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite";
import { HUDItemManager } from "@lichtblick/suite-base/panels/ThreeDeeRender/HUDItemManager";
import {
  MessageHandler,
  WAITING_FOR_BOTH_HUD_ITEM,
  WAITING_FOR_CALIBRATION_HUD_ITEM,
  WAITING_FOR_IMAGE_EMPTY_HUD_ITEM,
  WAITING_FOR_IMAGE_NOTICE_HUD_ITEM,
  WAITING_FOR_SYNC_EMPTY_HUD_ITEM,
  WAITING_FOR_SYNC_NOTICE_HUD_ITEM,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/renderables/ImageMode/MessageHandler";
import { messageChannelId } from "@lichtblick/suite-base/util/channels";

import { PartialMessageEvent } from "../../SceneExtension";

function wrapInMessageEvent<T>(
  topic: string,
  schema: string,
  time: bigint,
  message?: T | Partial<T>,
): PartialMessageEvent<T> {
  return {
    message: (message ?? {}) as DeepPartial<T>,
    topic,
    schemaName: schema,
    receiveTime: fromNanoSec(time),
    sizeInBytes: 0,
  };
}

describe("MessageHandler: synchronized = false", () => {
  it("retains annotations from different converters on the same topic", () => {
    const handler = new MessageHandler(
      { synchronize: false },
      new HUDItemManager(() => {}),
      messageChannelId,
    );
    const base = wrapInMessageEvent<ImageAnnotations>(
      "/annotations",
      "foxglove.ImageAnnotations",
      0n,
      createCircleAnnotations([0n]),
    ) as MessageEvent<ImageAnnotations>;
    const a = {
      ...base,
      channelId: "opaque-A",
      origin: { kind: "converted" as const, sourceSchemaName: "Objects", converterId: "A" },
    };
    const b = {
      ...base,
      channelId: "opaque-B",
      origin: { kind: "converted" as const, sourceSchemaName: "Objects", converterId: "B" },
    };
    handler.handleAnnotations(a);
    handler.handleAnnotations(b);
    const state = handler.getRenderStateAndUpdateHUD();
    expect(state.annotationsByChannel?.size).toBe(2);
    expect(state.annotationsByChannel?.get(messageChannelId(a))?.originalMessage).toBe(a);
    expect(state.annotationsByChannel?.get(messageChannelId(b))?.originalMessage).toBe(b);
  });

  it("should return an empty state if no messages are handled", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = { synchronize: false };
    const messageHandler = new MessageHandler(initConfig, hud);

    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state).toEqual({
      annotationsByChannel: new Map(),
    });
  });

  it("should have camera info if handled camera info", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = { synchronize: false, calibrationTopic: "exists" };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.cameraInfo).not.toBeUndefined();
    expect(_.sortBy(hud.getHUDItems(), (item) => item.id)).toEqual([
      WAITING_FOR_IMAGE_NOTICE_HUD_ITEM, // notice because camera info exists
    ]);
  });
  it("should have image if handled image", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: false, calibrationTopic: "info" },
      hud,
    );

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).not.toBeUndefined();
    expect(
      hud.getHUDItems().find((item) => item.id === WAITING_FOR_CALIBRATION_HUD_ITEM.id),
    ).toBeTruthy();
  });

  it("should have annotations if handled annotations", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: false,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );

    const annotation = createCircleAnnotations([0n]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.annotationsByChannel?.get("annotations")).not.toBeUndefined();
  });
  it("clears image if image topic changed", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = { synchronize: false, imageTopic: "image1" };
    const messageHandler = new MessageHandler(initConfig, hud);

    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    messageHandler.setConfig({ ...initConfig, imageTopic: "image2" });
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).toBeUndefined();
  });
  it("clears cameraInfo if calibration topic changed", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      calibrationTopic: "calibration1",
    };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration1",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    messageHandler.setConfig({ ...initConfig, calibrationTopic: "calibration2" });
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.cameraInfo).toBeUndefined();
  });
  it("clears cameraInfo if calibration set to undefined", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      calibrationTopic: "calibration1",
    };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration1",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    messageHandler.setConfig({ ...initConfig, calibrationTopic: undefined });
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.cameraInfo).toBeUndefined();
  });
  it("clears specific annotations if annotations subscriptions change", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      annotations: {
        annotations1: { visible: true },
        annotations2: { visible: true },
      },
    };
    const messageHandler = new MessageHandler(initConfig, hud);

    const annotation = createCircleAnnotations([0n]);
    const annotation1Message = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    const annotation2Message = wrapInMessageEvent(
      "annotations2",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotation1Message as MessageEvent<ImageAnnotations>);
    messageHandler.handleAnnotations(annotation2Message as MessageEvent<ImageAnnotations>);

    // annotations2 removed
    messageHandler.setConfig({
      ...initConfig,
      annotations: { annotations1: { visible: true }, annotations2: { visible: false } },
    });
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.annotationsByChannel?.get("annotations1")).not.toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations2")).toBeUndefined();
  });
  it("listener function called whenever a message is handled or when config changes", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      imageTopic: "image",
      calibrationTopic: "calibration",
      annotations: { annotations: { visible: true } },
    };
    const messageHandler = new MessageHandler(initConfig, hud);
    const listener = jest.fn();

    messageHandler.addListener(listener);

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);

    const annotation = createCircleAnnotations([0n]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    // annotations2 removed
    messageHandler.setConfig({ ...initConfig, annotations: { annotations: { visible: false } } });
    expect(listener).toHaveBeenCalledTimes(4);
  });
  it("should keep image and camera info if switching from unsync to sync to sync", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = { synchronize: false, imageTopic: "image", calibrationTopic: "calib" };
    const messageHandler = new MessageHandler(initConfig, hud);
    const listener = jest.fn();

    messageHandler.addListener(listener);
    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    expect(listener).toHaveBeenCalledTimes(2);

    messageHandler.setConfig({ ...initConfig, synchronize: true, calibrationTopic: "calib" });

    expect(listener).toHaveBeenCalledTimes(3);
    const state = messageHandler.getRenderStateAndUpdateHUD();
    expect(state.image).not.toBeUndefined();
    expect(state.cameraInfo).not.toBeUndefined();
  });
});

describe("MessageHandler: synchronized = true", () => {
  it("waits for each selected annotation channel when their topic and schema match", () => {
    const handler = new MessageHandler(
      { synchronize: true, annotations: { A: { visible: true }, B: { visible: true } } },
      new HUDItemManager(() => {}),
      messageChannelId,
    );
    handler.setAvailableAnnotationChannels(["A", "B"]);
    const image = wrapInMessageEvent<RawImage>("/camera", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(2n),
    });
    const base = wrapInMessageEvent<ImageAnnotations>(
      "/camera",
      "foxglove.ImageAnnotations",
      0n,
      createCircleAnnotations([2n]),
    ) as MessageEvent<ImageAnnotations>;
    const a = { ...base, channelId: "A" };
    const b = { ...base, channelId: "B" };
    handler.handleRawImage(image);
    handler.handleAnnotations(a);
    expect(handler.getRenderStateAndUpdateHUD().image).toBeUndefined();
    handler.handleAnnotations(b);
    const state = handler.getRenderStateAndUpdateHUD();
    expect(state.image).toMatchObject(image);
    expect(state.annotationsByChannel?.get("A")?.originalMessage).toBe(a);
    expect(state.annotationsByChannel?.get("B")?.originalMessage).toBe(b);
  });

  it("handles and shows camera info in state", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: true, calibrationTopic: "calibration" },
      hud,
    );

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.cameraInfo).not.toBeUndefined();
  });

  it("handles and shows image in state with no active annotations", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler({ synchronize: true }, hud);

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).not.toBeUndefined();
  });

  it("does not show state with annotations if only handled annotations", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );

    const annotation = createCircleAnnotations([0n]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.annotationsByChannel?.get("annotations")).toBeUndefined();
    expect(state.presentAnnotationChannelIds).toBeUndefined();
    expect(state.missingAnnotationChannelIds).toBeUndefined();
  });

  it("shows state with image and annotations if they have the same timestamp", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation = createCircleAnnotations([time]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).not.toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations")).not.toBeUndefined();
    expect(state.presentAnnotationChannelIds).toBeUndefined();
    expect(state.missingAnnotationChannelIds).toBeUndefined();
  });

  it("shows state without image and annotations if they have different header timestamps", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: {
          annotations1: { visible: true },
          annotations2: { visible: true },
        },
      },
      hud,
    );
    messageHandler.setAvailableAnnotationChannels(["annotations1", "annotations2"]);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation1 = createCircleAnnotations([time]);
    const annotationMessage1 = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation1,
    );
    const annotation2 = createCircleAnnotations([time + 1n]);
    const annotationMessage2 = wrapInMessageEvent(
      "annotations2",
      "foxglove.ImageAnnotations",
      0n,
      annotation2,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage1 as MessageEvent<ImageAnnotations>);
    messageHandler.handleAnnotations(annotationMessage2 as MessageEvent<ImageAnnotations>);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations1")).toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations2")).toBeUndefined();
    expect(state.presentAnnotationChannelIds).toEqual(["annotations1"]);
    expect(state.missingAnnotationChannelIds).toEqual(["annotations2"]);
  });

  it("shows state with image and annotation if one of two visible image annotation topics is unavailable", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: {
          annotations1: { visible: true },
          annotations2: { visible: true },
        },
      },
      hud,
    );
    messageHandler.setAvailableAnnotationChannels(["annotations1"]);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation1 = createCircleAnnotations([time]);
    const annotationMessage1 = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation1,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage1 as MessageEvent<ImageAnnotations>);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).not.toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations1")).not.toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations2")).toBeUndefined();
    expect(state.presentAnnotationChannelIds).toBeUndefined();
    expect(state.missingAnnotationChannelIds).toBeUndefined();
  });
  it("shows most recent image and annotations with same timestamps", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );
    let time = 2n;

    let image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    let annotation = createCircleAnnotations([time]);
    let annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    time = 4n;

    image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 1n, {
      timestamp: fromNanoSec(time),
    });

    annotation = createCircleAnnotations([time]);
    annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      1n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect((state.image?.message as RawImage).timestamp).toEqual(fromNanoSec(time));
    expect(state.annotationsByChannel?.get("annotations")?.annotations[0]?.stamp).toEqual(
      fromNanoSec(time),
    );
  });

  it("shows most older image and annotations with same timestamps if newer messages have different timestamps", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );
    messageHandler.setAvailableAnnotationChannels(["annotations"]);

    const time = 2n;

    let image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    let annotation = createCircleAnnotations([time]);
    let annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    // different timestamp messages
    image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 1n, {
      timestamp: fromNanoSec(3n),
    });

    annotation = createCircleAnnotations([4n]);
    annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      1n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect((state.image?.message as RawImage).timestamp).toEqual(fromNanoSec(time));
    expect(state.annotationsByChannel?.get("annotations")?.annotations[0]?.stamp).toEqual(
      fromNanoSec(time),
    );
  });

  it("does not show image in state if it hasn't received requisite annotations at same timestamp", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations1: { visible: true }, annotations2: { visible: true } },
      },
      hud,
    );
    messageHandler.setAvailableAnnotationChannels(["annotations1", "annotations2"]);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation = createCircleAnnotations([time]);
    const annotationMessage = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.image).toBeUndefined();
    expect(state.annotationsByChannel).toBeUndefined();
  });

  it("clears image when image topic changed", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      imageTopic: "image1",
      synchronize: true,
      annotations: { annotations: { visible: true } },
    };
    const messageHandler = new MessageHandler(initConfig, hud);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation = createCircleAnnotations([time]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);
    messageHandler.setConfig({ ...initConfig, imageTopic: "image2" });
    const state = messageHandler.getRenderStateAndUpdateHUD();
    expect(state.image).toBeUndefined();
  });
  it("clears specific annotations if annotations subscriptions change", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: true,
      imageTopic: "image",
      calibrationTopic: "calibration",
      annotations: {
        annotations1: { visible: true },
        annotations2: { visible: true },
      },
    };
    const messageHandler = new MessageHandler(initConfig, hud);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    messageHandler.handleRawImage(image);

    const annotation = createCircleAnnotations([time]);
    const annotation1Message = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    const annotation2Message = wrapInMessageEvent(
      "annotations2",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotation1Message as MessageEvent<ImageAnnotations>);
    messageHandler.handleAnnotations(annotation2Message as MessageEvent<ImageAnnotations>);

    // annotations2 removed
    messageHandler.setConfig({
      ...initConfig,
      annotations: { annotations1: { visible: true }, annotations2: { visible: false } },
      calibrationTopic: "calibration",
    });
    const state = messageHandler.getRenderStateAndUpdateHUD();

    expect(state.annotationsByChannel?.get("annotations1")).not.toBeUndefined();
    expect(state.annotationsByChannel?.get("annotations2")).toBeUndefined();
  });
  it("listener function called whenever a message is handled or when config changes", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: true,
      imageTopic: "image",
      calibrationTopic: "calibration",
      annotations: { annotations: { visible: true } },
    };
    const messageHandler = new MessageHandler(initConfig, hud);
    const listener = jest.fn();

    messageHandler.addListener(listener);

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);

    const annotation = createCircleAnnotations([0n]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    // annotations2 removed
    messageHandler.setConfig({
      ...initConfig,
      annotations: { annotations: { visible: false } },
      calibrationTopic: "calibration",
    });
    expect(listener).toHaveBeenCalledTimes(4);
  });
});

describe("MessageHandler: hud item display", () => {
  it("init: waiting for images if no calibration topic specified", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler({ synchronize: false }, hud);

    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_IMAGE_EMPTY_HUD_ITEM]);
  });
  it("init: waiting for both if calibration topic specified", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: false, calibrationTopic: "exists" },
      hud,
    );

    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_BOTH_HUD_ITEM, WAITING_FOR_IMAGE_NOTICE_HUD_ITEM]);
  });
  it("waiting for image notice if calibration received", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: false, calibrationTopic: "exists" },
      hud,
    );

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_IMAGE_NOTICE_HUD_ITEM]);
  });
  it("is waiting for calibration if topic specified and image received", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: false, calibrationTopic: "info" },
      hud,
    );

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_CALIBRATION_HUD_ITEM]);
  });

  it("is waiting for image if image topic is changed after recieving image", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = { synchronize: false, imageTopic: "image1" };
    const messageHandler = new MessageHandler(initConfig, hud);

    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    messageHandler.setConfig({ ...initConfig, imageTopic: "image2" });
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_IMAGE_EMPTY_HUD_ITEM]);
  });

  it("shows waiting for Both if calibration topic changed after only receiving calibration message", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      calibrationTopic: "calibration1",
    };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration1",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    messageHandler.setConfig({ ...initConfig, calibrationTopic: "calibration2" });
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id").filter(
      (item) => item.displayType === "empty",
    );
    expect(hudItems).toEqual([WAITING_FOR_BOTH_HUD_ITEM]);
  });

  it("shows waiting for calibration if calibration topic changed after receiving both image and calibration messages", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      calibrationTopic: "calibration1",
    };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration1",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);

    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    messageHandler.setConfig({ ...initConfig, calibrationTopic: "calibration2" });

    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_CALIBRATION_HUD_ITEM]);
  });
  it("displays waiting for image after calibration is set to undefined", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = {
      synchronize: false,
      calibrationTopic: "calibration1",
    };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration1",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    messageHandler.setConfig({ ...initConfig, calibrationTopic: undefined });
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id").filter(
      ({ displayType }) => displayType === "empty",
    );
    expect(hudItems).toEqual([WAITING_FOR_IMAGE_EMPTY_HUD_ITEM]);
  });

  it("displays no info after receiving calibration and image", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: false, calibrationTopic: "calibration" },
      hud,
    );

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([]);
  });

  it("displays no info after receiving image when calibration topic is undefined", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      { synchronize: false, calibrationTopic: undefined },
      hud,
    );

    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([]);
  });
  it("displays no info after receiving image when synchronized is true", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler({ synchronize: true }, hud);

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([]);
  });

  it("displays waiting for image after receiving annotations when synced", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );

    const annotation = createCircleAnnotations([0n]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);

    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_IMAGE_EMPTY_HUD_ITEM]);
  });

  it("displays no info after receiving synced annotations and image", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: { annotations: { visible: true } },
      },
      hud,
    );
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation = createCircleAnnotations([time]);
    const annotationMessage = wrapInMessageEvent(
      "annotations",
      "foxglove.ImageAnnotations",
      0n,
      annotation,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage as MessageEvent<ImageAnnotations>);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([]);
  });

  it("displays waiting for sync empty state (calibration=None) after receiving image and annotations with mismatched timestamps", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: {
          annotations1: { visible: true },
          annotations2: { visible: true },
        },
      },
      hud,
    );
    messageHandler.setAvailableAnnotationChannels(["annotations1", "annotations2"]);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation1 = createCircleAnnotations([time]);
    const annotationMessage1 = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation1,
    );
    const annotation2 = createCircleAnnotations([time + 1n]);
    const annotationMessage2 = wrapInMessageEvent(
      "annotations2",
      "foxglove.ImageAnnotations",
      0n,
      annotation2,
    );

    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage1 as MessageEvent<ImageAnnotations>);
    messageHandler.handleAnnotations(annotationMessage2 as MessageEvent<ImageAnnotations>);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_SYNC_EMPTY_HUD_ITEM]);
  });

  it("displays waiting for sync empty state (calibrationTopic exists) after receiving image and annotations with mismatched timestamps", () => {
    const hud = new HUDItemManager(() => {});
    const messageHandler = new MessageHandler(
      {
        synchronize: true,
        annotations: {
          annotations1: { visible: true },
          annotations2: { visible: true },
        },
        calibrationTopic: "calibration",
      },
      hud,
    );
    messageHandler.setAvailableAnnotationChannels(["annotations1", "annotations2"]);
    const time = 2n;

    const image = wrapInMessageEvent<RawImage>("image", "foxglove.RawImage", 0n, {
      timestamp: fromNanoSec(time),
    });

    const annotation1 = createCircleAnnotations([time]);
    const annotationMessage1 = wrapInMessageEvent(
      "annotations1",
      "foxglove.ImageAnnotations",
      0n,
      annotation1,
    );
    const annotation2 = createCircleAnnotations([time + 1n]);
    const annotationMessage2 = wrapInMessageEvent(
      "annotations2",
      "foxglove.ImageAnnotations",
      0n,
      annotation2,
    );

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    messageHandler.handleRawImage(image);
    messageHandler.handleAnnotations(annotationMessage1 as MessageEvent<ImageAnnotations>);
    messageHandler.handleAnnotations(annotationMessage2 as MessageEvent<ImageAnnotations>);
    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([WAITING_FOR_SYNC_NOTICE_HUD_ITEM]);
  });

  it("displays no info after going from unsynced to synced and back", () => {
    const hud = new HUDItemManager(() => {});
    const initConfig = { synchronize: false, calibrationTopic: "calibration" };
    const messageHandler = new MessageHandler(initConfig, hud);

    const cameraInfo = wrapInMessageEvent<CameraCalibration>(
      "calibration",
      "foxglove.CameraCalibration",
      0n,
    );
    messageHandler.handleCameraInfo(cameraInfo);
    const image = wrapInMessageEvent<RawImage>("image1", "foxglove.RawImage", 0n);
    messageHandler.handleRawImage(image);

    messageHandler.setConfig({ ...initConfig, synchronize: true, calibrationTopic: "calibration" });
    messageHandler.setConfig({
      ...initConfig,
      synchronize: false,
      calibrationTopic: "calibration",
    });

    messageHandler.getRenderStateAndUpdateHUD();

    const hudItems = _.sortBy(hud.getHUDItems(), "id");
    expect(hudItems).toEqual([]);
  });
});
function createCircleAnnotations(atTimes: bigint[]): ImageAnnotations {
  return {
    circles: atTimes.map((time) => ({
      timestamp: fromNanoSec(time),
      position: { x: 20, y: 5 },
      diameter: 4,
      thickness: 1,
      fill_color: { r: 1, g: 0, b: 1, a: 1 },
      outline_color: { r: 1, g: 1, b: 0, a: 1 },
    })),
    points: [] as PointsAnnotation[],
    texts: [] as TextAnnotation[],
  };
}
