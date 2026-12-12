// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

const CHANNEL_NAME = "lichtblick-session-transfer";
const QUERY_PARAM = "sessionTransfer";
const HANDOFF_TIMEOUT_MS = 30_000;

type TransferMessage =
  | { type: "ready"; id: string }
  | { type: "files"; id: string; sourceId: string; files: File[] };

function generateTransferId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Opens a new browser tab and transfers local `File` handles over same-origin `BroadcastChannel`
 * (structured clone passes file references without copying bytes).
 */
export function openLocalFilesInNewTab(sourceId: string, files: readonly File[]): boolean {
  if (typeof BroadcastChannel === "undefined") {
    return false;
  }

  const id = generateTransferId();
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

  const targetUrl = new URL(window.location.href);
  for (const key of [...targetUrl.searchParams.keys()]) {
    if (key === "ds" || key === "time" || key.startsWith("ds.")) {
      targetUrl.searchParams.delete(key);
    }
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
