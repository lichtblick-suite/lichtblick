// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Immutable, MessageEvent, PanelExtensionContext } from "@lichtblick/suite";
import { IteratorResult } from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";
import { PlayerAlert, Topic } from "@lichtblick/suite-base/players/types";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";

/**
 * An asset loaded from Studio's asset manager.
 */
export type Asset = {
  /** Asset URI, corresponds to the URI with which the asset was retrieved. */
  uri: string;
  /** Binary asset data. */
  data: Uint8Array;
  /** Asset type. */
  mediaType?: string;
};

export type DraggedMessagePath = {
  /** Exact native or virtual channel selected by the dragged row. */
  channelId?: string;
  /** The full message path */
  path: string;
  /** The schema name of the top-level topic being dragged */
  rootSchemaName: string | undefined;
  /** True if the path represents a whole topic (no message path component). */
  isTopic: boolean;
  /** True if the path represents a primitive value inside a message. */
  isLeaf: boolean;
  /** The name of the top-level topic being dragged */
  topicName: string;
};

export type MessagePathDropStatus = {
  /** True if the panel would be able to accept this dragged message path. */
  canDrop: boolean;
  /**
   * Indicate the type of operation that would occur if this path were dropped. Used to change the
   * mouse cursor.
   */
  effect?: "replace" | "add";
  /**
   * A message to display to the user indicating what will happen when the path is dropped.
   */
  message?: string;
};

export type MessagePathDropConfig = {
  /** Called when the user drags message paths over the panel. */
  getDropStatus: (paths: readonly DraggedMessagePath[]) => MessagePathDropStatus;

  /** Called when the user drops message paths on the panel. */
  handleDrop: (paths: readonly DraggedMessagePath[]) => void;
};

/**
 * BuiltinPanelExtensionContext adds additional built-in only functionality to the PanelExtensionContext.
 *
 * These are unstable internal interfaces still in development and not yet available to 3rd party
 * extensions.
 */
export type BuiltinPanelExtensionContext = {
  /** Built-in panels can handle output edits through their own configuration lifecycle. */
  updatePanelSettingsEditor: (
    settings: import("@lichtblick/suite").SettingsTree,
    options?: { handlesMessageStreamSettings: boolean },
  ) => void;
  /**
   * Fetch an asset from Studio's asset manager.
   *
   * The asset manager will determine how to fetch the asset. I.E. http(s) uris will use http requests
   * while other schemes may fall back to the data source.
   *
   * @param uri URI identifying the asset
   * @param options Addiotional options:
   *  - Optional abort signal that allows to abort fetching of the asset. Note that this
   *    might not be supported by all fetching methods.
   *  - Optional referenceUrl URL which may be used to resolve package:// URIs
   * @returns
   */
  unstable_fetchAsset: (
    uri: string,
    options?: { signal?: AbortSignal; referenceUrl?: string },
  ) => Promise<Asset>;

  /**
   * Updates the configuration for message path drag & drop support. A value of `undefined`
   * indicates that the panel does not accept any dragged message paths.
   */
  unstable_setMessagePathDropConfig: (config: MessagePathDropConfig | undefined) => void;

  /**
   * Set or clear an app-level alert on behalf of this panel. The alert is surfaced in the app
   * notifications UI. `alertId` scopes the alert within this panel; alerts are namespaced per
   * panel and automatically cleared when the panel unmounts. Passing `undefined` for `alert`
   * clears the alert with the given `alertId`.
   */
  unstable_setAlert?: (alertId: string, alert: Immutable<PlayerAlert> | undefined) => void;
} & Omit<PanelExtensionContext, "updatePanelSettingsEditor">;

export type CreateMessageRangeIteratorParams = {
  resolvedSubscriptions?: readonly import("./subscriptionResolution").ResolvedSubscription[];
  channelId?: string;
  topic: string;
  convertTo?: string;
  converterId?: string;
  rawBatchIterator: AsyncIterableIterator<Readonly<IteratorResult>>;
  sortedTopics: readonly Topic[];
  messageConverters: readonly InstalledMessageConverter[];
  /**
   * Called with each batch right before it is yielded (the batch array is reused afterwards, so
   * it must not be retained). Used for telemetry; omit it to leave the iterator untouched.
   */
  onBatch?: (batch: readonly MessageEvent[]) => void;
  /**
   * Controller whose signal was also passed to `getBatchIterator`, so `cancel()` aborts the whole
   * chain (no new worker reads start; one already in flight completes first). A private controller
   * is created when omitted.
   */
  abortController?: AbortController;
  /**
   * Called once after `cancel()` when the upstream iterator chain has fully closed, with the time
   * elapsed since `cancel()` (time to quiescence).
   */
  onQuiescent?: (durationMs: number) => void;
};
