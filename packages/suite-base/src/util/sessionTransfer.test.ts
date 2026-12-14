/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { openLocalFilesInNewTab, receiveTransferredSessionFiles } from "./sessionTransfer";

class MockBroadcastChannel {
  public static instances: MockBroadcastChannel[] = [];
  public onmessage: ((event: MessageEvent) => void) | ReactNull = ReactNull;
  public closed = false;

  public constructor(public readonly name: string) {
    MockBroadcastChannel.instances.push(this);
  }

  public postMessage(data: unknown): void {
    for (const instance of MockBroadcastChannel.instances) {
      if (instance !== this && !instance.closed && instance.name === this.name) {
        instance.onmessage?.({ data } as MessageEvent);
      }
    }
  }

  public close(): void {
    this.closed = true;
  }
}

describe("sessionTransfer", () => {
  const originalBroadcastChannel = global.BroadcastChannel;

  beforeEach(() => {
    MockBroadcastChannel.instances = [];
    (global as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;
    window.history.replaceState(undefined, "", "/?ds=remote-file&ds.url=x&mcap-bundle=bundle-123");
  });

  afterEach(() => {
    (global as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      originalBroadcastChannel;
    jest.restoreAllMocks();
  });

  it("transfers local files from opener tab to new tab via BroadcastChannel", () => {
    // Given
    let openedUrl = "";
    jest.spyOn(window, "open").mockImplementation((url) => {
      openedUrl = String(url);
      return {} as Window;
    });
    const fileA = new File(["a"], "a.mcap");
    const fileB = new File(["b"], "b.mcap");

    // When: opener initiates transfer
    const opened = openLocalFilesInNewTab("mcap-local-file", [fileA, fileB]);

    // Then: URL strips old ds params and includes sessionTransfer id
    expect(opened).toBe(true);
    expect(openedUrl).toContain("sessionTransfer=");
    expect(openedUrl).not.toContain("ds.url=");
    expect(openedUrl).not.toContain("mcap-bundle=");

    // When: new tab loads with that URL and receives transferred files
    window.history.replaceState(undefined, "", openedUrl);
    const onReceive = jest.fn();
    receiveTransferredSessionFiles(onReceive);

    // Then: files are delivered and query param is stripped from URL
    expect(onReceive).toHaveBeenCalledWith("mcap-local-file", [fileA, fileB]);
    expect(window.location.href).not.toContain("sessionTransfer=");
    expect(MockBroadcastChannel.instances.every((ch) => ch.closed)).toBe(true);
  });

  it("returns false and closes channel when popup is blocked", () => {
    // Given
    jest.spyOn(window, "open").mockReturnValue(ReactNull);

    // When
    const opened = openLocalFilesInNewTab("mcap-local-file", [new File(["a"], "a.mcap")]);

    // Then
    expect(opened).toBe(false);
    expect(MockBroadcastChannel.instances[0]?.closed).toBe(true);
  });

  it("is a no-op when URL has no sessionTransfer query param", () => {
    // Given
    const onReceive = jest.fn();

    // When
    const cleanup = receiveTransferredSessionFiles(onReceive);

    // Then
    expect(cleanup).toBeUndefined();
    expect(onReceive).not.toHaveBeenCalled();
    expect(MockBroadcastChannel.instances).toHaveLength(0);
  });

  it("handles missing BroadcastChannel, timeout expiry, and manual cleanup", () => {
    // Given: BroadcastChannel unavailable
    (global as unknown as { BroadcastChannel: unknown }).BroadcastChannel = undefined;
    expect(openLocalFilesInNewTab("mcap-local-file", [new File(["a"], "a.mcap")])).toBe(false);
    expect(receiveTransferredSessionFiles(jest.fn())).toBeUndefined();

    // Given: BroadcastChannel available with fake timers
    jest.useFakeTimers();
    (global as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;
    jest.spyOn(window, "open").mockReturnValue({} as Window);

    // When: opener times out without receiver
    openLocalFilesInNewTab("mcap-local-file", [new File(["a"], "a.mcap")]);
    jest.advanceTimersByTime(31_000);
    expect(MockBroadcastChannel.instances[0]?.closed).toBe(true);

    // When: receiver mounts and is cleaned up before files arrive
    window.history.replaceState(undefined, "", "/?sessionTransfer=abc-123");
    const cleanup = receiveTransferredSessionFiles(jest.fn());
    expect(cleanup).toBeDefined();
    cleanup?.();
    expect(MockBroadcastChannel.instances[1]?.closed).toBe(true);

    // When: receiver times out
    window.history.replaceState(undefined, "", "/?sessionTransfer=def-456");
    receiveTransferredSessionFiles(jest.fn());
    jest.advanceTimersByTime(31_000);
    expect(MockBroadcastChannel.instances[2]?.closed).toBe(true);

    jest.useRealTimers();
  });
});
