// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { t } from "i18next";

import { toNanoSec } from "@lichtblick/rostime";
import { SettingsTreeAction } from "@lichtblick/suite";

import { LayerSettingsMarker, StreamMarkers } from "./StreamMarkers";
import type { AnyRendererSubscription, IRenderer } from "../IRenderer";
import { SELECTED_ID_VARIABLE } from "../Renderable";
import { PartialMessage, PartialMessageEvent, SceneExtension } from "../SceneExtension";
import { SettingsTreeEntry, SettingsTreeNodeWithActionHandler } from "../SettingsManager";
import {
  normalizeColorRGBA,
  normalizeColorRGBAs,
  normalizeHeader,
  normalizePose,
  normalizeTime,
  normalizeVector3,
  normalizeVector3s,
} from "../normalizeMessages";
import { Marker, MarkerArray, MARKER_ARRAY_DATATYPES, MARKER_DATATYPES } from "../ros";
import { streamIsConvertibleToSchema } from "../streamIsConvertibleToSchema";
import { makePose } from "../transforms";

const DEFAULT_SETTINGS: LayerSettingsMarker = {
  visible: false,
  showOutlines: true,
  color: undefined,
  selectedIdVariable: undefined,
  namespaces: {},
};

export class Markers extends SceneExtension<StreamMarkers> {
  public static extensionId = "foxglove.Markers";
  public constructor(renderer: IRenderer, name: string = Markers.extensionId) {
    super(name, renderer);
  }
  public override getSubscriptions(): readonly AnyRendererSubscription[] {
    return [
      {
        type: "schema",
        schemaNames: MARKER_ARRAY_DATATYPES,
        subscription: { handler: this.#handleMarkerArray },
      },
      {
        type: "schema",
        schemaNames: MARKER_DATATYPES,
        subscription: { handler: this.#handleMarker },
      },
    ];
  }

  public override settingsNodes(): SettingsTreeEntry[] {
    const settingsByChannel = this.renderer.getStreamSettingsByChannel();
    const entries: SettingsTreeEntry[] = [];
    for (const stream of this.renderer.renderStreams) {
      if (
        !(
          streamIsConvertibleToSchema(stream, MARKER_ARRAY_DATATYPES) ||
          streamIsConvertibleToSchema(stream, MARKER_DATATYPES)
        )
      ) {
        continue;
      }
      const config = (settingsByChannel.get(stream.channelId) ??
        {}) as Partial<LayerSettingsMarker>;

      const node: SettingsTreeNodeWithActionHandler = {
        label: this.renderer.getStreamLabel(stream.channelId),
        icon: "Shapes",
        order: stream.topic.toLocaleLowerCase(),
        fields: {
          color: { label: t("threeDee:color"), input: "rgba", value: config.color },
          showOutlines: {
            label: t("threeDee:showOutline"),
            input: "boolean",
            value: config.showOutlines ?? DEFAULT_SETTINGS.showOutlines,
          },
          selectedIdVariable: {
            label: t("threeDee:selectionVariable"),
            input: "string",
            help: t("threeDee:selectionVariableHelp"),
            value: config.selectedIdVariable,
            placeholder: SELECTED_ID_VARIABLE,
          },
        },
        visible: config.visible ?? DEFAULT_SETTINGS.visible,
        handler: this.handleSettingsAction,
      };

      // Create a list of all the namespaces for this stream
      const streamMarkers = this.renderables.get(stream.channelId);
      const namespaces = Array.from(streamMarkers?.namespaces.values() ?? []).sort((a, b) =>
        a.namespace.localeCompare(b.namespace),
      );
      if (namespaces.length > 1 || (namespaces.length === 1 && namespaces[0]!.namespace !== "")) {
        node.children = {};
        for (const ns of namespaces) {
          const child: SettingsTreeNodeWithActionHandler = {
            label: ns.namespace !== "" ? ns.namespace : `""`,
            icon: "Shapes",
            visible: ns.settings.visible,
            defaultExpansionState: namespaces.length > 1 ? "collapsed" : "expanded",
            handler: this.#handleSettingsActionNamespace,
          };
          node.children[`ns:${ns.namespace}`] = child;
        }
      }

      entries.push(this.renderer.streamSettingsEntry(stream.channelId, node));
    }
    return entries;
  }

  public override startFrame(
    currentTime: bigint,
    renderFrameId: string,
    fixedFrameId: string,
  ): void {
    // Don't use SceneExtension#startFrame() because our renderables represent one stream each with
    // many markers. Instead, call startFrame on each renderable
    for (const renderable of this.renderables.values()) {
      renderable.startFrame(currentTime, renderFrameId, fixedFrameId);
    }
  }

  public override handleSettingsAction = (action: SettingsTreeAction): void => {
    const path = action.payload.path;
    const { channelId, fields } = this.renderer.parseStreamSettingsPath(path);
    if (channelId == undefined || action.action !== "update" || fields.length !== 1) {
      return;
    }

    this.saveSetting(path, action.payload.value);

    // Update the StreamMarkers settings

    const streamMarkers = this.renderables.get(channelId);
    if (streamMarkers) {
      const settings = this.renderer.getStreamSettings(channelId);
      streamMarkers.userData.settings = { ...DEFAULT_SETTINGS, ...settings };
      streamMarkers.update();
    }
  };

  #handleSettingsActionNamespace = (action: SettingsTreeAction): void => {
    const path = action.payload.path;
    const { channelId, fields } = this.renderer.parseStreamSettingsPath(path);
    if (channelId == undefined || action.action !== "update" || fields.length !== 2) {
      return;
    }

    const namespaceKey = fields[0]!;
    const fieldName = fields[1]!;
    const namespace = namespaceKey.slice(3); // remove `ns:` prefix

    this.renderer.saveStreamSettingFromPath(
      [...this.renderer.getStreamSettingsPath(channelId), "namespaces", namespace, fieldName],
      action.payload.value,
    );

    // Update the MarkersNamespace settings
    const renderable = this.renderables.get(channelId);
    if (renderable) {
      const settings = (this.renderer.getStreamSettings(channelId) ??
        {}) as Partial<LayerSettingsMarker>;
      const ns = renderable.namespaces.get(namespace);
      if (ns) {
        const nsSettings = settings.namespaces?.[namespace];
        ns.settings = { ...ns.settings, ...nsSettings };
      }
    }

    // Update the settings sidebar
    this.updateSettingsTree();
  };

  #handleMarkerArray = (messageEvent: PartialMessageEvent<MarkerArray>): void => {
    const channelId = this.renderer.getRenderStreamId(messageEvent);
    const markerArray = messageEvent.message;
    const receiveTime = toNanoSec(messageEvent.receiveTime);

    for (const markerMsg of markerArray.markers ?? []) {
      if (markerMsg) {
        const marker = normalizeMarker(markerMsg);
        this.#addMarker(channelId, marker, receiveTime);
      }
    }
  };

  #handleMarker = (messageEvent: PartialMessageEvent<Marker>): void => {
    const channelId = this.renderer.getRenderStreamId(messageEvent);
    const marker = normalizeMarker(messageEvent.message);
    const receiveTime = toNanoSec(messageEvent.receiveTime);

    this.#addMarker(channelId, marker, receiveTime);
  };

  #addMarker(channelId: string, marker: Marker, receiveTime: bigint): void {
    const streamMarkers = this.#getStreamMarkers(channelId, marker, receiveTime);
    const prevNsCount = streamMarkers.namespaces.size;
    streamMarkers.addMarkerMessage(marker, receiveTime);

    // If the stream has a new namespace, rebuild its settings node
    if (prevNsCount !== streamMarkers.namespaces.size) {
      this.updateSettingsTree();
    }
  }

  public addMarkerArray(channelId: string, markerArray: Marker[], receiveTime: bigint): void {
    const firstMarker = markerArray[0];
    if (!firstMarker) {
      return;
    }

    const streamMarkers = this.#getStreamMarkers(channelId, firstMarker, receiveTime);
    const prevNsCount = streamMarkers.namespaces.size;
    for (const marker of markerArray) {
      streamMarkers.addMarkerMessage(marker, receiveTime);
    }

    // If the stream has a new namespace, rebuild its settings node
    if (prevNsCount !== streamMarkers.namespaces.size) {
      this.updateSettingsTree();
    }
  }

  #getStreamMarkers(channelId: string, marker: Marker, receiveTime: bigint): StreamMarkers {
    let streamMarkers = this.renderables.get(channelId);
    if (!streamMarkers) {
      const userSettings = this.renderer.getStreamSettings(channelId);

      streamMarkers = new StreamMarkers(channelId, this.renderer, {
        receiveTime,
        messageTime: toNanoSec(marker.header.stamp),
        frameId: this.renderer.normalizeFrameId(marker.header.frame_id),
        pose: makePose(),
        settingsPath: this.renderer.getStreamSettingsPath(channelId),
        streamId: channelId,
        settings: { ...DEFAULT_SETTINGS, ...userSettings },
      });
      this.renderables.set(channelId, streamMarkers);
      this.add(streamMarkers);
    }
    return streamMarkers;
  }
}

function normalizeMarker(marker: PartialMessage<Marker>): Marker {
  return {
    header: normalizeHeader(marker.header),
    ns: marker.ns ?? "",
    id: marker.id ?? 0,
    type: marker.type ?? 0,
    action: marker.action ?? 0,
    pose: normalizePose(marker.pose),
    scale: normalizeVector3(marker.scale),
    color: normalizeColorRGBA(marker.color),
    lifetime: normalizeTime(marker.lifetime),
    frame_locked: marker.frame_locked ?? false,
    points: normalizeVector3s(marker.points),
    colors: normalizeColorRGBAs(marker.colors),
    text: marker.text ?? "",
    mesh_resource: marker.mesh_resource ?? "",
    mesh_use_embedded_materials: marker.mesh_use_embedded_materials ?? false,
  };
}
