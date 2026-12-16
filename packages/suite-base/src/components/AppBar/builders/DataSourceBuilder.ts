// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MockMessagePipelineProps } from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";
import { BasicBuilder, defaults } from "@lichtblick/test-builders";

const DataSourceBuilder = {
  messagePipelineProps(props: Partial<MockMessagePipelineProps> = {}): MockMessagePipelineProps {
    return defaults<MockMessagePipelineProps>(props, {
      name: `${BasicBuilder.string()}.mcap`,
      presence: PlayerPresence.PRESENT,
    });
  },
};

export default DataSourceBuilder;
