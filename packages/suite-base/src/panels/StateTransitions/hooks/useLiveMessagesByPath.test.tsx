/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { renderHook } from "@testing-library/react";
import { PropsWithChildren } from "react";

import * as fixture from "@lichtblick/suite-base/components/MessagePathSyntax/fixture";
import MockMessagePipelineProvider from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import { MessageEvent, Topic } from "@lichtblick/suite-base/players/types";
import MockCurrentLayoutProvider from "@lichtblick/suite-base/providers/CurrentLayoutProvider/MockCurrentLayoutProvider";

import useLiveMessagesByPath from "./useLiveMessagesByPath";
import { StateTransitionPath } from "../types";

const TOPIC = "/some/topic";
const topics: Topic[] = [{ name: TOPIC, schemaName: "some/datatype" }];

const receivePath: StateTransitionPath = {
  value: `${TOPIC}.index`,
  timestampMethod: "receiveTime",
};
const headerPath: StateTransitionPath = {
  value: `${TOPIC}.index`,
  timestampMethod: "headerStamp",
};

type Stamp = { sec: number; nsec: number };

// Message `index` is received at second `index`; the header stamp is optional.
function buildMessage(index: number, headerStamp?: Stamp): MessageEvent {
  return {
    topic: TOPIC,
    receiveTime: { sec: index, nsec: 0 },
    message: headerStamp ? { index, header: { stamp: headerStamp } } : { index },
    schemaName: "some/datatype",
    sizeInBytes: 0,
  };
}

function buildMessages(count: number, start = 0): MessageEvent[] {
  return Array.from({ length: count }, (_, i) => buildMessage(start + i));
}

type Props = { paths: StateTransitionPath[]; xAxisRange?: number };

function setup(initialMessages: MessageEvent[] = []) {
  let messages = initialMessages;
  const wrapper = ({ children }: PropsWithChildren) => (
    <MockCurrentLayoutProvider>
      <MockMessagePipelineProvider
        topics={topics}
        datatypes={fixture.datatypes}
        messages={messages}
      >
        {children}
      </MockMessagePipelineProvider>
    </MockCurrentLayoutProvider>
  );
  return {
    wrapper,
    setMessages: (newMessages: MessageEvent[]) => {
      messages = newMessages;
    },
  };
}

function indexes(result: { current: ReturnType<typeof useLiveMessagesByPath> }, path: string) {
  return result.current[path]?.map(
    ({ messageEvent }) => (messageEvent.message as { index: number }).index,
  );
}

describe("useLiveMessagesByPath", () => {
  it("keeps the messages inside the range and the last one before it", () => {
    const { wrapper } = setup(buildMessages(20));

    const { result } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      {
        wrapper,
        initialProps: { paths: [receivePath], xAxisRange: 5 },
      },
    );

    expect(indexes(result, receivePath.value)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });

  it("trims history built up over several batches", () => {
    const { wrapper, setMessages } = setup(buildMessages(10));
    const initialProps: Props = { paths: [receivePath], xAxisRange: 5 };
    const { result, rerender } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      { wrapper, initialProps },
    );

    setMessages(buildMessages(10, 10));
    rerender(initialProps);

    expect(indexes(result, receivePath.value)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });

  it("keeps everything below the cap when there is no range", () => {
    const { wrapper } = setup(buildMessages(20));

    const { result } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      {
        wrapper,
        initialProps: { paths: [receivePath] },
      },
    );

    expect(result.current[receivePath.value]).toHaveLength(20);
  });

  it("trims what it already holds when the range is set later", () => {
    const { wrapper } = setup(buildMessages(20));
    const initialProps: Props = { paths: [receivePath] };
    const { result, rerender } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      { wrapper, initialProps },
    );

    rerender({ paths: [receivePath], xAxisRange: 5 });

    expect(indexes(result, receivePath.value)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });

  it("measures the range in header stamps for a headerStamp path", () => {
    // Header stamps are 2 s behind the receive time. The window [14, 19] holds stamps 14..17.
    const messages = Array.from({ length: 20 }, (_, i) => buildMessage(i, { sec: i - 2, nsec: 0 }));
    const { wrapper } = setup(messages);

    const { result } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      {
        wrapper,
        initialProps: { paths: [headerPath], xAxisRange: 5 },
      },
    );

    // Stamp 14 is message 16; message 15 is the one before it.
    expect(indexes(result, headerPath.value)).toEqual([15, 16, 17, 18, 19]);
  });

  it("keeps what each timestamp method still shows when paths of a topic differ", () => {
    // Receive times 100..103 are all in the window [98, 103]; header stamps 0, 1, 100, 101 are not.
    const stamps = [0, 1, 100, 101];
    const messages = stamps.map((sec, i) => buildMessage(100 + i, { sec, nsec: 0 }));
    const { wrapper } = setup(messages);

    const { result } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      {
        wrapper,
        initialProps: { paths: [receivePath, headerPath], xAxisRange: 5 },
      },
    );

    expect(indexes(result, receivePath.value)).toEqual([100, 101, 102, 103]);
  });

  it("falls back to the receive time when a headerStamp path has no header", () => {
    const { wrapper } = setup(buildMessages(20));

    const { result } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      {
        wrapper,
        initialProps: { paths: [headerPath], xAxisRange: 5 },
      },
    );

    expect(indexes(result, headerPath.value)).toEqual([13, 14, 15, 16, 17, 18, 19]);
  });

  it("returns no messages for no paths", () => {
    const { wrapper } = setup(buildMessages(3));

    const { result } = renderHook(
      (props: Props) => useLiveMessagesByPath(props.paths, props.xAxisRange),
      {
        wrapper,
        initialProps: { paths: [], xAxisRange: 5 },
      },
    );

    expect(result.current).toEqual({});
  });
});
