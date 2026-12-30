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

import * as _ from "lodash-es";
import { useCallback, useMemo } from "react";

import { filterMap } from "@lichtblick/den/collection";
import {
  ExpressionNode,
  quoteTopicNameIfNeeded,
  parseMessagePath,
  tryParseMessagePathExpression,
  MessagePath,
  MessagePathExpression,
  MessagePathPart,
  MessagePathStructureItem,
  MessagePathStructureItemMessage,
  PrimitiveType,
} from "@lichtblick/message-path";
import * as PanelAPI from "@lichtblick/suite-base/PanelAPI";
import { Autocomplete } from "@lichtblick/suite-base/components/Autocomplete";
import { IAutocomplete } from "@lichtblick/suite-base/components/Autocomplete/types";
import { useStyles } from "@lichtblick/suite-base/components/MessagePathSyntax/MessagePathInput.style";
import {
  MessagePathInputBaseProps,
  StructureTraversalResult,
} from "@lichtblick/suite-base/components/MessagePathSyntax/types";
import { useStructuredItemsByPath } from "@lichtblick/suite-base/components/MessagePathSyntax/useStructureItemsByPath";
import useGlobalVariables, {
  GlobalVariables,
} from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { Topic } from "@lichtblick/suite-base/players/types";

import { extractLegacyScalarModifier } from "./evaluateMessagePathExpression";
import {
  traverseStructure,
  messagePathStructures,
  messagePathsForStructure,
  validTerminatingStructureItem,
} from "./messagePathsForDatatype";

export function tryToSetDefaultGlobalVar(
  variableName: string,
  setGlobalVariables: (arg0: GlobalVariables) => void,
): boolean {
  const defaultGlobalVars = new Map<string, GlobalVariables>();
  const defaultVar = defaultGlobalVars.get(variableName);
  if (defaultVar) {
    setGlobalVariables({ [variableName]: defaultVar });
    return true;
  }
  return false;
}

export function getFirstInvalidVariableFromRosPath(
  rosPath: MessagePath,
  globalVariables: GlobalVariables,
  setGlobalVariables: (arg0: GlobalVariables) => void,
): { variableName: string; loc: number } | undefined {
  const { messagePath } = rosPath;
  const globalVars = Object.keys(globalVariables);
  return _.flatMap(messagePath, (path) => {
    const messagePathParts = [];
    if (
      path.type === "filter" &&
      typeof path.value === "object" &&
      !globalVars.includes(path.value.variableName)
    ) {
      const [variableName, loc] = [path.value.variableName, path.valueLoc];
      messagePathParts.push({ variableName, loc });
    } else if (path.type === "slice") {
      if (typeof path.start === "object" && !globalVars.includes(path.start.variableName)) {
        const [variableName, loc] = [path.start.variableName, path.start.startLoc];
        messagePathParts.push({ variableName, loc });
      }
      if (typeof path.end === "object" && !globalVars.includes(path.end.variableName)) {
        const [variableName, loc] = [path.end.variableName, path.end.startLoc];
        messagePathParts.push({ variableName, loc });
      }
    }
    return messagePathParts;
  }).find(({ variableName }) => !tryToSetDefaultGlobalVar(variableName, setGlobalVariables));
}

function getExamplePrimitive(primitiveType: PrimitiveType) {
  switch (primitiveType) {
    case "string":
      return '""';
    case "bool":
      return "true";
    case "float32":
    case "float64":
    case "uint8":
    case "uint16":
    case "uint32":
    case "uint64":
    case "int8":
    case "int16":
    case "int32":
    case "int64":
      return "0";
  }
}

const NUMERIC_PRIMITIVE_TYPES: ReadonlySet<string> = new Set([
  "float32",
  "float64",
  "int8",
  "uint8",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
]);

const COMPOUND_SYNTAX_CHARS: ReadonlySet<string> = new Set([" ", "\t", "(", ")", "+", "*", "%"]);

function isCompoundSyntaxAt(input: string, idx: number): boolean {
  const ch = input[idx]!;
  return COMPOUND_SYNTAX_CHARS.has(ch) || (ch === "." && input[idx + 1] === "@");
}

function skipInputQuote(input: string, start: number, quote: '"' | "'"): number {
  let idx = start + 1;
  while (idx < input.length) {
    if (quote === '"' && input[idx] === "\\") {
      idx += 2;
      continue;
    }
    if (input[idx] === quote) {
      return idx + 1;
    }
    idx += 1;
  }
  return idx;
}

function hasUnquotedCompoundSyntax(input: string): boolean {
  let idx = 0;
  while (idx < input.length) {
    const ch = input[idx]!;
    if (ch === '"' || ch === "'") {
      idx = skipInputQuote(input, idx, ch);
      continue;
    }
    if (isCompoundSyntaxAt(input, idx)) {
      return true;
    }
    idx += 1;
  }
  return false;
}

type SlicePart = Extract<MessagePathPart, { type: "slice" }>;

function sameSliceBound(a: SlicePart["start"], b: SlicePart["end"]): boolean {
  if (typeof a === "object" && typeof b === "object") {
    return a.variableName === b.variableName;
  }
  return a === b;
}

function hasUnfilteredMultiSlice(rosPath: MessagePath): boolean {
  const parts = rosPath.messagePath;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (
      part.type === "slice" &&
      !sameSliceBound(part.start, part.end) &&
      parts[i + 1]?.type !== "filter"
    ) {
      return true;
    }
  }
  return false;
}

function isNumericPrimitiveItem(item: MessagePathStructureItem | undefined): boolean {
  return item?.structureType === "primitive" && NUMERIC_PRIMITIVE_TYPES.has(item.primitiveType);
}

function isNumericMathTarget(item: MessagePathStructureItem | undefined): boolean {
  if (!item) {
    return false;
  }
  if (item.structureType === "primitive") {
    return NUMERIC_PRIMITIVE_TYPES.has(item.primitiveType);
  }
  if (item.structureType === "message") {
    const keys = Object.keys(item.nextByName);
    return (
      keys.length === 2 &&
      isNumericPrimitiveItem(item.nextByName.sec) &&
      isNumericPrimitiveItem(item.nextByName.nsec)
    );
  }
  return false;
}

function isValidMathLeaf(
  rosPath: MessagePath,
  topicsByName: ReadonlyMap<string, Topic>,
  structures: Record<string, MessagePathStructureItemMessage>,
  globalVariables: GlobalVariables,
  setGlobalVariables: (arg0: GlobalVariables) => void,
): boolean {
  if (hasUnfilteredMultiSlice(rosPath)) {
    return false;
  }
  if (getFirstInvalidVariableFromRosPath(rosPath, globalVariables, setGlobalVariables)) {
    return false;
  }
  const leafTopic = topicsByName.get(rosPath.topicName);
  if (!leafTopic) {
    return false;
  }
  if (leafTopic.schemaName == undefined) {
    return true;
  }
  const rootStructure = structures[leafTopic.schemaName];
  if (!rootStructure) {
    return false;
  }
  const traversal = traverseStructure(rootStructure, rosPath.messagePath);
  return traversal.valid && isNumericMathTarget(traversal.structureItem);
}

function validateCompoundExpression(
  expression: MessagePathExpression,
  topicsByName: ReadonlyMap<string, Topic>,
  structures: Record<string, MessagePathStructureItemMessage>,
  globalVariables: GlobalVariables,
  setGlobalVariables: (arg0: GlobalVariables) => void,
  validTypes: readonly string[] | undefined,
): boolean {
  if (expression.topicName == undefined) {
    return false;
  }
  if (
    validTypes != undefined &&
    !validTypes.includes("primitive") &&
    !validTypes.some((t) => NUMERIC_PRIMITIVE_TYPES.has(t))
  ) {
    return false;
  }

  const stack: ExpressionNode[] = [expression.ast];
  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case "path":
        if (
          !isValidMathLeaf(node.path, topicsByName, structures, globalVariables, setGlobalVariables)
        ) {
          return false;
        }
        break;
      case "literal":
        break;
      case "unary":
        stack.push(node.operand);
        break;
      case "binary":
        stack.push(node.right, node.left);
        break;
      case "call":
        for (const arg of node.args) {
          stack.push(arg);
        }
        break;
    }
  }
  return true;
}

/**
 * To show an input field with an autocomplete so the user can enter message paths, use:
 *
 *  <MessagePathInput path={this.state.path} onChange={path => this.setState({ path })} />
 *
 * To limit the autocomplete items to only certain types of values, you can use
 *
 *  <MessagePathInput types={["message", "array", "primitives"]} />
 *
 * Or use actual ROS primitive types:
 *
 *  <MessagePathInput types={["uint16", "float64"]} />
 *
 * If you are rendering many input fields, you might want to use `<MessagePathInput index={5}>`,
 * which gets passed down to `<MessagePathInput onChange>` as the second parameter, so you can
 * avoid creating anonymous functions on every render (which will prevent the component from
 * rendering unnecessarily).
 */
export default React.memo<MessagePathInputBaseProps>(function MessagePathInput(
  props: MessagePathInputBaseProps,
) {
  const { globalVariables, setGlobalVariables } = useGlobalVariables();
  const { datatypes, topics } = PanelAPI.useDataSourceInfo();

  const {
    supportsMathModifiers,
    path,
    prioritizedDatatype,
    validTypes,
    placeholder,
    noMultiSlices,
    inputStyle,
    disableAutocomplete = false,
    variant = "standard",
  } = props;
  const { classes } = useStyles();

  const structures = useMemo(() => messagePathStructures(datatypes), [datatypes]);

  const structureItemsByPath = useStructuredItemsByPath({
    noMultiSlices,
    validTypes,
  });

  const onChangeProp = props.onChange;
  const propsIndex = props.index;

  const onChange = useCallback(
    (event: React.SyntheticEvent, rawValue: string) => {
      // When typing a "{" character, also  insert a "}", so you get an
      // autocomplete window immediately for selecting a filter name.
      let value = rawValue;
      if ((event.nativeEvent as InputEvent).data === "{") {
        const target = event.target as HTMLInputElement;
        const newCursorPosition = target.selectionEnd ?? 0;
        value = `${value.slice(0, newCursorPosition)}}${value.slice(newCursorPosition)}`;
        setImmediate(() => {
          target.setSelectionRange(newCursorPosition, newCursorPosition);
        });
      }

      onChangeProp(value, propsIndex);
    },
    [onChangeProp, propsIndex],
  );

  const onSelect = useCallback(
    (
      rawValue: string,
      autocomplete: IAutocomplete,
      autocompleteType: ("topicName" | "messagePath" | "globalVariables") | undefined,
      autocompleteRange: { start: number; end: number },
    ) => {
      const completeStart = path.slice(0, autocompleteRange.start);
      const completeEnd = path.slice(autocompleteRange.end);

      // Check if accepting this completion would result in a path to a non-complex field.
      const completedPath = completeStart + rawValue + completeEnd;
      const completedField = structureItemsByPath.get(completedPath);
      const isSimpleField = completedField?.structureType === "primitive";

      // If we're dealing with a topic name, and we cannot validly end in a message type,
      // add a "." so the user can keep typing to autocomplete the message path.
      const messageIsValidType = validTypes == undefined || validTypes.includes("message");
      const keepGoingAfterTopicName =
        autocompleteType === "topicName" && !messageIsValidType && !isSimpleField;
      const value = keepGoingAfterTopicName ? rawValue + "." : rawValue;

      onChangeProp(completeStart + value + completeEnd);

      // We want to continue typing if we're dealing with a topic name,
      // or if we just autocompleted something with a filter (because we might want to
      // edit that filter), or if the autocomplete already has a filter (because we might
      // have just autocompleted a name inside that filter).
      if (keepGoingAfterTopicName || value.includes("{") || path.includes("{")) {
        const newCursorPosition = autocompleteRange.start + value.length;
        setImmediate(() => {
          autocomplete.setSelectionRange(newCursorPosition, newCursorPosition);
        });
      } else {
        autocomplete.blur();
      }
    },
    [path, structureItemsByPath, validTypes, onChangeProp],
  );

  const expressionResult = useMemo(
    () => (path.length > 0 ? tryParseMessagePathExpression(path) : undefined),
    [path],
  );

  const legacyScalarModifier = useMemo(
    () =>
      expressionResult?.ok === true
        ? extractLegacyScalarModifier(expressionResult.value)
        : undefined,
    [expressionResult],
  );

  const isCompoundInput = useMemo(() => {
    if (!expressionResult) {
      return false;
    }
    if (expressionResult.ok) {
      return (
        expressionResult.value.ast.type !== "path" &&
        expressionResult.value.ast.type !== "literal" &&
        legacyScalarModifier == undefined
      );
    }
    return hasUnquotedCompoundSyntax(path);
  }, [expressionResult, legacyScalarModifier, path]);

  const rosPath = useMemo(() => {
    if (isCompoundInput || path.length === 0) {
      return undefined;
    }
    if (legacyScalarModifier != undefined) {
      return legacyScalarModifier.path as MessagePath;
    }
    if (expressionResult?.ok === true && expressionResult.value.ast.type === "path") {
      return expressionResult.value.ast.path;
    }
    return parseMessagePath(path);
  }, [expressionResult, isCompoundInput, legacyScalarModifier, path]);

  const topicsByName = useMemo(() => {
    const map = new Map(topics.map((topic) => [topic.name, topic]));
    return map;
  }, [topics]);

  const topic = useMemo(() => {
    if (!rosPath) {
      return undefined;
    }

    const { topicName } = rosPath;
    const result = topicsByName.get(topicName);
    return result;
  }, [rosPath, topicsByName]);

  const structureTraversalResult = useMemo((): StructureTraversalResult | undefined => {
    if (!topic || !rosPath?.messagePath) {
      return undefined;
    }
    if (topic.schemaName == undefined) {
      return {
        valid: true,
        msgPathPart: undefined,
        structureItem: {
          structureType: "message",
          nextByName: {},
          datatype: "",
        },
      };
    }

    return traverseStructure(structures[topic.schemaName], rosPath.messagePath);
  }, [structures, rosPath?.messagePath, topic]);

  const invalidGlobalVariablesVariable = useMemo(() => {
    if (!rosPath) {
      return undefined;
    }
    return getFirstInvalidVariableFromRosPath(rosPath, globalVariables, setGlobalVariables);
  }, [globalVariables, rosPath, setGlobalVariables]);

  const topicNamesAutocompleteItems = useMemo(
    () => topics.map(({ name }) => quoteTopicNameIfNeeded(name)),
    [topics],
  );

  const topicNamesAndFieldsAutocompleteItems = useMemo(() => {
    const topicCount = topicNamesAutocompleteItems.length;
    const structureCount = structureItemsByPath.size;
    const result = new Array(topicCount + structureCount);

    for (let i = 0; i < topicCount; i++) {
      result[i] = topicNamesAutocompleteItems[i];
    }

    let index = topicCount;
    for (const key of structureItemsByPath.keys()) {
      result[index++] = key;
    }
    return result;
  }, [structureItemsByPath, topicNamesAutocompleteItems]);

  const autocompleteType = useMemo(() => {
    if (isCompoundInput) {
      return undefined;
    }
    if (!rosPath) {
      return "topicName";
    } else if (!topic) {
      return "topicName";
    } else if (
      structureTraversalResult?.valid !== true ||
      !validTerminatingStructureItem(structureTraversalResult.structureItem, validTypes)
    ) {
      return "messagePath";
    }

    if (invalidGlobalVariablesVariable) {
      return "globalVariables";
    }

    return undefined;
  }, [
    invalidGlobalVariablesVariable,
    isCompoundInput,
    structureTraversalResult,
    validTypes,
    rosPath,
    topic,
  ]);

  const { autocompleteItems, autocompleteFilterText, autocompleteRange } = useMemo(() => {
    if (disableAutocomplete) {
      return {
        autocompleteItems: [],
        autocompleteFilterText: "",
        autocompleteRange: { start: 0, end: Infinity },
      };
    } else if (autocompleteType === "topicName") {
      // If the path is empty, return topic names only to show the full list of topics. Otherwise,
      // use the full set of topic names and field paths to autocomplete
      return {
        autocompleteItems: path
          ? topicNamesAndFieldsAutocompleteItems
          : topicNamesAutocompleteItems,
        autocompleteFilterText: path,
        autocompleteRange: { start: 0, end: Infinity },
      };
    } else if (autocompleteType === "messagePath" && topic && rosPath) {
      if (
        structureTraversalResult &&
        !structureTraversalResult.valid &&
        structureTraversalResult.msgPathPart?.type === "filter" &&
        structureTraversalResult.structureItem?.structureType === "message"
      ) {
        const { msgPathPart } = structureTraversalResult;

        const items: string[] = [];

        // Provide filter suggestions for primitive values, since they're the only kinds of values
        // that can be filtered on.
        for (const name of Object.keys(structureTraversalResult.structureItem.nextByName)) {
          const item = structureTraversalResult.structureItem.nextByName[name];
          if (item?.structureType === "primitive") {
            for (const operator of ["==", "!=", ">", ">=", "<", "<="]) {
              items.push(`${name}${operator}${getExamplePrimitive(item.primitiveType)}`);
            }
          }
        }

        const filterText = msgPathPart.path.join(".");

        return {
          autocompleteItems: items,
          autocompleteFilterText: filterText,
          autocompleteRange: {
            start: msgPathPart.nameLoc,
            end: msgPathPart.nameLoc + filterText.length,
          },
        };
      } else {
        // Exclude any initial filters ("/topic{foo=='bar'}") from the range that will be replaced
        // when the user chooses a new message path.
        const initialFilterLength =
          rosPath.messagePath[0]?.type === "filter" ? rosPath.messagePath[0].repr.length + 2 : 0;

        const structure = topic.schemaName != undefined ? structures[topic.schemaName] : undefined;

        return {
          autocompleteItems:
            structure == undefined
              ? []
              : filterMap(
                  messagePathsForStructure(structure, {
                    validTypes,
                    noMultiSlices,
                    messagePath: rosPath.messagePath,
                  }),
                  (item) => item.path,
                ),

          autocompleteRange: {
            start: rosPath.topicNameRepr.length + initialFilterLength,
            end: Infinity,
          },
          // Filter out filters (hah!) in a pretty crude way, so autocomplete still works
          // when already having specified a filter and you want to see what other object
          // names you can complete it with. Kind of an edge case, and this doesn't work
          // ideally (because it will remove your existing filter if you actually select
          // the autocomplete item), but it's easy to do for now, and nice to have.
          autocompleteFilterText: path
            .substring(rosPath.topicNameRepr.length)
            .replace(/\{[^}]*\}/g, ""),
        };
      }
    } else if (invalidGlobalVariablesVariable) {
      return {
        autocompleteItems: Object.keys(globalVariables).map((key) => `$${key}`),
        autocompleteRange: {
          start: invalidGlobalVariablesVariable.loc,
          end:
            invalidGlobalVariablesVariable.loc +
            invalidGlobalVariablesVariable.variableName.length +
            1,
        },
        autocompleteFilterText: invalidGlobalVariablesVariable.variableName,
      };
    }

    return {
      autocompleteItems: [],
      autocompleteFilterText: "",
      autocompleteRange: { start: 0, end: Infinity },
    };
  }, [
    disableAutocomplete,
    autocompleteType,
    topic,
    rosPath,
    invalidGlobalVariablesVariable,
    path,
    topicNamesAndFieldsAutocompleteItems,
    topicNamesAutocompleteItems,
    structureTraversalResult,
    structures,
    validTypes,
    noMultiSlices,
    globalVariables,
  ]);

  const orderedAutocompleteItems = useMemo(() => {
    if (prioritizedDatatype == undefined) {
      return autocompleteItems;
    }

    const result = _.partition(
      autocompleteItems,
      (item: string) => topicsByName.get(item)?.schemaName === prioritizedDatatype,
    ).flat();

    return result;
  }, [autocompleteItems, prioritizedDatatype, topicsByName]);

  const usesUnsupportedTimeSeriesModifier =
    supportsMathModifiers !== true &&
    expressionResult?.ok === true &&
    expressionResult.value.timeSeriesModifier != undefined;

  const isValidCompound = useMemo(() => {
    if (!isCompoundInput) {
      return true;
    }
    if (expressionResult?.ok !== true || usesUnsupportedTimeSeriesModifier) {
      return false;
    }
    return validateCompoundExpression(
      expressionResult.value,
      topicsByName,
      structures,
      globalVariables,
      setGlobalVariables,
      validTypes,
    );
  }, [
    expressionResult,
    globalVariables,
    isCompoundInput,
    setGlobalVariables,
    structures,
    topicsByName,
    usesUnsupportedTimeSeriesModifier,
    validTypes,
  ]);

  const isNumericReferenceLine = useMemo(() => {
    if (supportsMathModifiers !== true) {
      return false;
    }
    const trimmed = path.trim();
    return trimmed.length > 0 && Number.isFinite(Number(trimmed));
  }, [path, supportsMathModifiers]);

  const hasPathError = isCompoundInput
    ? !isValidCompound
    : usesUnsupportedTimeSeriesModifier ||
      (autocompleteType != undefined && !disableAutocomplete && path.length > 0);
  const hasError = !isNumericReferenceLine && hasPathError;

  return (
    <Autocomplete
      data-testid="MessagePathInput"
      className={classes.root}
      variant={variant}
      items={orderedAutocompleteItems}
      disabled={props.disabled}
      readOnly={props.readOnly}
      filterText={autocompleteFilterText}
      value={path}
      onChange={onChange}
      onSelect={(value, autocomplete) => {
        onSelect(value, autocomplete, autocompleteType, autocompleteRange);
      }}
      hasError={hasError}
      placeholder={
        placeholder != undefined && placeholder !== "" ? placeholder : "/some/topic.msgs[0].field"
      }
      inputStyle={inputStyle} // Disable autoselect since people often construct complex queries, and it's very annoying
      // to have the entire input selected whenever you want to make a change to a part it.
      disableAutoSelect
    />
  );
});
