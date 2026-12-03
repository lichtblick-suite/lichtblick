// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { OpenChunk, PackedChunk } from "./PackedChunk";
import { DEFAULT_CHUNK_TARGET_BYTES, DEFAULT_CHUNK_TARGET_MESSAGES } from "./constants";
import { ChunkPosition, ChunkView, EntryStatus, RangeEntryOptions, RawResult } from "./types";

/**
 * Everything read so far for one topic: sealed {@link PackedChunk}s plus the chunk being filled.
 * Positions stay valid when the open chunk is sealed, so readers can follow a loading entry.
 */
export class RangeEntry {
  public readonly topic: string;
  readonly #targetChunkBytes: number;
  readonly #targetChunkMessages: number;
  readonly #sealed: PackedChunk[] = [];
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

  public append(result: RawResult): void {
    if (this.#status !== "loading") {
      throw new Error(`Cannot append to a ${this.#status} range entry for ${this.topic}`);
    }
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
        this.#seal();
      }
    }
    this.#open ??= new OpenChunk();
    this.#open.append(result);
    if (
      this.#open.messageBytes() >= this.#targetChunkBytes ||
      this.#open.messageCount() >= this.#targetChunkMessages
    ) {
      this.#seal();
    }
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
    this.#seal();
    this.#status = "failed";
    this.#error = error;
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
    return this.#sealed[index] ?? (index === this.#sealed.length ? this.#open : undefined);
  }

  /**
   * Returns the result at `position` and the position after it, or undefined if nothing has been
   * read there yet.
   */
  public readAt(position: ChunkPosition): { result: RawResult; next: ChunkPosition } | undefined {
    let { chunk, item } = position;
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
    return { result: view.resultAt(item), next: { chunk, item: item + 1 } };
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

  #seal(): void {
    if (this.#open == undefined || this.#open.length() === 0) {
      return;
    }
    const chunk = this.#open.seal();
    this.#sealed.push(chunk);
    this.#sealedBytes += chunk.byteSize();
    this.#open = undefined;
  }
}
