---
name: "panel-map"
description: "Map panel knowledge: Leaflet lifecycle inside a PanelExtensionAdapter panel, NavSatFix/LocationFix/GeoJSON topics, tile layers (OSM, satellite, custom URL), follow-topic centering, hover/click seek, and the FilteredPointLayer pixel-dedup grid that bounds marker cost. Use when debugging or changing GPS/geographic display, map settings, tile layers or map rendering performance, or when editing packages/suite-base/src/panels/Map/**."
---

# Panel Map Skill

A geographic visualization panel built on Leaflet for displaying GPS (NavSatFix/LocationFix) and
GeoJSON data. Registered as `panelType: "map"`.

## Architecture

```
index.tsx  Panel(MapPanelAdapter) → PanelExtensionAdapter (highestSupportedConfigVersion 1)
    ▼
initPanel.tsx  sets default Leaflet marker icons, createSyncRoot(<MapPanel context={context}/>)
    ▼
MapPanel.tsx  (Leaflet map + PanelExtensionContext)
    ├── context.subscribe(...)                       → current-frame messages (preload: false)
    ├── context.unstable_subscribeMessageRange(...)  → all messages for the full range
    ├── per-topic LayerGroup[ allFrames FeatureGroup, currentFrame FeatureGroup ]
    │     ├── FilteredPointLayer (pixel-dedup NavSatFix markers)
    │     └── geoJSON(...) layers (GeoJSON messages)
    ├── tile layers: OSM "map", Esri "satellite", "custom" URL
    └── hover → context.setPreviewTime, click → context.seekPlayback
```

## Structure

| File | Role |
|------|------|
| `index.tsx` | `Panel` wrapper around `PanelExtensionAdapter`, `panelType = "map"` |
| `initPanel.tsx` | Leaflet default icon setup, mounts `MapPanel` in a `CaptureErrorBoundary` |
| `MapPanel.tsx` | Leaflet lifecycle, subscriptions, layers, centering, settings handling |
| `FilteredPointLayer.ts` | Performance-critical point deduplication + hover/click handlers |
| `support.ts` | Schema detection (`isSupportedSchema`, `isGeoJSONMessage`, `isValidMapMessage`), `hasFix`, `parseGeoJSON` |
| `config.ts` | `Config` type, `buildSettingsTree`, `validateCustomUrl` |
| `getAccuracy.ts` | NavSatFix covariance → ellipse radii/tilt for accuracy display |
| `types.ts` | `NavSatFixMsg`, `NavSatFixStatus`, `MapPanelMessage`, `FilteredPointLayerArgs` |
| `constants.ts` | `POINT_MARKER_RADIUS` (3) |

## Leaflet Integration

- `new LeafMap(container)` is created in a `useLayoutEffect` and `map.remove()`d on cleanup; the
  map gets an initial `setView` from `config.center`/`config.zoomLevel` (default zoom 10)
- The same effect registers `context.watch("topics" | "currentFrame" | "previewTime" |
  "colorScheme")` and `context.onRender`; `done()` is invoked in an effect after React commits
- Panel resize → `map.invalidateSize()` (via `useResizeDetector`)
- Map `move`/`zoom` events persist `center`/`zoomLevel` via `context.saveState`
- The map is wrapped in `ThemeProvider` driven by `renderState.colorScheme`

### Tile layers (`config.layer`)
| Value | Source |
|-------|--------|
| `map` (default) | OpenStreetMap tiles |
| `satellite` | Esri World Imagery |
| `custom` | `customTileUrl`; only `{x}`, `{y}`, `{z}` placeholders are valid (`validateCustomUrl`); `maxNativeZoom` selectable 18–24 |

All layers use `maxZoom: 24`; default `maxNativeZoom` is 18.

### Data flow and layers
- **All messages**: `unstable_subscribeMessageRange` per enabled topic; batches are filtered with
  `isValidMapMessage` and appended to `allMapMessages` (cleared when subscriptions change). Drawn
  into each topic's `allFrames` group with `lightColor(baseColor)` and pushed to the back.
- **Current frame**: `renderState.currentFrame` (only updated when non-empty) → `currentFrame`
  group, split by `hasFix` into fix (`baseColor`) and no-fix (`darkColor`) layers, both with
  `showAccuracy: true` (accuracy ellipses via `leaflet-ellipse`)
- **Preview marker**: the latest nav message at or before `previewTime` is drawn as a
  non-interactive `CircleMarker`
- Topic color: `config.topicColors[topic]` or the next `lineColors` entry (`util/plotColors`)
- **Centering**: without `followTopic`, center on the first nav message once; with
  `followTopic`, re-center on that topic's latest message (zoom reset only the first time)
- Empty state "Waiting for first GPS point..." until a center exists

## FilteredPointLayer (Performance Critical)

**Pixel-deduplication using a sparse 2D grid.**

### Problem
GPS at 10 Hz for 1 hour = 36,000 points. Rendering each as a Leaflet marker is prohibitively slow.

### Solution
```
Points outside the current bounds are skipped.
Each lat/lon is projected to container pixels (map.latLngToContainerPoint).
A sparse 2D grid of integer pixel cells holds at most ONE marker per cell.
Points mapping to an occupied cell are skipped.
```

### Implementation
- `sparse2d: (boolean | undefined)[][]` indexed `[Math.trunc(x)][Math.trunc(y)]`
- Result: `O(visible pixels)` markers instead of `O(data points)`
- Zoom in → more distinct pixels → more points; zoom out → heavy dedup → fast
- The layer is rebuilt when `filterBounds` change: map `move` events (which also fire on zoom)
  are throttled to 100 ms (`useDebouncedCallback` with `maxWait: 100`)
- Markers are `PointMarker` (`CircleMarker` + `messageEvent`); hover highlights with `hoverColor`
  and calls `onHover`, click calls `onClick`

## Supported Message Types (`support.ts`)

| Kind | Schema names | Fields used |
|------|--------------|-------------|
| NavSatFix | `sensor_msgs/NavSatFix`, `sensor_msgs/msg/NavSatFix`, `ros.sensor_msgs.NavSatFix` | latitude, longitude, altitude, status, position_covariance(_type) |
| LocationFix | `foxglove.LocationFix`, `foxglove_msgs/LocationFix`, `foxglove_msgs/msg/LocationFix`, `foxglove::LocationFix` | latitude, longitude, altitude, position_covariance(_type) (no `status`, so drawn as no-fix) |
| GeoJSON | `foxglove.GeoJSON`, `foxglove_msgs/GeoJSON`, `foxglove_msgs/msg/GeoJSON`, `foxglove::GeoJSON` | `geojson` string (Feature / FeatureCollection / geometry) |

- Topics are eligible if their schema, or any `convertibleTo` schema, is supported
- NavSatFix-like messages need finite latitude/longitude (`isValidMapMessage`)
- `parseGeoJSON` accepts a single object or array and extracts a non-standard
  `properties.style` (Leaflet `PathOptions`); a feature `properties.name` becomes a tooltip
- GeoJSON topics can't be selected as `followTopic`

## Config (`config.ts`)

`{ center?, customTileUrl, disabledTopics, followTopic, layer, topicColors, zoomLevel?,
maxNativeZoom? }`. The settings tree has a **General** node (tile layer, custom URL, max tile
level, follow topic) and a **Topics** node (enabled, Automatic/Custom coloring, color).

## Performance Notes

- `FilteredPointLayer` is the primary optimization — it bounds marker count by visible pixels and
  skips points outside the viewport bounds
- `FeatureGroup`/`LayerGroup` enable bulk add/remove per topic (`clearLayers()` then re-add)
- Bounds-driven re-filtering is throttled to 100 ms
- Leaflet handles tile caching internally
- Pitfall: `allMapMessages` is not capped — the full-range subscription accumulates every valid
  message for enabled topics in memory

## Key Files
- `packages/suite-base/src/panels/Map/MapPanel.tsx`
- `packages/suite-base/src/panels/Map/FilteredPointLayer.ts`
- `packages/suite-base/src/panels/Map/support.ts`
- `packages/suite-base/src/panels/Map/config.ts`
- `packages/suite-base/src/panels/Map/getAccuracy.ts`

## Skills Reference
- Panel API (`watch`, `onRender`, `unstable_subscribeMessageRange`): [panel-extension-api](../panel-extension-api/SKILL.md)
- Marker rendering and point-density performance: [performance](../performance/SKILL.md)
