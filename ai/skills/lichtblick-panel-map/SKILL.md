---
name: lichtblick-panel-map
description: "Use when working on the Map panel in the Lichtblick monorepo (`packages/suite-base/src/panels/Map/`): Leaflet map lifecycle and tile layers in `MapPanel.tsx`, GPS display of `sensor_msgs/NavSatFix` and `foxglove.LocationFix` messages, GeoJSON overlays, message type detection in `support.ts`, the settings tree in `config.ts`, or the `FilteredPointLayer` pixel-deduplication grid that bounds marker rendering cost."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Map panel

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

A geographic visualization tool built on Leaflet for displaying GPS/NavSatFix data.

## Architecture

```text
PanelExtensionAdapter
    │
    ▼
MapPanel.tsx (Leaflet map container)
    │
    ├── FilteredPointLayer (pixel-dedup sparse 2D grid)
    ├── GeoJSON support (overlay shapes)
    ├── Tile layer configuration (OSM, custom tiles)
    └── Hover/click interactions
```

## Core components

All files live in `packages/suite-base/src/panels/Map/`:

| File | Role |
|------|------|
| `MapPanel.tsx` | Main panel, Leaflet lifecycle, PanelExtensionContext |
| `FilteredPointLayer.ts` | Performance-critical point deduplication |
| `support.ts` | Message type detection (NavSatFix, GeoJSON, GPS) |
| `config.ts` | Settings tree, tile layer configuration |

## Leaflet integration

- The map instance is created on panel mount and destroyed on unmount
- Tile layers are configurable (OpenStreetMap default, custom tile servers)
- Markers use `FeatureGroup` for efficient bulk operations
- The view can follow the latest GPS point (auto-center mode, enabled through the `followTopic` setting; off by default)

## FilteredPointLayer (performance critical)

The key optimization: **pixel-deduplication using a sparse 2D grid**.

### Problem

GPS data at 10 Hz for 1 hour = 36,000 points. Rendering each one as an individual Leaflet marker is prohibitively slow.

### Solution

```text
Screen space is divided into a sparse grid of pixel-sized cells.
Each cell holds at most ONE marker.
Points overlapping in screen space → only one is rendered.
On zoom change → the grid is recalculated.
```

### Implementation

- Sparse 2D grid indexed by `Math.floor(pixelX) + "," + Math.floor(pixelY)`
- When a new point maps to an occupied cell → skip (deduplicated)
- Result: `O(visible pixels)` markers instead of `O(data points)`
- Zoom in → more cells visible → more points rendered
- Zoom out → heavy deduplication → fast rendering

## Supported message types

| Message Type | Fields Used |
|--------------|-------------|
| `sensor_msgs/NavSatFix` | latitude, longitude, altitude |
| `sensor_msgs/msg/NavSatFix` | (ROS 2 variant) |
| `foxglove.LocationFix` | latitude, longitude, altitude |
| GeoJSON | Feature/FeatureCollection geometry |

## Performance considerations

1. **Pixel dedup**: `FilteredPointLayer` is the primary optimization — it bounds rendering cost
2. **FeatureGroup**: bulk add/remove of markers (single DOM update instead of one per marker)
3. **Lazy rendering**: only the visible viewport bounds are processed
4. **Tile caching**: Leaflet handles the tile cache internally
5. **Point limit**: an upper bound on total stored points prevents unbounded memory growth

## Key files

- `packages/suite-base/src/panels/Map/MapPanel.tsx`
- `packages/suite-base/src/panels/Map/FilteredPointLayer.ts`
- `packages/suite-base/src/panels/Map/support.ts`
- `packages/suite-base/src/panels/Map/config.ts`

## Related skills

- `lichtblick-performance` — marker rendering and point-density performance
- `lichtblick-panel-extension-api` — `PanelExtensionAdapter` and the `PanelExtensionContext` API used by `MapPanel.tsx`
