// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Immutable } from "@lichtblick/suite";
import { InternalSubscribePayload } from "@lichtblick/suite-base/players/types";

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export type SubscriptionSampling = Pick<
  InternalSubscribePayload,
  "samplingRequest" | "samplingAuthorized"
>;

/** Combine compatible sampling requirements before guarding the complete subscription group. */
export function mergeSubscriptionSampling(
  a: Immutable<SubscriptionSampling>,
  b: Immutable<SubscriptionSampling>,
): SubscriptionSampling {
  const sameSamplingMode =
    a.samplingRequest?.mode != undefined && a.samplingRequest.mode === b.samplingRequest?.mode;
  const samplingRequest = sameSamplingMode ? a.samplingRequest : undefined;
  const samplingAuthorized =
    sameSamplingMode && (a.samplingAuthorized === true || b.samplingAuthorized === true)
      ? true
      : undefined;

  return { samplingRequest, samplingAuthorized };
}

/**
 * Shared sampling authorization guard.
 *
 * Sampling requests are honored only when the subscription also carries
 * internal sampling authorization from trusted pipeline code.
 */
export function applySamplingGuardToSubscription<T extends SubscriptionSampling>(subscription: T): T {
  if (
    subscription.samplingRequest?.mode === "latest-per-render-tick" &&
    subscription.samplingAuthorized !== true
  ) {
    return {
      ...subscription,
      samplingRequest: undefined,
      samplingAuthorized: undefined,
    };
  }

  return subscription;
}

/**
 * Applies the shared sampling guard to an array of subscriptions.
 */
export function applySamplingGuardToSubscriptions<T extends SubscriptionSampling>(
  subscriptions: readonly T[],
): T[] {
  return subscriptions.map((subscription) => applySamplingGuardToSubscription(subscription));
}
