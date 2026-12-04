// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/** A chunk is sealed once its message bytes reach this size. */
export const DEFAULT_CHUNK_TARGET_BYTES = 2 * 1024 * 1024;

/**
 * Estimated bytes the store may keep: raw message bytes plus an estimate of per-message object
 * overhead. It is checked whenever a chunk is sealed, so the store can briefly go over it.
 */
export const DEFAULT_MAX_STORE_BYTES = 1024 * 1024 * 1024;

/** A chunk is also sealed at this many messages, so many small messages don't stay unpacked. */
export const DEFAULT_CHUNK_TARGET_MESSAGES = 4096;

/** Measured cost of one unpacked message (event object, Uint8Array and ArrayBuffer) on top of its bytes. */
export const OPEN_CHUNK_MESSAGE_OVERHEAD_BYTES = 340;

/** Work time after which the store lets the browser render and handle input before going on. */
export const STORE_SLICE_MS = 8;
