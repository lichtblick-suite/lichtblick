// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { RenderableMeshResource } from "./markers/RenderableMeshResource";
import { missingTransformMessage, MISSING_TRANSFORM } from "./transforms";
import type { IRenderer } from "../IRenderer";
import { BaseUserData, Renderable } from "../Renderable";
import { Marker, MarkerAction, MarkerType } from "../ros";
import { BaseSettings } from "../settings";
import { updatePose } from "../updatePose";
import { RenderableMarker, getMarkerId } from "./markers/RenderableMarker";

export type LayerSettingsMarker = BaseSettings & {
  color: string | undefined;
  showOutlines: boolean | undefined;
  selectedIdVariable: string | undefined;
  namespaces: Record<string, LayerSettingsMarkerNamespace>;
};

export type LayerSettingsMarkerNamespace = BaseSettings;

const INVALID_CUBE_LIST = "INVALID_CUBE_LIST";
const INVALID_LINE_LIST = "INVALID_LINE_LIST";
const INVALID_LINE_STRIP = "INVALID_LINE_STRIP";
const INVALID_MARKER_ACTION = "INVALID_MARKER_ACTION";
const INVALID_MARKER_TYPE = "INVALID_MARKER_TYPE";
const INVALID_POINTS_LIST = "INVALID_POINTS_LIST";
const INVALID_SPHERE_LIST = "INVALID_SPHERE_LIST";

const DEFAULT_NAMESPACE_SETTINGS: LayerSettingsMarkerNamespace = {
  visible: true,
};

export type MarkerStreamUserData = BaseUserData & {
  streamId: string;
  settings: LayerSettingsMarker;
};

export class MarkersNamespace {
  public namespace: string;
  public markersById = new Map<number, RenderableMarker>();
  public settings: LayerSettingsMarkerNamespace;

  public constructor(channelId: string, namespace: string, renderer: IRenderer) {
    this.namespace = namespace;

    // Set the initial settings from default values merged with any user settings
    const topicSettings = (renderer.getStreamSettings(channelId) ??
      {}) as Partial<LayerSettingsMarker>;
    const userSettings = topicSettings.namespaces?.[namespace];
    this.settings = { ...DEFAULT_NAMESPACE_SETTINGS, ...userSettings };
  }
}

export class StreamMarkers extends Renderable<MarkerStreamUserData> {
  public override pickable = false;
  public namespaces = new Map<string, MarkersNamespace>();

  public override dispose(): void {
    for (const ns of this.namespaces.values()) {
      for (const marker of ns.markersById.values()) {
        this.renderer.markerPool.release(marker);
      }
    }
    this.children.length = 0;
    this.namespaces.clear();
  }

  public addMarkerMessage(marker: Marker, receiveTime: bigint): void {
    switch (marker.action) {
      case MarkerAction.ADD:
      case MarkerAction.MODIFY:
        this.#addOrUpdateMarker(marker, receiveTime);
        break;
      case MarkerAction.DELETE:
        this.#deleteMarker(marker.ns, marker.id);
        break;
      case MarkerAction.DELETEALL: {
        this.#deleteAllMarkers(marker.ns);
        break;
      }
      default:
        // Unknown action
        this.renderer.settings.errors.add(
          this.userData.settingsPath,
          INVALID_MARKER_ACTION,
          `Invalid marker action ${marker.action}`,
        );
    }
  }

  public update(): void {
    // Updates each individual marker renderable using `originalMarker` and the
    // current stream settings
    for (const ns of this.namespaces.values()) {
      for (const renderable of ns.markersById.values()) {
        renderable.update(renderable.userData.originalMarker, renderable.userData.receiveTime);
      }
    }
  }

  public startFrame(currentTime: bigint, renderFrameId: string, fixedFrameId: string): void {
    this.visible = this.userData.settings.visible;
    if (!this.visible) {
      this.renderer.settings.errors.clearPath(this.userData.settingsPath);
      return;
    }

    for (const ns of this.namespaces.values()) {
      for (const renderable of ns.markersById.values()) {
        renderable.visible = ns.settings.visible;
        if (!renderable.visible) {
          continue;
        }

        const marker = renderable.userData.marker;
        const receiveTime = renderable.userData.receiveTime;
        const expiresIn = renderable.userData.expiresIn;

        // Check if this marker has expired
        if (expiresIn != undefined) {
          if (currentTime > receiveTime + expiresIn) {
            this.#deleteMarker(ns.namespace, marker.id);
            continue;
          }
        }

        const frameId = this.renderer.normalizeFrameId(marker.header.frame_id);
        const srcTime = marker.frame_locked ? currentTime : renderable.userData.messageTime;
        const updated = updatePose(
          renderable,
          this.renderer.transformTree,
          renderFrameId,
          fixedFrameId,
          frameId,
          currentTime,
          srcTime,
        );
        renderable.visible = updated;
        const channelId = renderable.userData.streamId;
        if (!updated) {
          const message = missingTransformMessage(renderFrameId, fixedFrameId, frameId);
          this.renderer.settings.errors.add(
            this.renderer.getStreamSettingsPath(channelId),
            MISSING_TRANSFORM,
            message,
          );
        } else {
          this.renderer.settings.errors.remove(
            this.renderer.getStreamSettingsPath(channelId),
            MISSING_TRANSFORM,
          );
        }
      }
    }
  }

  #addOrUpdateMarker(marker: Marker, receiveTime: bigint): void {
    let ns = this.namespaces.get(marker.ns);
    if (!ns) {
      ns = new MarkersNamespace(this.userData.streamId, marker.ns, this.renderer);
      this.namespaces.set(marker.ns, ns);
    }

    let renderable = ns.markersById.get(marker.id);

    // Check if the marker with this id changed type
    if (renderable && renderable.userData.marker.type !== marker.type) {
      this.#deleteMarker(marker.ns, marker.id);
      renderable = undefined;
    }

    if (!renderable) {
      renderable = this.#createMarkerRenderable(marker, receiveTime);
      if (!renderable) {
        return;
      }
      this.add(renderable);
      ns.markersById.set(marker.id, renderable);
    }

    renderable.update(marker, receiveTime);
  }

  #deleteMarker(ns: string, id: number): boolean {
    const namespace = this.namespaces.get(ns);
    if (namespace) {
      const renderable = namespace.markersById.get(id);
      if (renderable) {
        this.remove(renderable);
        this.renderer.markerPool.release(renderable);
        namespace.markersById.delete(id);
        return true;
      }
    }
    return false;
  }

  #deleteAllMarkers(ns: string): void {
    const clearNamespace = (namespace: MarkersNamespace): void => {
      for (const renderable of namespace.markersById.values()) {
        this.remove(renderable);
        this.renderer.markerPool.release(renderable);
      }
      namespace.markersById.clear();
    };

    if (ns.length === 0) {
      // Delete all markers on this stream
      for (const namespace of this.namespaces.values()) {
        clearNamespace(namespace);
      }
    } else {
      // Delete all markers on the given namespace
      const namespace = this.namespaces.get(ns);
      if (namespace) {
        clearNamespace(namespace);
      }
    }
  }

  #createMarkerRenderable(marker: Marker, receiveTime: bigint): RenderableMarker | undefined {
    const pool = this.renderer.markerPool;
    switch (marker.type) {
      case MarkerType.ARROW:
        return pool.acquire(MarkerType.ARROW, this.userData.streamId, marker, receiveTime);
      case MarkerType.CUBE:
        return pool.acquire(MarkerType.CUBE, this.userData.streamId, marker, receiveTime);
      case MarkerType.SPHERE:
        return pool.acquire(MarkerType.SPHERE, this.userData.streamId, marker, receiveTime);
      case MarkerType.CYLINDER:
        return pool.acquire(MarkerType.CYLINDER, this.userData.streamId, marker, receiveTime);
      case MarkerType.LINE_STRIP:
        if (marker.points.length === 0) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_LINE_STRIP,
            `LINE_STRIP marker ${markerId} has no points`,
          );
          return undefined;
        } else if (marker.points.length === 1) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_LINE_STRIP,
            `LINE_STRIP marker ${markerId} only has one point`,
          );
          return undefined;
        }
        return pool.acquire(MarkerType.LINE_STRIP, this.userData.streamId, marker, receiveTime);
      case MarkerType.LINE_LIST:
        if (marker.points.length === 0) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_LINE_LIST,
            `LINE_LIST marker ${markerId} has no points`,
          );
          return undefined;
        } else if (marker.points.length === 1) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_LINE_LIST,
            `LINE_LIST marker ${markerId} only has one point`,
          );
          return undefined;
        } else if (marker.points.length % 2 !== 0) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_LINE_LIST,
            `LINE_LIST marker ${markerId} has an odd number of points (${marker.points.length})`,
          );
          if (marker.points.length === 1) {
            return undefined;
          }
        }
        return pool.acquire(MarkerType.LINE_LIST, this.userData.streamId, marker, receiveTime);
      case MarkerType.CUBE_LIST:
        if (marker.points.length === 0) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_CUBE_LIST,
            `CUBE_LIST marker ${markerId} has no points`,
          );
          return undefined;
        }
        return pool.acquire(MarkerType.CUBE_LIST, this.userData.streamId, marker, receiveTime);
      case MarkerType.SPHERE_LIST:
        if (marker.points.length === 0) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_SPHERE_LIST,
            `SPHERE_LIST marker ${markerId} has no points`,
          );
          return undefined;
        }
        return pool.acquire(MarkerType.SPHERE_LIST, this.userData.streamId, marker, receiveTime);
      case MarkerType.POINTS:
        if (marker.points.length === 0) {
          const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
          this.renderer.settings.errors.add(
            this.userData.settingsPath,
            INVALID_POINTS_LIST,
            `POINTS marker ${markerId} has no points`,
          );
          return undefined;
        }
        return pool.acquire(MarkerType.POINTS, this.userData.streamId, marker, receiveTime);
      case MarkerType.TEXT_VIEW_FACING:
        return pool.acquire(
          MarkerType.TEXT_VIEW_FACING,
          this.userData.streamId,
          marker,
          receiveTime,
        );
      case MarkerType.MESH_RESOURCE: {
        const renderable = pool.acquire(
          MarkerType.MESH_RESOURCE,
          this.userData.streamId,
          marker,
          receiveTime,
        );
        // Force reload the mesh
        (renderable as RenderableMeshResource).update(marker, receiveTime, true);
        return renderable;
      }
      case MarkerType.TRIANGLE_LIST:
        return pool.acquire(MarkerType.TRIANGLE_LIST, this.userData.streamId, marker, receiveTime);
      default: {
        const markerId = getMarkerId(this.userData.streamId, marker.ns, marker.id);
        this.renderer.settings.errors.add(
          this.userData.settingsPath,
          INVALID_MARKER_TYPE,
          `Marker ${markerId} has invalid type ${marker.type}`,
        );
        return undefined;
      }
    }
  }
}
