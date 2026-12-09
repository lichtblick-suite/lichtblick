// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";

import { OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES } from "./constants";
import { ChunkView, RawResult } from "./types";

type OtherResult = Exclude<RawResult, { type: "message-event" }>;

// Grows by doubling and is trimmed once when the chunk is sealed.
const INITIAL_OPEN_CHUNK_BYTES = 64 * 1024;
const EMPTY_BYTES = new Uint8Array(0);

function checkPosition(position: number, length: number): void {
  if (!Number.isInteger(position) || position < 0 || position >= length) {
    throw new RangeError(`Chunk position ${position} is out of range (length ${length})`);
  }
}

/** First index in the sorted array whose value is >= target. */
function lowerBound(sorted: readonly number[], target: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid]! < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/**
 * The chunk currently being filled. Message bytes are copied into one growing buffer as they
 * arrive, so each source buffer can go to its first reader without a copy.
 */
export class OpenChunk implements ChunkView {
  readonly #items: RawResult[] = [];
  // Message index per position, -1 for alerts and stamps.
  readonly #messageIndex: number[] = [];
  readonly #offsets: number[] = [];
  readonly #lengths: number[] = [];
  // The source's buffer per message until its first reader takes it, if the message fills it.
  readonly #originals: (Uint8Array | undefined)[] = [];
  #bytes = new Uint8Array(INITIAL_OPEN_CHUNK_BYTES);
  #messageBytes = 0;

  /** Sources hand over a buffer per message and never touch it again. */
  public append(result: RawResult): void {
    if (result.type !== "message-event") {
      this.#items.push(result);
      this.#messageIndex.push(-1);
      return;
    }
    const message = result.msgEvent.message;
    const end = this.#messageBytes + message.byteLength;
    if (end > this.#bytes.byteLength) {
      const grown = new Uint8Array(Math.max(end, this.#bytes.byteLength * 2));
      grown.set(this.#bytes.subarray(0, this.#messageBytes));
      this.#bytes = grown;
    }
    this.#bytes.set(message, this.#messageBytes);
    // Commit only after buffer growth and copy succeed so a failed append isn't exposed.
    // Keeping the source's view would retain its whole buffer, which the budget can't see.
    this.#items.push({
      type: "message-event",
      msgEvent: { ...result.msgEvent, message: EMPTY_BYTES },
    });
    this.#messageIndex.push(this.#offsets.length);
    this.#offsets.push(this.#messageBytes);
    this.#lengths.push(message.byteLength);
    const fillsBuffer =
      message.byteOffset === 0 && message.buffer.byteLength === message.byteLength;
    this.#originals.push(fillsBuffer ? message : undefined);
    this.#messageBytes = end;
  }

  public length(): number {
    return this.#items.length;
  }

  public messageCount(): number {
    return this.#offsets.length;
  }

  public messageBytes(): number {
    return this.#messageBytes;
  }

  public byteSize(): number {
    // Source buffers stay referenced until their first read.
    return (
      this.#bytes.byteLength +
      this.#messageBytes +
      this.#offsets.length * OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES
    );
  }

  public resultAt(position: number): RawResult {
    checkPosition(position, this.#items.length);
    const result = this.#items[position]!;
    if (result.type !== "message-event") {
      return result;
    }
    const index = this.#messageIndex[position]!;
    const original = this.#originals[index];
    this.#originals[index] = undefined;
    const offset = this.#offsets[index]!;
    const length = this.#lengths[index]!;
    const message = original ?? this.#bytes.slice(offset, offset + length);
    const msgEvent: MessageEvent<Uint8Array> = {
      ...result.msgEvent,
      receiveTime: { ...result.msgEvent.receiveTime },
      message,
    };
    if (result.msgEvent.publishTime != undefined) {
      msgEvent.publishTime = { ...result.msgEvent.publishTime };
    }
    return { type: "message-event", msgEvent };
  }

  public seal(): PackedChunk {
    return new PackedChunk(
      this.#items,
      this.#bytes.slice(0, this.#messageBytes),
      this.#offsets,
      this.#lengths,
    );
  }
}

/**
 * Results of one topic in source order. All message bytes live back to back in one buffer and
 * the per-message fields in typed arrays, so a chunk costs a few objects instead of several per
 * message. It never changes once built.
 */
export class PackedChunk implements ChunkView {
  readonly #length: number;
  readonly #bytes: Uint8Array;
  readonly #offsets: Uint32Array;
  readonly #lengths: Uint32Array;
  readonly #sizesInBytes: Float64Array;
  readonly #receiveSec: Float64Array;
  readonly #receiveNsec: Uint32Array;
  // NaN marks a message without a publish time.
  readonly #publishSec: Float64Array;
  readonly #publishNsec: Uint32Array;
  // Chunks belong to one RangeEntry, so they hold a single topic.
  readonly #topic: string = "";
  readonly #schemaIndex: Uint32Array;
  readonly #schemaNames: string[] = [];
  readonly #otherPositions: number[] = [];
  readonly #others: OtherResult[] = [];

  public constructor(
    items: readonly RawResult[],
    bytes: Uint8Array,
    offsets: readonly number[],
    lengths: readonly number[],
  ) {
    const messageCount = offsets.length;
    this.#length = items.length;
    this.#bytes = bytes;
    this.#offsets = Uint32Array.from(offsets);
    this.#lengths = Uint32Array.from(lengths);
    this.#sizesInBytes = new Float64Array(messageCount);
    this.#receiveSec = new Float64Array(messageCount);
    this.#receiveNsec = new Uint32Array(messageCount);
    this.#publishSec = new Float64Array(messageCount);
    this.#publishNsec = new Uint32Array(messageCount);
    this.#schemaIndex = new Uint32Array(messageCount);

    let messageIndex = 0;
    for (let position = 0; position < items.length; position++) {
      const item = items[position]!;
      if (item.type !== "message-event") {
        this.#otherPositions.push(position);
        this.#others.push(item);
        continue;
      }
      const { msgEvent } = item;
      this.#sizesInBytes[messageIndex] = msgEvent.sizeInBytes;
      this.#receiveSec[messageIndex] = msgEvent.receiveTime.sec;
      this.#receiveNsec[messageIndex] = msgEvent.receiveTime.nsec;
      this.#publishSec[messageIndex] = msgEvent.publishTime?.sec ?? Number.NaN;
      this.#publishNsec[messageIndex] = msgEvent.publishTime?.nsec ?? 0;
      this.#topic = msgEvent.topic;
      this.#schemaIndex[messageIndex] = PackedChunk.#indexOf(
        this.#schemaNames,
        msgEvent.schemaName,
      );
      messageIndex++;
    }
  }

  static #indexOf(values: string[], value: string): number {
    const index = values.indexOf(value);
    if (index !== -1) {
      return index;
    }
    values.push(value);
    return values.length - 1;
  }

  public length(): number {
    return this.#length;
  }

  public byteSize(): number {
    return (
      this.#bytes.byteLength +
      this.#offsets.byteLength +
      this.#lengths.byteLength +
      this.#sizesInBytes.byteLength +
      this.#receiveSec.byteLength +
      this.#receiveNsec.byteLength +
      this.#publishSec.byteLength +
      this.#publishNsec.byteLength +
      this.#schemaIndex.byteLength
    );
  }

  public resultAt(position: number): RawResult {
    checkPosition(position, this.#length);
    const otherIndex = lowerBound(this.#otherPositions, position);
    if (this.#otherPositions[otherIndex] === position) {
      return this.#others[otherIndex]!;
    }
    const messageIndex = position - otherIndex;
    const offset = this.#offsets[messageIndex]!;
    const msgEvent: MessageEvent<Uint8Array> = {
      topic: this.#topic,
      schemaName: this.#schemaNames[this.#schemaIndex[messageIndex]!]!,
      receiveTime: { sec: this.#receiveSec[messageIndex]!, nsec: this.#receiveNsec[messageIndex]! },
      message: this.#bytes.slice(offset, offset + this.#lengths[messageIndex]!),
      sizeInBytes: this.#sizesInBytes[messageIndex]!,
    };
    const publishSec = this.#publishSec[messageIndex]!;
    if (!Number.isNaN(publishSec)) {
      msgEvent.publishTime = { sec: publishSec, nsec: this.#publishNsec[messageIndex]! };
    }
    return { type: "message-event", msgEvent };
  }
}
