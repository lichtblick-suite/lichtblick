// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { OpenChunk, PackedChunk } from "./PackedChunk";
import { DEFAULT_CHUNK_TARGET_BYTES, DEFAULT_CHUNK_TARGET_MESSAGES } from "./constants";
import { ChunkPosition, ChunkView, EntryStatus, RangeEntryOptions, RawResult } from "./types";

/**
 * Everything read so far for one topic: sealed {@link PackedChunk}s plus the chunk being filled.
 * Positions stay valid when the open chunk is sealed or old chunks are dropped, so readers can
 * follow a loading entry.
 */
export class RangeEntry {
  public readonly topic: string;
  readonly #targetChunkBytes: number;
  readonly #targetChunkMessages: number;
  // Dropped chunks leave an empty slot so chunk indexes never shift.
  readonly #sealed: (PackedChunk | undefined)[] = [];
  #firstKept = 0;
  #open: OpenChunk | undefined;
  #sealedBytes = 0;
  #status: EntryStatus = "loading";
  #error: unknown;
  #refCount = 0;

  public constructor(topic: string, options: Partial<RangeEntryOptions> = {}) {
    this.topic = topic;
    this.#targetChunkBytes = options.targetChunkBytes ?? DEFAULT_CHUNK_TARGET_BYTES;
    this.#targetChunkMessages = options.targetChunkMessages ?? DEFAULT_CHUNK_TARGET_MESSAGES;
  }

  /** Returns whether a chunk was sealed. */
  public append(result: RawResult): boolean {
    if (this.#status !== "loading") {
      throw new Error(`Cannot append to a ${this.#status} range entry for ${this.topic}`);
    }
    let sealed = false;
    if (result.type === "message-event") {
      if (result.msgEvent.topic !== this.topic) {
        throw new Error(`Range entry for ${this.topic} got a message on ${result.msgEvent.topic}`);
      }
      const length = result.msgEvent.message.byteLength;
      // A message that doesn't fit starts a new chunk, so a large message gets a chunk of its own.
      if (
        this.#open != undefined &&
        this.#open.messageCount() > 0 &&
        this.#open.messageBytes() + length > this.#targetChunkBytes
      ) {
        sealed = this.#seal();
      }
    }
    this.#open ??= new OpenChunk();
    this.#open.append(result);
    if (
      this.#open.messageBytes() >= this.#targetChunkBytes ||
      this.#open.messageCount() >= this.#targetChunkMessages
    ) {
      sealed = this.#seal() || sealed;
    }
    return sealed;
  }

  public finish(): void {
    if (this.#status !== "loading") {
      return;
    }
    this.#seal();
    this.#status = "complete";
  }

  public fail(error: unknown): void {
    if (this.#status !== "loading") {
      return;
    }
    // Not packed: packing may fail again the same way, and the open chunk stays readable.
    this.#status = "failed";
    this.#error = error;
  }

  /** Stops loading without claiming the data is complete; readers continue with their own read. */
  public abandon(): void {
    if (this.#status === "loading") {
      this.#status = "abandoned";
    }
  }

  public status(): EntryStatus {
    return this.#status;
  }

  public error(): unknown {
    return this.#error;
  }

  public chunkCount(): number {
    return this.#sealed.length + (this.#open != undefined ? 1 : 0);
  }

  public chunkAt(index: number): ChunkView | undefined {
    if (index < this.#sealed.length) {
      return this.#sealed[index];
    }
    return index === this.#sealed.length ? this.#open : undefined;
  }

  /**
   * Returns the result at `position` and the position after it, undefined if nothing has been read
   * there yet, or "evicted" if that part was dropped.
   */
  public readAt(
    position: ChunkPosition,
  ): { result: RawResult; next: ChunkPosition } | undefined | "evicted" {
    let { chunk, item } = position;
    if (chunk < this.#firstKept) {
      return "evicted";
    }
    let view = this.chunkAt(chunk);
    // A sealed chunk never grows, so a reader at its end moves on to the next one.
    while (view != undefined && item >= view.length() && chunk < this.#sealed.length) {
      chunk++;
      item = 0;
      view = this.chunkAt(chunk);
    }
    if (view == undefined || item >= view.length()) {
      return undefined;
    }
    // Past the end of a sealed chunk, point at the next one, so dropping this chunk can't strand it.
    const next =
      chunk < this.#sealed.length && item + 1 >= view.length()
        ? { chunk: chunk + 1, item: 0 }
        : { chunk, item: item + 1 };
    return { result: view.resultAt(item), next };
  }

  /**
   * Drops the oldest sealed chunk if its index is below `before`, and returns the bytes freed, or
   * 0 if nothing was dropped.
   */
  public dropOldestChunk(before = Infinity): number {
    const chunk = this.#sealed[this.#firstKept];
    if (chunk == undefined || this.#firstKept >= before) {
      return 0;
    }
    this.#sealed[this.#firstKept] = undefined;
    this.#firstKept++;
    this.#sealedBytes -= chunk.byteSize();
    return chunk.byteSize();
  }

  /** Whether the start was dropped, so the entry can no longer serve a read from the beginning. */
  public headEvicted(): boolean {
    return this.#firstKept > 0;
  }

  /**
   * The same position, moved to the start of the next chunk if it is at the end of a sealed one, so
   * dropping fully read chunks can't strand a reader that read them while they were open.
   */
  public settle(position: ChunkPosition): ChunkPosition {
    const view = this.chunkAt(position.chunk);
    const done =
      position.chunk < this.#sealed.length && view != undefined && position.item >= view.length();
    return done ? { chunk: position.chunk + 1, item: 0 } : position;
  }

  public byteSize(): number {
    return this.#sealedBytes + (this.#open?.byteSize() ?? 0);
  }

  public acquire(): number {
    return ++this.#refCount;
  }

  public release(): number {
    if (this.#refCount === 0) {
      throw new Error(`Range entry for ${this.topic} released more often than acquired`);
    }
    return --this.#refCount;
  }

  public refCount(): number {
    return this.#refCount;
  }

  #seal(): boolean {
    if (this.#open == undefined || this.#open.length() === 0) {
      return false;
    }
    const chunk = this.#open.seal();
    this.#sealed.push(chunk);
    this.#sealedBytes += chunk.byteSize();
    this.#open = undefined;
    return true;
  }
}
