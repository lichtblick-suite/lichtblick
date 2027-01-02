// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { Grammar, Parser } from "nearley";

import grammar from "./grammar.ne";
import { MessagePath } from "./types";

const grammarObj = Grammar.fromCompiled(grammar);

/** Wrap topic name in double quotes if it contains special characters */
export function quoteTopicNameIfNeeded(name: string): string {
  // Pattern should match `slashID` in grammar.ne without a leading '-' (which parses as unary minus in expressions)
  if (name.match(/^[a-zA-Z0-9_/][a-zA-Z0-9_/-]*$/)) {
    return name;
  }
  return `"${name.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

/** Wrap field name in double quotes if it contains special characters */
export function quoteFieldNameIfNeeded(name: string): string {
  // Pattern should match `id` in grammar.ne
  if (name.match(/^[a-zA-Z0-9_-]+$/)) {
    return name;
  }
  return `"${name.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

const MAX_MESSAGE_PATH_CACHE_SIZE = 512;
const cacheMessagePath = new Map<string, MessagePath>();

function freezeMessagePath(path: MessagePath): MessagePath {
  for (const part of path.messagePath) {
    if (part.type === "filter") {
      Object.freeze(part.path);
      if (typeof part.value === "object") {
        Object.freeze(part.value);
      }
    } else if (part.type === "slice") {
      if (typeof part.start === "object") {
        Object.freeze(part.start);
      }
      if (typeof part.end === "object") {
        Object.freeze(part.end);
      }
    }
    Object.freeze(part);
  }
  Object.freeze(path.messagePath);
  return Object.freeze(path);
}

const parseMessagePath = (path: string): MessagePath | undefined => {
  const cached = cacheMessagePath.get(path);
  if (cached != undefined) {
    cacheMessagePath.delete(path);
    cacheMessagePath.set(path, cached);
    return cached;
  }

  const parser = new Parser(grammarObj);
  try {
    const feedResults = parser.feed(path).results;
    const result = feedResults[0] as MessagePath | undefined;
    if (result != undefined) {
      freezeMessagePath(result);
      if (cacheMessagePath.size >= MAX_MESSAGE_PATH_CACHE_SIZE) {
        const oldestKey = cacheMessagePath.keys().next().value;
        if (oldestKey != undefined) {
          cacheMessagePath.delete(oldestKey);
        }
      }
      cacheMessagePath.set(path, result);
    }
    return result;
  } catch (err: unknown) {
    console.error("Error parsing message path", err);
    return undefined;
  }
};

export { parseMessagePath };
