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
import { LivePlaybackControlsProps, LiveStatus } from "./types";

const selectPresence = (ctx: MessagePipelineContext) => ctx.playerState.presence;
const selectHasActiveData = (ctx: MessagePipelineContext) =>
  ctx.playerState.activeData != undefined;
// Before the first data arrives there is no activeData, which must not be shown as paused.
const selectIsPaused = (ctx: MessagePipelineContext) =>
  ctx.playerState.activeData?.isPlaying === false;

const INTERACTIVE_CONTROL_SELECTOR =
  "button, a[href], select, summary, [role='button'], [role='checkbox'], [role='switch'], [role='radio'], [role='menuitem'], [role='option'], [role='tab'], [role='slider']";

function isFromInteractiveControl(event: KeyboardEvent): boolean {
  const { target } = event;
  return target instanceof Element && target.closest(INTERACTIVE_CONTROL_SELECTOR) != undefined;
}

// Pausing is the user's choice, so it is shown even when the connection is lost.
function getLiveStatus({
  isPaused,
  presence,
}: {
  isPaused: boolean;
  presence: PlayerPresence;
}): LiveStatus {
  if (isPaused) {
    return "paused";
  }
  switch (presence) {
    case PlayerPresence.PRESENT:
      return "live";
    case PlayerPresence.INITIALIZING:
      return "connecting";
    case PlayerPresence.RECONNECTING:
      return "reconnecting";
    default:
      return "disconnected";
  }
}

export function LivePlaybackControls({
  play,
  pause,
}: LivePlaybackControlsProps): React.JSX.Element {
  const { t } = useTranslation("livePlaybackControls");
  const { classes, cx } = useStyles();
  const presence = useMessagePipeline(selectPresence);
  const hasActiveData = useMessagePipeline(selectHasActiveData);
  const isPaused = useMessagePipeline(selectIsPaused);
  const disabled = !hasActiveData || presence === PlayerPresence.ERROR;
  const status = getLiveStatus({ isPaused, presence });

  const togglePlayPause = useCallback(() => {
    if (disabled) {
      return;
    }
    if (isPaused) {
      play();
    } else {
      pause();
    }
  }, [disabled, isPaused, pause, play]);

  const keyDownHandlers = useMemo(
    () => ({
      " ": (event: KeyboardEvent) => {
        // Let Space activate the focused control instead of toggling the live data.
        if (isFromInteractiveControl(event)) {
          return false;
        }
        togglePlayPause();
        return true;
      },
    }),
    [togglePlayPause],
  );

  return (
    <div className={classes.root}>
      <KeyListener global keyDownHandlers={keyDownHandlers} />
      <div className={classes.side}>
        <span
          className={cx(classes.indicator, {
            [classes.indicatorPaused]: status === "paused",
            [classes.indicatorNotConnected]: status !== "paused" && status !== "live",
          })}
        />
        <Typography variant="caption" className={classes.label}>
          {t(status)}
        </Typography>
      </div>
      <HoverableIconButton
        disabled={disabled}
        size="small"
        title={isPaused ? t("resumeLiveData") : t("pauseLiveData")}
        onClick={togglePlayPause}
        icon={isPaused ? <Play20Regular /> : <Pause20Regular />}
        activeIcon={isPaused ? <Play20Filled /> : <Pause20Filled />}
        data-testid="live-play-button"
      />
      <div className={classes.side} />
    </div>
  );
}
