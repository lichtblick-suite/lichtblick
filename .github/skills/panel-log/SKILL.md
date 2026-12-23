---
name: "panel-log"
description: "Log panel knowledge: react-window v2 List virtualization with measured row heights, autoscroll/tail behavior, ROS 1/ROS 2/Foxglove log normalization, level/node-name/search-term filtering, settings tree and copy-to-clipboard. Use when debugging or changing log display, scrolling, filtering, supported log schemas or Log panel settings, or when editing packages/suite-base/src/panels/Log/**."
---

# Panel Log Skill

A high-performance log viewer with virtualized rendering and filtering. Registered with the legacy
`panelType: "RosOut"` for layout backwards compatibility.

## Architecture

```
Panel(LogPanel)                       index.tsx (panelType "RosOut")
    │  useMessagesByTopic({ topics: [topicToRender], historySize: 100000 })
    ▼
filterMessages(events, { minLogLevel, searchTerms, nameFilter })   filterMessages.ts
    ▼
normalizedLogMessage(schemaName, message)                          conversion.tsx
    ▼
LogList (AutoSizer + react-window List, measured heights, tail)    LogList.tsx
    └── LogMessage (level/stamp/name prefix, multi-line body)      LogMessage.tsx
```

## Structure

| File | Role |
|------|------|
| `index.tsx` | Main panel: topic selection, filter state, settings tree, copy-logs toolbar button |
| `LogList.tsx` | Virtualized list (react-window `List`), dynamic heights, autoscroll |
| `LogMessage.tsx` | Renders one entry; first line carries `[LEVEL] [stamp] [name]`, later lines indented |
| `filterMessages.ts` | Level + node-name + search-term filtering (on raw events) |
| `conversion.tsx` | Normalizes ROS 1/ROS 2/Foxglove log formats and levels |
| `settings.ts` | `buildSettingsTree` (topic, min level, per-node visibility, show/hide all) |
| `FilterTagInput.tsx` | Search-term tag input in the panel header |
| `formatMessages.ts` | Formats entries for the copy-to-clipboard action |
| `LevelToString.ts` | `LogLevel` → `"DEBUG"`…`"FATAL"` (`"?????"` for unknown) |
| `types.ts` | `Config`, `LogLevel`, ROS log message types, `NormalizedLogMessage` |
| `constants.tsx` | `DEFAULT_ROW_HEIGHT` (12) |

## Virtualized Rendering (`LogList.tsx`)

Uses **react-window v2** (`List`, `ListImperativeAPI`, `RowComponentProps`) inside
`react-virtualized-auto-sizer`'s `AutoSizer` — not the v1 `VariableSizeList` API:

```typescript
<List<ListItemData>
  listRef={listRef}
  rowProps={itemData}          // { items, setRowHeight, heightVersion, resizedWidth }
  rowHeight={getRowHeight}     // cached measured height ?? DEFAULT_ROW_HEIGHT
  rowCount={items.length}
  onScroll={onScroll}
  rowComponent={Row}
/>
```

### Dynamic Row Heights
- Entries differ in height (multi-line messages, stack traces)
- Each `Row` measures its `clientHeight` in an effect and calls `setRowHeight(index, height)`
- Heights are cached per index in a ref; a change bumps `heightVersion` (passed via `rowProps`)
  so the `List` re-queries `rowHeight`
- `resizedWidth` (from `useResizeDetector`, debounced) is also in `rowProps`, so rows re-measure
  when the container width changes

### Autoscroll (tail)
- `autoscrollToEnd` starts `true`; when on, new items trigger
  `scrollToRow({ index: last, align: "end" })`
- `onScroll` disables it when the user scrolls away from the end and re-enables it at the end
- A "Scroll to bottom" `Fab` appears while disabled and re-enables tailing

## Message Normalization (`conversion.tsx`)

```typescript
type NormalizedLogMessage = {
  stamp: Time;
  level: LogLevel;   // UNKNOWN=0, DEBUG=1, INFO=2, WARN=3, ERROR=4, FATAL=5
  message: string;   // from `msg` (ROS) or `message` (Foxglove)
  name?: string;     // logger / node name
  file?: string;
  line?: number;
};
```

| Schema | Stamp source | Level mapping |
|--------|--------------|---------------|
| `rosgraph_msgs/Log` (ROS 1) | `header.stamp` | `rosLevelToLogLevel` |
| `rcl_interfaces/msg/Log` (ROS 2) | `stamp` | `rosLevelToLogLevel` |
| `foxglove.Log`, `foxglove_msgs/Log`, `foxglove_msgs/msg/Log`, `foxglove::Log` | `timestamp` (bigint ns → `fromNanoSec`) | used as-is |

`rosLevelToLogLevel` accepts both ROS 1 bit values and ROS 2 values: `1|10`→DEBUG, `2|20`→INFO,
`4|30`→WARN, `8|40`→ERROR, `16|50`→FATAL, anything else → UNKNOWN.

Topic choices come from `SUPPORTED_DATATYPES` in `index.tsx` (also includes
`ros.rcl_interfaces.Log` and `ros.rosgraph_msgs.Log`). `topicToRender` defaults to the first
available log topic, else `"/rosout"`.

## Filtering (`filterMessages.ts`)

```typescript
function filterMessages(
  events: readonly LogMessageEvent[],
  filter: {
    minLogLevel: number;
    searchTerms: string[];
    nameFilter: Record<string, { visible?: boolean }>;
  },
): readonly LogMessageEvent[];
```

- Returns the input array unchanged when no filter is active (`minLogLevel <= 1`, no terms, no
  hidden names)
- **Level**: drops events whose normalized level is below `minLogLevel`
- **Name**: drops events whose `name` has `nameFilter[name].visible === false` (settings tree
  "Show all"/"Hide all" actions set every seen node name)
- **Search terms**: case-insensitive substring match against name **or** message; an event passes
  if **any** term matches (no regex)
- Filtering runs on raw events before normalization, inside `useMemo` in `index.tsx`

## Config

`Config = { searchTerms, minLogLevel, topicToRender?, nameFilter? }`; default
`{ searchTerms: [], minLogLevel: 1 }`.

## Performance Notes

- Only visible rows are rendered (react-window)
- Measured heights are cached per index; re-measure only on content/width changes
- `filterMessages` short-circuits when no filter is active; filtering and normalization are
  memoized on `messages` and filter config
- History is bounded by `historySize: 100000` in `useMessagesByTopic`
- Seen node names are accumulated in a ref-held `Set` to avoid recreating it per render

## Key Files
- `packages/suite-base/src/panels/Log/index.tsx`
- `packages/suite-base/src/panels/Log/LogList.tsx`
- `packages/suite-base/src/panels/Log/filterMessages.ts`
- `packages/suite-base/src/panels/Log/conversion.tsx`
- `packages/suite-base/src/panels/Log/settings.ts`
- Tests: `index.test.tsx`, `LogList.test.tsx`, `filterMessages.test.ts`, `formatMessages.test.ts`

## Skills Reference
- Virtualized list rendering and scroll performance: [performance](../performance/SKILL.md)
