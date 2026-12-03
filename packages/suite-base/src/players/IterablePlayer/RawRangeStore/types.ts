// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { IteratorResult } from "../IIterableSource";

export type RawResult = Readonly<IteratorResult<Uint8Array>>;

export type EntryStatus = "loading" | "complete" | "failed";

/** Where a reader is in a {@link RangeEntry}: a chunk index and a result position within it. */
export type ChunkPosition = { chunk: number; item: number };

/** A chunk of one topic's results in source order. */
export interface ChunkView {
  /** Number of results (messages, alerts and stamps). */
  length(): number;
  /** Bytes held by the chunk, including its index arrays. */
  byteSize(): number;
  /** Message events come with their own copy of the bytes, so readers never share them. */
  resultAt(position: number): RawResult;
}
