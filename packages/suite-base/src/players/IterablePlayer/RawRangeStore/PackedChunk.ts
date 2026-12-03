// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";

import { ChunkView, RawResult } from "./types";

type OtherResult = Exclude<RawResult, { type: "message-event" }>;

// Decoders return byte fields as views into their input, so every reader needs its own bytes.
function copyBytes(bytes: Uint8Array): Uint8Array {
  return bytes.slice();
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
 * The chunk currently being filled. It keeps results as they came from the source until it is
 * sealed into a {@link PackedChunk}.
 */
export class OpenChunk implements ChunkView {
  readonly #items: RawResult[] = [];
  #messageCount = 0;
  #messageBytes = 0;

  public append(result: RawResult): void {
    this.#items.push(result);
    if (result.type === "message-event") {
      this.#messageCount++;
      this.#messageBytes += result.msgEvent.message.byteLength;
    }
  }

  public length(): number {
    return this.#items.length;
  }

  public messageCount(): number {
    return this.#messageCount;
  }

  public messageBytes(): number {
    return this.#messageBytes;
  }

  public byteSize(): number {
    return this.#messageBytes;
  }

  public resultAt(position: number): RawResult {
    const result = this.#items[position]!;
    if (result.type !== "message-event") {
      return result;
    }
    return {
      type: "message-event",
      msgEvent: { ...result.msgEvent, message: copyBytes(result.msgEvent.message) },
    };
  }

  public seal(): PackedChunk {
    return new PackedChunk(this.#items, this.#messageCount, this.#messageBytes);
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
  readonly #topicIndex: Uint16Array;
  readonly #schemaIndex: Uint16Array;
  readonly #topics: string[] = [];
  readonly #schemaNames: string[] = [];
  readonly #otherPositions: number[] = [];
  readonly #others: OtherResult[] = [];

  public constructor(items: readonly RawResult[], messageCount: number, messageBytes: number) {
    this.#length = items.length;
    this.#bytes = new Uint8Array(messageBytes);
    this.#offsets = new Uint32Array(messageCount);
    this.#lengths = new Uint32Array(messageCount);
    this.#sizesInBytes = new Float64Array(messageCount);
    this.#receiveSec = new Float64Array(messageCount);
    this.#receiveNsec = new Uint32Array(messageCount);
    this.#publishSec = new Float64Array(messageCount);
    this.#publishNsec = new Uint32Array(messageCount);
    this.#topicIndex = new Uint16Array(messageCount);
    this.#schemaIndex = new Uint16Array(messageCount);

    let messageIndex = 0;
    let offset = 0;
    for (let position = 0; position < items.length; position++) {
      const item = items[position]!;
      if (item.type !== "message-event") {
        this.#otherPositions.push(position);
        this.#others.push(item);
        continue;
      }
      const { msgEvent } = item;
      this.#bytes.set(msgEvent.message, offset);
      this.#offsets[messageIndex] = offset;
      this.#lengths[messageIndex] = msgEvent.message.byteLength;
      this.#sizesInBytes[messageIndex] = msgEvent.sizeInBytes;
      this.#receiveSec[messageIndex] = msgEvent.receiveTime.sec;
      this.#receiveNsec[messageIndex] = msgEvent.receiveTime.nsec;
      this.#publishSec[messageIndex] = msgEvent.publishTime?.sec ?? NaN;
      this.#publishNsec[messageIndex] = msgEvent.publishTime?.nsec ?? 0;
      this.#topicIndex[messageIndex] = PackedChunk.#indexOf(this.#topics, msgEvent.topic);
      this.#schemaIndex[messageIndex] = PackedChunk.#indexOf(
        this.#schemaNames,
        msgEvent.schemaName,
      );
      offset += msgEvent.message.byteLength;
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
      this.#topicIndex.byteLength +
      this.#schemaIndex.byteLength
    );
  }

  public resultAt(position: number): RawResult {
    const otherIndex = lowerBound(this.#otherPositions, position);
    if (this.#otherPositions[otherIndex] === position) {
      return this.#others[otherIndex]!;
    }
    const messageIndex = position - otherIndex;
    const offset = this.#offsets[messageIndex]!;
    const publishSec = this.#publishSec[messageIndex]!;
    const msgEvent: MessageEvent<Uint8Array> = {
      topic: this.#topics[this.#topicIndex[messageIndex]!]!,
      schemaName: this.#schemaNames[this.#schemaIndex[messageIndex]!]!,
      receiveTime: { sec: this.#receiveSec[messageIndex]!, nsec: this.#receiveNsec[messageIndex]! },
      publishTime: Number.isNaN(publishSec)
        ? undefined
        : { sec: publishSec, nsec: this.#publishNsec[messageIndex]! },
      message: this.#bytes.slice(offset, offset + this.#lengths[messageIndex]!),
      sizeInBytes: this.#sizesInBytes[messageIndex]!,
    };
    return { type: "message-event", msgEvent };
  }
}
