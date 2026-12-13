// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { v4 as uuidv4 } from "uuid";

const CHANNEL_NAME = "lichtblick-session-transfer";
const QUERY_PARAM = "sessionTransfer";
const HANDOFF_TIMEOUT_MS = 30_000;

type TransferMessage =
  | { type: "ready"; id: string }
  | { type: "files"; id: string; sourceId: string; files: File[] };

/**
 * Returns the top-level app URL when Lichtblick is embedded in a same-origin iframe (so new tabs
 * and copied session links target the outer host wrapper instead of the internal iframe route),
 * falling back to `window.location.href` for standalone or cross-origin embeds.
 */
export function getBaseAppUrl(): URL {
  try {
    if (window.top && window.top !== window && window.top.location.href) {
      return new URL(window.top.location.href);
    }
  } catch {
    // Cross-origin parent iframe — fall back to current window location.
  }
  return new URL(window.location.href);
}

/**
 * Opens a new browser tab and transfers local `File` handles over same-origin `BroadcastChannel`
 * (structured clone passes file references without copying bytes).
 */
export function openLocalFilesInNewTab(sourceId: string, files: readonly File[]): boolean {
  if (typeof BroadcastChannel === "undefined") {
    return false;
  }

  const id = uuidv4();
  const channel = new BroadcastChannel(CHANNEL_NAME);
  const timeout = setTimeout(() => {
    channel.close();
  }, HANDOFF_TIMEOUT_MS);

  channel.onmessage = (event: MessageEvent<TransferMessage>) => {
    const msg = event.data;
    if (msg.type === "ready" && msg.id === id) {
      channel.postMessage({
        type: "files",
        id,
        sourceId,
        files: [...files],
      } satisfies TransferMessage);
      clearTimeout(timeout);
      channel.close();
    }
  };

  const targetUrl = getBaseAppUrl();
  const keysToDelete: string[] = [];
  for (const key of targetUrl.searchParams.keys()) {
    if (key === "ds" || key === "time" || key === "mcap-bundle" || key.startsWith("ds.")) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    targetUrl.searchParams.delete(key);
  }
  targetUrl.searchParams.set(QUERY_PARAM, id);

  const opened = window.open(targetUrl.href, "_blank");
  if (!opened) {
    clearTimeout(timeout);
    channel.close();
    return false;
  }
  return true;
}

/**
 * If the current tab was opened via `openLocalFilesInNewTab`, requests the transferred `File[]`
 * from the opener tab and invokes `onReceive`. No-op on normal page loads.
 */
export function receiveTransferredSessionFiles(
  onReceive: (sourceId: string, files: File[]) => void,
): (() => void) | undefined {
  if (typeof BroadcastChannel === "undefined") {
    return undefined;
  }

  const currentUrl = new URL(window.location.href);
  const id = currentUrl.searchParams.get(QUERY_PARAM);
  if (!id) {
    return undefined;
  }

  currentUrl.searchParams.delete(QUERY_PARAM);
  window.history.replaceState(undefined, "", currentUrl.href);

  const channel = new BroadcastChannel(CHANNEL_NAME);
  const timeout = setTimeout(() => {
    channel.close();
  }, HANDOFF_TIMEOUT_MS);

  channel.onmessage = (event: MessageEvent<TransferMessage>) => {
    const msg = event.data;
    if (msg.type === "files" && msg.id === id) {
      clearTimeout(timeout);
      channel.close();
      onReceive(msg.sourceId, msg.files);
    }
  };

  channel.postMessage({ type: "ready", id } satisfies TransferMessage);

  return () => {
    clearTimeout(timeout);
    channel.close();
  };
}
