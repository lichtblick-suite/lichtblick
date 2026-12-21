// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { InternalSubscribePayload, SubscribePayload } from "@lichtblick/suite-base/players/types";
import { BasicBuilder } from "@lichtblick/test-builders";

import {
  applySamplingGuardToSubscription,
  applySamplingGuardToSubscriptions,
  mergeSubscriptionSampling,
  SubscriptionSampling,
} from "./samplingGuard";

describe("samplingGuard", () => {
  const topic = `/${BasicBuilder.string()}`;

  it("applySamplingGuardToSubscription removes unapproved sampling request", () => {
    // Given
    const subscription: SubscribePayload = {
      topic,
      samplingRequest: { mode: "latest-per-render-tick" },
    };

    // When
    const result = applySamplingGuardToSubscription(subscription);

    // Then
    expect(result).toEqual({ topic, samplingAuthorized: undefined, samplingRequest: undefined });
  });

  it("drops sampling requests without internal authorization", () => {
    // Given
    const input: SubscribePayload[] = [
      {
        topic,
        samplingRequest: { mode: "latest-per-render-tick" },
      },
    ];

    // When
    const result = applySamplingGuardToSubscriptions(input);

    // Then
    expect(result).toEqual([{ topic }]);
  });

  it("keeps sampling requests with internal authorization", () => {
    // Given
    const input: InternalSubscribePayload[] = [
      {
        topic,
        samplingRequest: { mode: "latest-per-render-tick" },
        samplingAuthorized: true,
      },
    ];

    // When
    const result = applySamplingGuardToSubscriptions(input);

    // Then
    expect(result).toEqual(input);
  });

  it.each([false, true])("shares compatible sampling authorization, reversed=%s", (reversed) => {
    const requested: SubscriptionSampling = {
      samplingRequest: { mode: "latest-per-render-tick" },
    };
    const authorized: SubscriptionSampling = { ...requested, samplingAuthorized: true };
    const merged = reversed
      ? mergeSubscriptionSampling(authorized, requested)
      : mergeSubscriptionSampling(requested, authorized);
    expect(merged).toEqual({
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: true,
    });
  });

  it.each([false, true])("disables sampling when a request requires all messages, reversed=%s", (reversed) => {
    const sampled: SubscriptionSampling = {
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: true,
    };
    const merged = reversed
      ? mergeSubscriptionSampling({}, sampled)
      : mergeSubscriptionSampling(sampled, {});
    expect(merged).toEqual({ samplingRequest: undefined, samplingAuthorized: undefined });
  });

  it("keeps compatible requests until the complete group is authorized", () => {
    const requested: SubscriptionSampling = {
      samplingRequest: { mode: "latest-per-render-tick" },
    };
    const merged = mergeSubscriptionSampling(requested, requested);
    expect(merged).toEqual({
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: undefined,
    });
    expect(applySamplingGuardToSubscription({ topic, ...merged })).toEqual({
      topic,
      samplingRequest: undefined,
      samplingAuthorized: undefined,
    });
    const authorized = mergeSubscriptionSampling(merged, {
      ...requested,
      samplingAuthorized: true,
    });
    expect(applySamplingGuardToSubscription({ topic, ...authorized })).toEqual({
      topic,
      samplingRequest: { mode: "latest-per-render-tick" },
      samplingAuthorized: true,
    });
  });
});
