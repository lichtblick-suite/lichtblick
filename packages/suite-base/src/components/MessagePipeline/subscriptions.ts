// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import moize from "moize";
import * as R from "ramda";

import { Immutable } from "@lichtblick/suite";
import {
  applySamplingGuardToSubscription,
  mergeSubscriptionSampling,
  SubscriptionSampling,
} from "@lichtblick/suite-base/players/samplingGuard";
import { InternalSubscribePayload, SubscribePayload } from "@lichtblick/suite-base/players/types";

/**
 * Create a deep equal memoized identify function. Used for stabilizing the subscription payloads we
 * send on to the player.
 *
 * Note that this has unlimited cache size so it should be managed by some containing scope.
 */
export function makeSubscriptionMemoizer(): (val: SubscribePayload) => SubscribePayload {
  return moize((val: SubscribePayload) => val, { isDeepEqual: true, maxSize: Infinity });
}

/**
 * Merge two SubscribePayloads, using either all of the fields or the union of
 * the specific fields requested.
 */
function mergeSubscription(
  a: Immutable<InternalSubscribePayload>,
  b: Immutable<InternalSubscribePayload>,
): Immutable<InternalSubscribePayload> {
  const isAllFields = a.fields == undefined || b.fields == undefined;
  const fields = R.pipe(
    R.chain((payload: Immutable<SubscribePayload>): readonly string[] => payload.fields ?? []),
    R.map((v) => v.trim()),
    R.filter((v: string) => v.length > 0),
    R.uniq,
  )([a, b]);

  return {
    ...a,
    channelIds:
      a.channelIds == undefined || b.channelIds == undefined
        ? undefined
        : [...new Set([...a.channelIds, ...b.channelIds])],
    fields: fields.length > 0 && !isAllFields ? fields : undefined,
  };
}

function denormalizeSubscriptions(
  subscriptions: Immutable<InternalSubscribePayload[]>,
  selectionKey: (subscription: Immutable<InternalSubscribePayload>) => string,
): Immutable<InternalSubscribePayload[]> {
  const samplingByTopic = new Map<string, Immutable<SubscriptionSampling>>();
  for (const subscription of subscriptions) {
    const previous = samplingByTopic.get(subscription.topic);
    samplingByTopic.set(
      subscription.topic,
      previous == undefined ? subscription : mergeSubscriptionSampling(previous, subscription),
    );
  }
  return R.pipe(
    R.groupBy(selectionKey),
    R.values,
    // Filter out any set of payloads that contains _only_ empty `fields`
    R.filter((payloads: Immutable<InternalSubscribePayload[]> | undefined) => {
      // Handle this later
      if (payloads == undefined) {
        return true;
      }

      return !payloads.every((v: Immutable<InternalSubscribePayload>) => v.fields?.length === 0);
    }),
    // Now reduce them down to a single payload for each topic
    R.chain(
      (
        payloads: Immutable<InternalSubscribePayload[]> | undefined,
      ): Immutable<InternalSubscribePayload>[] => {
        const first = payloads?.[0];
        if (payloads == undefined || first == undefined || payloads.length === 0) {
          return [];
        }
        const merged = R.reduce(mergeSubscription, first, payloads.slice(1));
        const sampling = samplingByTopic.get(first.topic);
        return [
          applySamplingGuardToSubscription({
            ...merged,
            samplingRequest: sampling?.samplingRequest,
            samplingAuthorized: sampling?.samplingAuthorized,
          }),
        ];
      },
    ),
  )(subscriptions);
}

function mergeSubscriptionGroups(
  subscriptions: Immutable<InternalSubscribePayload[]>,
  selectionKey: (subscription: Immutable<InternalSubscribePayload>) => string,
): Immutable<InternalSubscribePayload[]> {
  return R.pipe(
    R.chain((v: Immutable<InternalSubscribePayload>): Immutable<InternalSubscribePayload>[] => {
      const { preloadType } = v;
      if (preloadType !== "full") {
        return [v];
      }

      // a "full" subscription to all fields implies a "partial" subscription
      // to those fields, too
      return [v, { ...v, preloadType: "partial" }];
    }),
    R.partition((v: Immutable<InternalSubscribePayload>) => v.preloadType === "full"),
    ([full, partial]) => [
      ...denormalizeSubscriptions(full, selectionKey),
      ...denormalizeSubscriptions(partial, selectionKey),
    ],
  )(subscriptions);
}

/**
 * Explicit selections for the same topic merge by unioning their channel IDs.
 * Topic-wide requirements remain separate until native dependencies are resolved.
 * Sampling compatibility and authorization remain shared by topic and preload category.
 */
export function mergeSubscriptions(
  subscriptions: Immutable<InternalSubscribePayload[]>,
): Immutable<InternalSubscribePayload[]> {
  return mergeSubscriptionGroups(
    subscriptions,
    (subscription) =>
      `${subscription.channelIds == undefined ? "topic" : "channel"}:${subscription.topic}`,
  );
}

/** Combine resolved native source requirements, where a topic-wide request covers native IDs. */
export function mergeSourceSubscriptions(
  subscriptions: Immutable<InternalSubscribePayload[]>,
): InternalSubscribePayload[] {
  return mergeSubscriptionGroups(subscriptions, (subscription) => subscription.topic).map(
    (subscription) => ({
      ...subscription,
      channelIds: subscription.channelIds == undefined ? undefined : [...subscription.channelIds],
      fields: subscription.fields == undefined ? undefined : [...subscription.fields],
    }),
  );
}
