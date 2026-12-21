// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2019-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";

import { Immutable } from "@lichtblick/suite";
import { useMessagePipeline } from "@lichtblick/suite-base/components/MessagePipeline";
import { TabActiveContext } from "@lichtblick/suite-base/panels/Tab/TabActiveContext";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";

type Props = Immutable<{
  topic: string;
  schemaName?: string;
  datatypes: RosDatatypes;
  name: string;
}>;

// Registers a publisher with the player and returns a publish() function to publish data. This uses
// no-op functions if the player does not have the `advertise` capability
export default function usePublisher({
  topic,
  schemaName,
  datatypes,
  name,
}: Props): (msg: Record<string, unknown>) => void {
  const [id] = useState(() => uuidv4());
  const tabActive = useContext(TabActiveContext);
  const tabActiveRef = useRef(tabActive);
  const canPublish = useMessagePipeline((context) =>
    context.playerState.capabilities.includes(PLAYER_CAPABILITIES.advertise),
  );
  const publish = useMessagePipeline((context) => context.publish);
  const setPublishers = useMessagePipeline((context) => context.setPublishers);
  useLayoutEffect(() => {
    tabActiveRef.current = tabActive;
    if (tabActive && canPublish && topic && schemaName) {
      setPublishers(id, [{ topic, schemaName, options: { datatypes } }]);
      return () => {
        tabActiveRef.current = false;
        setPublishers(id, []);
      };
    } else {
      return undefined;
    }
  }, [id, topic, schemaName, datatypes, name, setPublishers, canPublish, tabActive]);

  return useCallback(
    (msg) => {
      if (canPublish && tabActiveRef.current) {
        publish({ topic, msg });
      }
    },
    [publish, topic, canPublish],
  );
}
