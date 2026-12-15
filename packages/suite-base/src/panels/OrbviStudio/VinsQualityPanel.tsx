// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Tooltip } from "@mui/material";
import { ReactElement } from "react";
import { makeStyles } from "tss-react/mui";

import { CalibrationMetric, VINS_DIRECTION_PAIRS, VinsQuality } from "./calibrationClient";
import { formatMetricValue } from "./calibrationGuidance";

const useStyles = makeStyles()({
  header: { flexWrap: "wrap" },
  tooltip: {
    backgroundColor: "#17201e",
    color: "#e5efec",
    border: "1px solid #47655e",
    padding: 12,
    fontSize: 12,
    maxWidth: "min(380px, 90vw)",
  },
  tooltipContent: {
    maxHeight: "85vh",
    overflow: "auto",
    scrollbarWidth: "none",
    "&::-webkit-scrollbar": { display: "none" },
    "& table": {
      width: "100%",
      color: "inherit",
      fontSize: "inherit",
      marginBlock: 6,
      fontVariantNumeric: "tabular-nums",
    },
    "& th": { color: "#56d7c6", textAlign: "left" },
    "& td, & th": { padding: "2px 4px" },
    "& td:not(:first-child)": { whiteSpace: "nowrap" },
  },
  table: {
    color: "var(--ink)",
    fontVariantNumeric: "tabular-nums",
    "& th": { position: "sticky", top: 0, background: "var(--panel)" },
    "& summary": { cursor: "pointer" },
    "& td:not(:first-child)": { whiteSpace: "nowrap", verticalAlign: "top" },
    "& small": { display: "block", color: "var(--muted)" },
  },
  detail: {
    display: "flex",
    flexWrap: "wrap",
    gap: 4,
    marginBlock: 4,
    alignItems: "center",
  },
  intrinsics: { fontSize: 12, cursor: "pointer", lineHeight: 1.7 },
});

const grades = {
  excellent: { text: "优秀", style: "pass" },
  pass: { text: "合格", style: "pass" },
  fail: { text: "不合格", style: "fail" },
  unknown: { text: "数据不足", style: "neutral" },
};

export function VinsQualityPanel({
  quality,
  metrics,
}: {
  quality: VinsQuality;
  metrics?: CalibrationMetric[];
}): ReactElement {
  const { classes, cx } = useStyles();
  const { items, failed_count: failedCount, blocked } = quality;
  const passed = items.filter((item) => item.grade === "excellent" || item.grade === "pass");
  const missing = items.length - failedCount - passed.length;
  const intrinsics = metrics?.filter((metric) => metric.name.endsWith("/estimated_intrinsics"));
  const verdict = blocked
    ? "不合格，请重新标定"
    : failedCount > 0
      ? "部分指标不合格"
      : missing > 0
        ? "数据不足"
        : items.every((item) => item.grade === "excellent")
          ? "优秀"
          : "合格";
  return (
    <>
      <div className={cx("calib-result-box__header", classes.header)}>
        <strong>
          质量评价 · {passed.length}/{items.length} 项达标
        </strong>
        <Tooltip
          arrow
          describeChild
          classes={{ tooltip: classes.tooltip }}
          title={
            <div className={classes.tooltipContent}>
              <strong>VINS 试行门限 · 每项取最大值</strong>
              <table>
                <thead>
                  <tr>
                    <th>指标</th>
                    <th>优秀</th>
                    <th>合格</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.key}>
                      <td>{item.label}</td>
                      <td>
                        ≤ {item.excellent} {item.unit}
                      </td>
                      <td>
                        ≤ {item.limit} {item.unit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              同一指标多路超限只计 1 项。超过 2 项不合格时，须重新标定后再导出配置或写入板端。
            </div>
          }
        >
          <button type="button" className="calib-mini-btn" aria-label="查看优秀和合格门限">
            试行门限 ⓘ
          </button>
        </Tooltip>
        <span
          className={`calib-pill calib-pill--${blocked ? "fail" : failedCount + missing > 0 ? "running" : "pass"}`}
        >
          {verdict}
        </span>
      </div>
      {failedCount > 0 && (
        <div
          className={blocked ? "calib-error" : "calib-fail-recovery"}
          role={blocked ? "alert" : "status"}
        >
          {failedCount} 项不合格，
          {blocked
            ? "已禁用配置导出和板端写入。请重新标定。"
            : "仍可导出配置和写入板端，建议先复核。"}
          {items
            .filter((item) => item.grade === "fail")
            .map((item) => (
              <div key={item.key}>
                {item.label}{" "}
                {item.samples
                  .filter((s) => s.grade === "fail")
                  .map((s) => `${s.source} ${s.value.toFixed(3)} ${item.unit}`)
                  .join("、")}
                （门限 ≤ {item.limit} {item.unit}）
              </div>
            ))}
        </div>
      )}
      <div className="calib-metrics__body">
        <table className={cx("calib-metrics__table", classes.table)} aria-label="VINS 质量指标">
          <thead>
            <tr>
              <th>指标</th>
              <th>最大值</th>
              <th>合格门限</th>
              <th>结论</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const worst = item.samples[0];
              const grade = grades[item.grade];
              return (
                <tr key={item.key}>
                  <td>
                    {item.samples.length > 1 ? (
                      <details>
                        <summary>{item.label}</summary>
                        {item.samples.map((sample) => (
                          <div key={sample.source} className={classes.detail}>
                            {sample.source} {sample.value.toFixed(3)} {item.unit}
                            <span
                              className={`calib-pill calib-pill--${grades[sample.grade].style}`}
                            >
                              {grades[sample.grade].text}
                            </span>
                          </div>
                        ))}
                      </details>
                    ) : (
                      item.label
                    )}
                  </td>
                  <td>
                    {worst != undefined ? `${worst.value.toFixed(3)} ${item.unit}` : "—"}
                    <small>{worst?.source}</small>
                  </td>
                  <td>
                    ≤ {item.limit} {item.unit}
                  </td>
                  <td>
                    <span className={`calib-pill calib-pill--${grade.style}`}>{grade.text}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {intrinsics != undefined && intrinsics.length > 0 && (
        <details className={classes.intrinsics}>
          <summary>相机内参（仅展示，不计入评价）</summary>
          {intrinsics.map((metric) => {
            const [, pair, side] = /^pair(\d+)\/(left|right)\//.exec(metric.name) ?? [];
            return (
              <div key={metric.name}>
                {VINS_DIRECTION_PAIRS[Number(pair)]?.label} {side === "left" ? "左目" : "右目"} ·{" "}
                {formatMetricValue(metric)}
              </div>
            );
          })}
        </details>
      )}
    </>
  );
}
