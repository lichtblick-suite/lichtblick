// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import ZoomOutMapIcon from "@mui/icons-material/ZoomOutMap";
import { alpha, Button, IconButton, TextField, Tooltip, Typography } from "@mui/material";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import Stack from "@lichtblick/suite-base/components/Stack";

import { useStyles } from "./SessionSettings.style";
import { TimelineZoomState } from "./hooks/useTimelineZoom";
import {
  CoverageSpan,
  NormalizedSourceFile,
  TimelineCoverage,
} from "./utils/computeTimelineCoverage";

const INDIVIDUAL_SEGMENT_THRESHOLD = 40;

type TimelineCoverageBarProps = {
  coverage: TimelineCoverage;
  filesInZoom: readonly NormalizedSourceFile[];
  selectedIds: ReadonlySet<string>;
  errorCountInZoom: number;
  zoom: TimelineZoomState;
};

function mergeSelectedSpans(
  filesInZoom: readonly NormalizedSourceFile[],
  selectedIds: ReadonlySet<string>,
): CoverageSpan[] {
  if (selectedIds.size === 0) {
    return [];
  }
  const selected: NormalizedSourceFile[] = [];
  for (const item of filesInZoom) {
    if (selectedIds.has(item.file.id)) {
      selected.push(item);
    }
  }
  selected.sort((a, b) => a.normStart - b.normStart);

  const spans: CoverageSpan[] = [];
  for (const item of selected) {
    const prev = spans.at(-1);
    if (!prev || item.normStart > prev.end + 0.0005) {
      spans.push({
        start: item.normStart,
        end: item.normEnd,
        fileCount: 1,
        label: `Selected: ${item.file.name}`,
      });
    } else {
      if (item.normEnd > prev.end) {
        prev.end = item.normEnd;
      }
      prev.fileCount += 1;
      prev.label = `${prev.fileCount} selected files`;
    }
  }
  return spans;
}

function renderMergedSpans(
  spans: readonly CoverageSpan[],
  className: string,
  minWidthPercent: number,
  keyPrefix: string,
  projectSpan: TimelineZoomState["projectSpan"],
  onSpanClick?: (span: CoverageSpan) => void,
): React.JSX.Element[] {
  const nodes: React.JSX.Element[] = [];
  for (const span of spans) {
    const projected = projectSpan(span.start, span.end);
    if (!projected) {
      continue;
    }
    const style = {
      left: `${projected.left}%`,
      width: `${Math.max(projected.width, minWidthPercent)}%`,
    };
    nodes.push(
      <Tooltip key={`${keyPrefix}-${span.start}-${span.end}`} title={span.label}>
        {onSpanClick ? (
          <button
            type="button"
            aria-label={span.label}
            className={className}
            style={{ ...style, border: "none", padding: 0 }}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onSpanClick(span);
            }}
          />
        ) : (
          <div className={className} style={style} />
        )}
      </Tooltip>,
    );
  }
  return nodes;
}

export function TimelineCoverageBar(props: Readonly<TimelineCoverageBarProps>): React.JSX.Element {
  const { coverage, filesInZoom, selectedIds, errorCountInZoom, zoom } = props;
  const { t } = useTranslation("appSettings");
  const { classes, cx, theme } = useStyles();

  const showIndividual = filesInZoom.length <= INDIVIDUAL_SEGMENT_THRESHOLD;
  const hasSelection = selectedIds.size > 0;
  const selectedMergedSpans = useMemo(
    () => (showIndividual ? [] : mergeSelectedSpans(filesInZoom, selectedIds)),
    [filesInZoom, selectedIds, showIndividual],
  );

  const visibleCoveredSpans = useMemo(() => {
    if (!zoom.isZoomed) {
      return coverage.coveredSpans;
    }
    const result: CoverageSpan[] = [];
    for (const span of coverage.coveredSpans) {
      if (span.end < zoom.zoomStart || span.start > zoom.zoomEnd) {
        continue;
      }
      let count = 0;
      for (const item of filesInZoom) {
        if (
          item.file.status !== "error" &&
          item.normEnd >= span.start &&
          item.normStart <= span.end
        ) {
          count += 1;
        }
      }
      result.push({
        ...span,
        fileCount: count,
        label: count === 1 ? "1 file in view" : `${count} contiguous files in view`,
      });
    }
    return result;
  }, [coverage.coveredSpans, filesInZoom, zoom.isZoomed, zoom.zoomEnd, zoom.zoomStart]);

  const summaryParts = [`${t("sessionTimelineCoverage")} · ${coverage.coveragePercent}%`];
  if (coverage.gapSpans.length > 0) {
    summaryParts.push(
      t(coverage.gapSpans.length === 1 ? "sessionGapOne" : "sessionGapMany", {
        count: coverage.gapSpans.length,
      }),
    );
  }
  if (coverage.overlapSpans.length > 0) {
    summaryParts.push(
      t(coverage.overlapSpans.length === 1 ? "sessionOverlapOne" : "sessionOverlapMany", {
        count: coverage.overlapSpans.length,
      }),
    );
  }
  if (errorCountInZoom > 0) {
    summaryParts.push(
      t(errorCountInZoom === 1 ? "sessionErrorOne" : "sessionErrorMany", {
        count: errorCountInZoom,
      }),
    );
  }

  return (
    <Stack gap={0.75} data-testid="session-timeline-coverage">
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        flexWrap="wrap"
        gap={1}
      >
        <Typography variant="caption" color="text.secondary" fontWeight={600}>
          {summaryParts.join(" · ")}
        </Typography>

        <Stack direction="row" alignItems="center" gap={0.75} flexWrap="wrap">
          <TextField
            size="small"
            className={classes.timeRangeInput}
            value={zoom.fromInput}
            slotProps={{ htmlInput: { "aria-label": t("sessionZoomStart") } }}
            onChange={(e) => {
              zoom.setFromInput(e.target.value);
            }}
            onBlur={zoom.applyTimeInputs}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                zoom.applyTimeInputs();
              }
            }}
          />
          <Typography variant="caption" color="text.secondary">
            →
          </Typography>
          <TextField
            size="small"
            className={classes.timeRangeInput}
            value={zoom.toInput}
            slotProps={{ htmlInput: { "aria-label": t("sessionZoomEnd") } }}
            onChange={(e) => {
              zoom.setToInput(e.target.value);
            }}
            onBlur={zoom.applyTimeInputs}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                zoom.applyTimeInputs();
              }
            }}
          />
          <Tooltip title={t("sessionZoomIn")}>
            <IconButton
              size="small"
              aria-label={t("sessionZoomIn")}
              onClick={() => {
                zoom.zoomByFactor(0.5);
              }}
            >
              <ZoomInIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("sessionZoomOut")}>
            <span>
              <IconButton
                size="small"
                aria-label={t("sessionZoomOut")}
                disabled={!zoom.isZoomed}
                onClick={() => {
                  zoom.zoomByFactor(2);
                }}
              >
                <ZoomOutIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          {zoom.isZoomed && (
            <Button
              size="small"
              variant="outlined"
              startIcon={<ZoomOutMapIcon fontSize="small" />}
              onClick={zoom.resetZoom}
            >
              {t("sessionResetZoom")}
            </Button>
          )}
        </Stack>
      </Stack>

      <div
        className={classes.timelineTrack}
        onPointerDown={zoom.handlePointerDown}
        onPointerMove={zoom.handlePointerMove}
        onPointerUp={zoom.handlePointerUp}
        onDoubleClick={zoom.resetZoom}
      >
        <div ref={zoom.timelineRef} className={classes.timelineTrackInner}>
          {coverage.gapSpans.map((span) => {
            const projected = zoom.projectSpan(span.start, span.end);
            if (!projected) {
              return undefined;
            }
            return (
              <Tooltip key={`gap-${span.start}-${span.end}`} title={span.label}>
                <div
                  className={classes.timelineSegmentGap}
                  style={{
                    left: `${projected.left}%`,
                    width: `${Math.max(projected.width, 0.8)}%`,
                  }}
                >
                  {projected.width >= 7 ? t("sessionNoData") : undefined}
                </div>
              </Tooltip>
            );
          })}

          {showIndividual ? (
            <>
              {filesInZoom.map((item) => {
                const projected = zoom.projectSpan(item.normStart, item.normEnd);
                if (!projected) {
                  return undefined;
                }
                const isSelected = selectedIds.has(item.file.id);
                const segClassName = cx(
                  classes.timelineSegment,
                  classes.timelineSegmentIndividual,
                  {
                    [classes.timelineSegmentError]: item.file.status === "error",
                    [classes.timelineSegmentSelected]: hasSelection && isSelected,
                    [classes.timelineSegmentDimmed]: hasSelection && !isSelected,
                  },
                );
                const segStyle = {
                  left: `${projected.left}%`,
                  width: `${Math.max(projected.width, 1.5)}%`,
                };
                const tooltipTitle = `${item.file.name} (${item.startLabel} → ${item.endLabel})`;
                return (
                  <Tooltip key={item.file.id} title={tooltipTitle}>
                    {hasSelection && isSelected ? (
                      <button
                        type="button"
                        aria-label={tooltipTitle}
                        className={segClassName}
                        style={{ ...segStyle, padding: 0 }}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
                          zoom.zoomToRange(item.normStart, item.normEnd);
                        }}
                      />
                    ) : (
                      <div className={segClassName} style={segStyle} />
                    )}
                  </Tooltip>
                );
              })}
              {renderMergedSpans(
                coverage.overlapSpans,
                classes.timelineSegmentOverlap,
                0.5,
                "ovl",
                zoom.projectSpan,
              )}
            </>
          ) : (
            <>
              {renderMergedSpans(
                visibleCoveredSpans,
                cx(classes.timelineSegment, { [classes.timelineSegmentDimmed]: hasSelection }),
                0.5,
                "cov",
                zoom.projectSpan,
              )}
              {selectedMergedSpans.length > 0 &&
                renderMergedSpans(
                  selectedMergedSpans,
                  cx(classes.timelineSegment, classes.timelineSegmentSelected),
                  0.6,
                  "sel",
                  zoom.projectSpan,
                  (span) => {
                    zoom.zoomToRange(span.start, span.end);
                  },
                )}
              {renderMergedSpans(
                coverage.overlapSpans,
                classes.timelineSegmentOverlap,
                0.5,
                "ovl",
                zoom.projectSpan,
              )}
              {renderMergedSpans(
                coverage.errorSpans,
                classes.timelineSegmentError,
                0.6,
                "err",
                zoom.projectSpan,
              )}
            </>
          )}

          {zoom.brushRange && (
            <div
              className={classes.brushSelection}
              style={{
                left: `${Math.min(zoom.brushRange[0], zoom.brushRange[1]) * 100}%`,
                width: `${Math.abs(zoom.brushRange[1] - zoom.brushRange[0]) * 100}%`,
              }}
            />
          )}
        </div>
      </div>

      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        flexWrap="wrap"
        gap={1}
      >
        <Stack direction="row" gap={1.5} alignItems="center" flexWrap="wrap">
          <Typography variant="caption" color="text.secondary">
            <span
              className={classes.legendDot}
              style={{ backgroundColor: theme.palette.primary.main }}
            />
            {showIndividual
              ? `${t("sessionIndividualFiles")} (${filesInZoom.length})`
              : `${t("sessionCovered")} (${filesInZoom.length})`}
          </Typography>
          {coverage.gapSpans.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              <span
                className={classes.legendDot}
                style={{
                  border: `1px dashed ${theme.palette.text.disabled}`,
                  backgroundImage: `repeating-linear-gradient(-45deg, transparent, transparent 2px, ${alpha(theme.palette.text.disabled, 0.35)} 2px, ${alpha(theme.palette.text.disabled, 0.35)} 4px)`,
                }}
              />
              {t("sessionNoDataGap")}
            </Typography>
          )}
          {coverage.overlapSpans.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              <span
                className={classes.legendDot}
                style={{ backgroundColor: theme.palette.warning.main }}
              />
              {t("sessionOverlap")}
            </Typography>
          )}
          {coverage.errorSpans.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              <span
                className={classes.legendDot}
                style={{ backgroundColor: theme.palette.error.main }}
              />
              {t("sessionError")}
            </Typography>
          )}
        </Stack>
        <Typography variant="caption" color="text.secondary">
          {t("sessionZoomHint")}
        </Typography>
      </Stack>
    </Stack>
  );
}
