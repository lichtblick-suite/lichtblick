// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { PointerEvent, ReactElement, useState } from "react";

import { ImageSettingsButton } from "./ImageControls";
import {
  DeviceLayoutPreset,
  FourVlLayout,
  StudioTile,
  resizeColumns,
  resizeRows,
} from "./studioLayout";

const DASHBOARD_LABELS: Record<DeviceLayoutPreset, string> = {
  "4vl": "4VL",
  non4vl: "非 4VL",
  lite: "4V Lite",
};

function SplitHandle({
  label,
  vertical = false,
  position,
  onMove,
}: {
  label: string;
  vertical?: boolean;
  position: number;
  onMove: (delta: number) => void;
}): ReactElement {
  const [drag, setDrag] = useState<{ coordinate: number; size: number }>();
  const coordinate = (event: PointerEvent<HTMLDivElement>) =>
    vertical ? event.clientY : event.clientX;
  return (
    <div
      className={`studio-split studio-split--${vertical ? "row" : "column"}`}
      style={vertical ? { top: `${position}%` } : { left: `${position}%` }}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={Math.round(position)}
      aria-valuemin={10}
      aria-valuemax={90}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      onPointerDown={(event) => {
        const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
        const size = vertical ? bounds?.height : bounds?.width;
        if (size == undefined || size <= 0) {
          return;
        }
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ coordinate: coordinate(event), size });
      }}
      onPointerMove={(event) => {
        if (drag == undefined) {
          return;
        }
        const next = coordinate(event);
        onMove(((next - drag.coordinate) / drag.size) * 100);
        setDrag({ ...drag, coordinate: next });
      }}
      onPointerUp={() => {
        setDrag(undefined);
      }}
      onPointerCancel={() => {
        setDrag(undefined);
      }}
      onLostPointerCapture={() => {
        setDrag(undefined);
      }}
      onKeyDown={(event) => {
        const decrease = vertical ? "ArrowUp" : "ArrowLeft";
        const increase = vertical ? "ArrowDown" : "ArrowRight";
        if (event.key === decrease || event.key === increase) {
          event.preventDefault();
          onMove(event.key === decrease ? -2 : 2);
        }
      }}
    />
  );
}

export function FourVlDashboard({
  layout,
  onChange,
  onBack,
  renderTile,
  controls,
  preset = "4vl",
  onOpenCameraCalibration,
  onOpenVinsCalibration,
}: {
  preset?: DeviceLayoutPreset;
  controls: ReactElement;
  layout: FourVlLayout;
  onChange: (layout: FourVlLayout) => void;
  onBack: () => void;
  renderTile: (tile: StudioTile, index: number) => ReactElement;
  onOpenCameraCalibration?: () => void;
  onOpenVinsCalibration?: () => void;
}): ReactElement {
  const [showImageControls, setShowImageControls] = useState(false);
  const tile = (index: number) => {
    const config = layout.tiles[index]!;
    return (
      <section className="studio-dashboard__tile" key={index} aria-label={`视图 ${index + 1}`}>
        {renderTile(config, index)}
      </section>
    );
  };
  return (
    <div className="studio-dashboard">
      <header className="studio-dashboard__toolbar">
        <strong>{DASHBOARD_LABELS[preset]} · 多视图</strong>
        <span>拖动分隔线调整布局 · 设置自动保存</span>
        {preset === "4vl" && onOpenCameraCalibration != undefined ? (
          <button type="button" className="page-action" onClick={onOpenCameraCalibration}>
            相机标定
          </button>
        ) : undefined}
        {preset === "4vl" && onOpenVinsCalibration != undefined ? (
          <button type="button" className="page-action" onClick={onOpenVinsCalibration}>
            VINS 标定
          </button>
        ) : undefined}
        <button type="button" className="page-action" onClick={onBack}>
          返回设备信息
        </button>
        <ImageSettingsButton
          expanded={showImageControls}
          onToggle={() => {
            setShowImageControls((current) => !current);
          }}
        />
      </header>
      {showImageControls ? <div className="studio-dashboard__controls">{controls}</div> : undefined}
      <div
        className="studio-dashboard__columns"
        style={{
          gridTemplateColumns: layout.columns.map((width) => `${width}fr`).join(" "),
        }}
      >
        {layout.rows.map((rows, column) => {
          const tileOffset = layout.rows
            .slice(0, column)
            .reduce((sum, previousRows) => sum + previousRows.length, 0);
          return (
            <div
              className="studio-dashboard__column"
              key={column}
              style={{
                gridTemplateRows: rows.map((height) => `${height}fr`).join(" "),
              }}
            >
              {rows.map((_, row) => tile(tileOffset + row))}
              {rows.slice(0, -1).map((_, row) => (
                <SplitHandle
                  key={row}
                  label={`第 ${column + 1} 列第 ${row + 1} 条行分隔线`}
                  vertical
                  position={rows.slice(0, row + 1).reduce((sum, height) => sum + height, 0)}
                  onMove={(delta) => {
                    onChange({
                      ...layout,
                      rows: layout.rows.map((current, index) =>
                        index === column ? resizeRows(current, row, delta) : current,
                      ),
                    });
                  }}
                />
              ))}
            </div>
          );
        })}
        {layout.columns.slice(0, -1).map((_, index) => (
          <SplitHandle
            key={index}
            label={`第 ${index + 1} 条列分隔线`}
            position={layout.columns.slice(0, index + 1).reduce((sum, width) => sum + width, 0)}
            onMove={(delta) => {
              onChange({
                ...layout,
                columns: resizeColumns(layout.columns, index, delta),
              });
            }}
          />
        ))}
      </div>
    </div>
  );
}
