// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";
import { IteratorResult } from "@lichtblick/suite-base/players/IterablePlayer/IIterableSource";

type RawResult = Readonly<IteratorResult<Uint8Array>>;

/** Raw results as serialized sources produce them: bytes as message, no topicConfig. */
export default class RawResultBuilder {
  public static message(props: Partial<MessageEvent<Uint8Array>> = {}): RawResult {
    const message = props.message ?? new Uint8Array([1, 2, 3]);
    return {
      type: "message-event",
      msgEvent: {
        topic: "/a",
        schemaName: "pkg/Msg",
        receiveTime: { sec: 1, nsec: 0 },
        publishTime: { sec: 1, nsec: 0 },
        sizeInBytes: message.byteLength,
        ...props,
        message,
      },
    };
  }

  /** A message at `sec` whose bytes are `byteLength` copies of `sec`, so messages differ. */
  public static messageAt(sec: number, byteLength = 3): RawResult {
    return RawResultBuilder.message({
      receiveTime: { sec, nsec: 0 },
      publishTime: { sec, nsec: 0 },
      message: new Uint8Array(byteLength).fill(sec % 256),
    });
  }

  public static alert(message = "careful"): RawResult {
    return { type: "alert", connectionId: 1, alert: { severity: "warn", message } };
  }

  public static stamp(sec: number): RawResult {
    return { type: "stamp", stamp: { sec, nsec: 0 } };
  }
}
