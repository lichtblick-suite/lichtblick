// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useEffect, useMemo, useState } from "react";

import { MessagePath, MessagePathStructureItem } from "@lichtblick/message-path";
import { useDataSourceInfo } from "@lichtblick/suite-base/PanelAPI";
import { extractLegacyScalarModifier } from "@lichtblick/suite-base/components/MessagePathSyntax/evaluateMessagePathExpression";
import {
  messagePathStructures,
  traverseStructure,
} from "@lichtblick/suite-base/components/MessagePathSyntax/messagePathsForDatatype";
import { parsePathWithLegacyFallback } from "@lichtblick/suite-base/components/MessagePathSyntax/useCachedGetMessagePathDataItems";
import { useMessageDataItem } from "@lichtblick/suite-base/components/MessagePathSyntax/useMessageDataItem";
import { usePanelContext } from "@lichtblick/suite-base/components/PanelContext";
import { Topic } from "@lichtblick/suite-base/players/types";

import { PATH_NAME_AGGREGATOR, PREV_MSG_METHOD } from "./constants";
import { NodeState } from "./types";
import type {
  UseSharedRawMessagesLogicProps,
  SharedConfig,
  UseSharedRawMessagesLogicResult,
} from "./types";
import { dataWithoutWrappingArray, generateDeepKeyPaths, toggleExpansion } from "./utils";

const LATEST_PER_RENDER_TICK_SAMPLING = Object.freeze({
  mode: "latest-per-render-tick" as const,
});

/**
 * Shared hook that contains all the common logic for both RawMessages and RawMessagesVirtual panels.
 * This includes state management, message subscriptions, expansion logic, and common callbacks.
 */
export function useSharedRawMessagesLogic<T extends SharedConfig>({
  config,
  saveConfig,
}: UseSharedRawMessagesLogicProps<T>): UseSharedRawMessagesLogicResult {
  const { topicPath, diffMethod, diffTopicPath, diffEnabled } = config;
  const { topics, datatypes } = useDataSourceInfo();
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
          saveConfig({ topicPath: path.path } as Partial<T>);
          setExpansion("none");
        }
      },
    });
  }, [setMessagePathDropConfig, saveConfig]);

  const topicsByName = useMemo(() => {
    const map: Record<string, Topic> = {};
    for (const t of topics) {
      map[t.name] = t;
    }
    return map;
  }, [topics]);

  const parsedExpression = useMemo(
    () => parsePathWithLegacyFallback(topicPath, topicsByName),
    [topicPath, topicsByName],
  );

  const topicRosPath: MessagePath | undefined = useMemo(() => {
    if (!parsedExpression) {
      return undefined;
    }
    if (parsedExpression.ast.type === "path") {
      return parsedExpression.ast.path;
    }
    return extractLegacyScalarModifier(parsedExpression)?.path as MessagePath | undefined;
  }, [parsedExpression]);

  const topic: Topic | undefined =
    parsedExpression?.topicName != undefined ? topicsByName[parsedExpression.topicName] : undefined;

  const structures = useMemo(() => messagePathStructures(datatypes), [datatypes]);

  const rootStructureItem: MessagePathStructureItem | undefined = useMemo(() => {
    if (!topic || !topicRosPath || topic.schemaName == undefined) {
      return;
    }
    return traverseStructure(structures[topic.schemaName], topicRosPath.messagePath).structureItem;
  }, [structures, topic, topicRosPath]);

  const [expansion, setExpansion] = useState(config.expansion);

  const samplingRequest = LATEST_PER_RENDER_TICK_SAMPLING;
  const matchedMessages = useMessageDataItem(topic ? topicPath : "", {
    historySize: 2,
    samplingRequest,
  });
  const diffMessages = useMessageDataItem(diffEnabled ? diffTopicPath : "", { samplingRequest });

  const diffTopicObj = diffMessages[0];
  const currTickObj = matchedMessages[matchedMessages.length - 1];
  const prevTickObj = matchedMessages[matchedMessages.length - 2];

  const inTimetickDiffMode = diffEnabled && diffMethod === PREV_MSG_METHOD;
  const baseItem = inTimetickDiffMode ? prevTickObj : currTickObj;
  const diffItem = inTimetickDiffMode ? currTickObj : diffTopicObj;

  const nodes = useMemo(() => {
    if (baseItem) {
      const data = dataWithoutWrappingArray(baseItem.queriedData.map(({ value }) => value));
      return generateDeepKeyPaths(data);
    } else {
      return new Set<string>();
    }
  }, [baseItem]);

  const canExpandAll = useMemo(() => {
    if (expansion === "none") {
      return true;
    }
    if (expansion === "all") {
      return false;
    }
    return typeof expansion === "object" && Object.values(expansion).includes(NodeState.Collapsed);
  }, [expansion]);

  const onTopicPathChange = useCallback(
    (newTopicPath: string) => {
      setExpansion("none");
      saveConfig({ topicPath: newTopicPath } as Partial<T>);
    },
    [saveConfig],
  );

  const onDiffTopicPathChange = useCallback(
    (newDiffTopicPath: string) => {
      saveConfig({ diffTopicPath: newDiffTopicPath } as Partial<T>);
    },
    [saveConfig],
  );

  const onToggleDiff = useCallback(() => {
    saveConfig({ diffEnabled: !diffEnabled } as Partial<T>);
  }, [diffEnabled, saveConfig]);

  const onToggleExpandAll = useCallback(() => {
    setExpansion(canExpandAll ? "all" : "none");
  }, [canExpandAll]);

  const onLabelClick = useCallback(
    (keypath: (string | number)[]) => {
      setExpansion((old) =>
        toggleExpansion(old ?? "none", nodes, keypath.join(PATH_NAME_AGGREGATOR)),
      );
    },
    [nodes],
  );

  useEffect(() => {
    saveConfig({ expansion } as Partial<T>);
  }, [expansion, saveConfig]);

  return {
    topicRosPath,
    topic,
    rootStructureItem,
    baseItem,
    diffItem,
    expansion,
    setExpansion,
    nodes,
    canExpandAll,
    onTopicPathChange,
    onDiffTopicPathChange,
    onToggleDiff,
    onToggleExpandAll,
    onLabelClick,
  };
}
