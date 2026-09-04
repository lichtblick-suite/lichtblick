// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Time, compare } from "@lichtblick/rostime";
import {
  GetBackfillMessagesArgs,
  IIterableSource,
} from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";
import { MessageEvent } from "@lichtblick/suite-base/players/types";

/**
 * Returns true if the source's time range [getStart(), getEnd()] overlaps with
 * the query range [start, end]. If the source does not report start/end times,
 * returns true (conservative — assume it might be relevant).
 */
export function sourceOverlapsRange<T>(
  source: IIterableSource<T>,
  start?: Time,
  end?: Time,
): boolean {
  // If no query range is specified, all sources are relevant
  if (!start || !end) {
    return true;
  }

  const sourceStart = source.getStart?.();
  const sourceEnd = source.getEnd?.();

  // If the source doesn't report its time range, assume it's relevant
  if (!sourceStart || !sourceEnd) {
    return true;
  }

  // Two ranges [A, B] and [C, D] overlap iff A <= D && C <= B
  return compare(sourceStart, end) <= 0 && compare(start, sourceEnd) <= 0;
}

/**
 * Filters sources to only those whose time range overlaps with [start, end].
 * Sources without getStart/getEnd are always included.
 */
export function filterSourcesByTimeRange<T>(
  sources: IIterableSource<T>[],
  start?: Time,
  end?: Time,
): IIterableSource<T>[] {
  return sources.filter((source) => sourceOverlapsRange(source, start, end));
}

/**
 * For backfill operations, returns sources that could contain messages at or before
 * the given time. A source is relevant if its start time is <= the backfill time.
 */
export function filterSourcesForBackfill<T>(
  sources: IIterableSource<T>[],
  time: Time,
): IIterableSource<T>[] {
  return sources.filter((source) => {
    const sourceStart = source.getStart?.();
    // If the source doesn't report start time, include it conservatively
    if (!sourceStart) {
      return true;
    }
    // Source is relevant if it starts at or before the backfill time
    return compare(sourceStart, time) <= 0;
  });
}

/**
 * Collects the latest backfill message per topic from relevant sources. Sources whose end time
 * predates an already found message cannot improve that topic and need not be queried for it.
 * Shared by the aggregate sources (MultiIterableSource, CombinedIterableSource).
 */
export async function getBackfillMessagesFromSources(
  sources: IIterableSource<Uint8Array>[],
  args: GetBackfillMessagesArgs,
): Promise<MessageEvent<Uint8Array>[]> {
  const relevantSources = filterSourcesForBackfill(sources, args.time);

  if (args.topics.size === 0) {
    return [];
  }

  const latestByTopic = new Map<string, MessageEvent<Uint8Array>>();
  for (let index = relevantSources.length - 1; index >= 0; index--) {
    const source = relevantSources[index]!;
    const sourceEnd = source.getEnd?.();
    // Give each source an independent snapshot. Without an end time, conservatively request every
    // topic: sources can overlap and need not be ordered by time.
    const topics = new Map(args.topics);
    if (sourceEnd) {
      for (const [topic, message] of latestByTopic) {
        if (compare(sourceEnd, message.receiveTime) < 0) {
          topics.delete(topic);
        }
      }
    }
    if (topics.size === 0) {
      continue;
    }
    const messages = await source.getBackfillMessages({ ...args, topics });

    if (messages.length === 0) {
      continue;
    }

    for (const message of messages) {
      if (!topics.has(message.topic)) {
        continue;
      }

      const previous = latestByTopic.get(message.topic);
      if (!previous || compare(previous.receiveTime, message.receiveTime) < 0) {
        latestByTopic.set(message.topic, message);
      }
    }
  }

  return Array.from(latestByTopic.values());
}
