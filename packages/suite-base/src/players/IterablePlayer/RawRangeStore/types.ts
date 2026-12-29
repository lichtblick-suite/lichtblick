// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { IteratorResult } from "../IIterableSource";

export type RawResult = Readonly<IteratorResult<Uint8Array>>;

export type EntryStatus = "loading" | "complete" | "failed" | "abandoned";

/** Where a reader is in a {@link RangeEntry}: a chunk index and a result position within it. */
export type ChunkPosition = { chunk: number; item: number };

export type RangeEntryOptions = {
  /** Seal a chunk once its message bytes reach this size. */
  targetChunkBytes: number;
  /** Seal a chunk once it holds this many messages. */
  targetChunkMessages: number;
};

/** A chunk of one topic's results in source order. */
export interface ChunkView {
  /** Number of results (messages, alerts and stamps). */
  length(): number;
  /** Estimated memory held by the chunk. */
  byteSize(): number;
  /**
   * Message events come with their own compact copy of the bytes: decoders return byte fields as
   * views into their input, so readers must never share them. Throws for positions out of range.
   */
  resultAt(position: number): RawResult;
}
