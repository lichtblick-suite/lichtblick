// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Pause20Filled, Pause20Regular, Play20Filled, Play20Regular } from "@fluentui/react-icons";
import { Typography } from "@mui/material";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import HoverableIconButton from "@lichtblick/suite-base/components/HoverableIconButton";
import KeyListener from "@lichtblick/suite-base/components/KeyListener";
import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";

import { useStyles } from "./LivePlaybackControls.style";
import { LivePlaybackControlsProps } from "./types";

const selectPresence = (ctx: MessagePipelineContext) => ctx.playerState.presence;

export function LivePlaybackControls({
  play,
  pause,
  isPlaying,
}: LivePlaybackControlsProps): React.JSX.Element {
  const { t } = useTranslation("livePlaybackControls");
  const { classes, cx } = useStyles();
  const presence = useMessagePipeline(selectPresence);

  const togglePlayPause = useCallback(() => {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  }, [isPlaying, pause, play]);

  const keyDownHandlers = useMemo(() => ({ " ": togglePlayPause }), [togglePlayPause]);

  return (
    <div className={classes.root}>
      <KeyListener global keyDownHandlers={keyDownHandlers} />
      <div className={classes.side}>
        <span className={cx(classes.indicator, { [classes.indicatorPaused]: !isPlaying })} />
        <Typography variant="caption" className={classes.label}>
          {isPlaying ? t("live") : t("paused")}
        </Typography>
      </div>
      <HoverableIconButton
        disabled={presence === PlayerPresence.ERROR}
        size="small"
        title={isPlaying ? t("pauseLiveData") : t("resumeLiveData")}
        onClick={togglePlayPause}
        icon={isPlaying ? <Pause20Regular /> : <Play20Regular />}
        activeIcon={isPlaying ? <Pause20Filled /> : <Play20Filled />}
        data-testid="live-play-button"
      />
      <div className={classes.side} />
    </div>
  );
}
