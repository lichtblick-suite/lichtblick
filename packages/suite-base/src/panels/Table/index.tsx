// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2020-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { useEffect } from "react";
import { makeStyles } from "tss-react/mui";

import { MessagePathExpression } from "@lichtblick/message-path";
import { useDataSourceInfo, useMessagesByTopic } from "@lichtblick/suite-base/PanelAPI";
import EmptyState from "@lichtblick/suite-base/components/EmptyState";
import MessagePathInput from "@lichtblick/suite-base/components/MessagePathSyntax/MessagePathInput";
import {
  buildTopicPresenceMap,
  parsePathWithLegacyFallback,
  useCachedGetMessagePathDataItems,
} from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import Panel from "@lichtblick/suite-base/components/Panel";
import { usePanelContext } from "@lichtblick/suite-base/components/PanelContext";
import PanelToolbar from "@lichtblick/suite-base/components/PanelToolbar";
import Stack from "@lichtblick/suite-base/components/Stack";
import { SaveConfig } from "@lichtblick/suite-base/types/panels";
import { customTypography } from "@lichtblick/theme";

import Table from "./Table";

type Config = { topicPath: string };
type Props = { config: Config; saveConfig: SaveConfig<Config> };

const TABLE_VALID_TYPES = ["message", "array"] as const;

const useStyles = makeStyles()(() => ({
  toolbar: {
    paddingBlock: 0,
  },
  monospace: {
    fontFamily: customTypography.fontMonospace,
  },
}));

function TablePanel({ config, saveConfig }: Props) {
  const { topicPath } = config;
  const { classes } = useStyles();
  const onTopicPathChange = React.useCallback(
    (newTopicPath: string) => {
      saveConfig({ topicPath: newTopicPath });
    },
    [saveConfig],
  );

  const { topics } = useDataSourceInfo();
  const topicsByName = React.useMemo(() => buildTopicPresenceMap(topics), [topics]);

  const topicRosPath: MessagePathExpression | undefined = React.useMemo(
    () => parsePathWithLegacyFallback(topicPath, topicsByName),
    [topicPath, topicsByName],
  );
  const topicName = topicRosPath?.topicName ?? "";
  const msgs = useMessagesByTopic({ topics: [topicName], historySize: 1 })[topicName];
  const cachedGetMessagePathDataItems = useCachedGetMessagePathDataItems([topicPath]);
  const msg = msgs?.[0];
  const cachedMessages = msg ? (cachedGetMessagePathDataItems(topicPath, msg) ?? []) : [];
  const firstCachedMessage = cachedMessages[0];

  const { setMessagePathDropConfig } = usePanelContext();

  useEffect(() => {
    setMessagePathDropConfig({
      getDropStatus(paths) {
        if (paths.length !== 1) {
          return { canDrop: false };
        }
        return { canDrop: true, effect: "replace" };
      },
      handleDrop(paths) {
        const path = paths[0];
        if (path) {
          saveConfig({ topicPath: path.path });
        }
      },
    });
  }, [setMessagePathDropConfig, saveConfig]);

  return (
    <Stack flex="auto" overflow="hidden" position="relative">
      <PanelToolbar className={classes.toolbar}>
        <MessagePathInput
          index={0}
          path={topicPath}
          onChange={onTopicPathChange}
          validTypes={TABLE_VALID_TYPES}
        />
      </PanelToolbar>
      {topicPath.length === 0 && <EmptyState>No topic selected</EmptyState>}
      {topicPath.length !== 0 && cachedMessages.length === 0 && (
        <EmptyState>Waiting for next message…</EmptyState>
      )}
      {topicPath.length !== 0 && firstCachedMessage && (
        <Stack overflow="auto" className={classes.monospace}>
          <Table value={firstCachedMessage.value} accessorPath="" />
        </Stack>
      )}
    </Stack>
  );
}

TablePanel.panelType = "Table";
TablePanel.defaultConfig = {
  topicPath: "",
};

export default Panel(TablePanel);
