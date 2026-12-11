---
name: lichtblick-panel-log
description: "Use when working on the Log panel in the Lichtblick monorepo (`packages/suite-base/src/panels/Log/`): react-window `VariableSizeList` virtualization in `LogList.tsx`, dynamic measured row heights and `resetAfterIndex`, autoscroll/tail behavior, log level filtering and text search in `filterMessages.ts`, or ROS 1/ROS 2/Foxglove log normalization in `conversion.tsx`. Covers `NormalizedLogMessage`, batched filtering and scroll performance."
license: MPL-2.0
compatibility: "Lichtblick monorepo checkout (github.com/lichtblick-suite/lichtblick) with Node.js 24+ and Yarn 4 via Corepack."
user-invocable: false
---

# Log panel

> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.

A high-performance log viewer with virtualized rendering and filtering.

## Architecture

```text
PanelExtensionAdapter
    │
    ▼
Log Panel (index.tsx)
    │
    ├── LogList.tsx (react-window VariableSizeList)
    │   ├── Dynamic row heights (measured per entry)
    │   └── Autoscroll behavior
    ├── filterMessages.ts (level + search filtering)
    └── conversion.tsx (normalize ROS1/ROS2/Foxglove log formats)
```

## Core components

All files live in `packages/suite-base/src/panels/Log/`:

| File | Role |
|------|------|
| `index.tsx` | Main panel, filter state, topic selection, settings |
| `LogList.tsx` | Virtualized list rendering (react-window `VariableSizeList`) with dynamic heights and autoscroll |
| `filterMessages.ts` | Log level filtering + text search |
| `conversion.tsx` | Normalizes the different log message formats (ROS1/ROS2/Foxglove) |

## Virtualized rendering (react-window)

```typescript
<VariableSizeList
  height={containerHeight}
  itemCount={filteredMessages.length}
  itemSize={getItemSize}  // Dynamic: returns cached height per row
  ref={listRef}
>
  {LogRow}
</VariableSizeList>
```

### Dynamic row heights

- Each log entry can have a different height (multi-line messages, stack traces)
- Heights are **measured after first render** and cached
- `resetAfterIndex()` is called when content changes (recalculates from that point)
- The cache is invalidated on resize or filter change

### Autoscroll (tail behavior)

- When the user is at the bottom → auto-scroll to new messages
- When the user scrolls up → autoscroll is disabled (reading history)
- The scroll-to-bottom button re-enables autoscroll

## Message normalization (`conversion.tsx`)

Different ROS/Foxglove log formats are unified into one common structure:

```typescript
interface NormalizedLogMessage {
  level: LogLevel;  // DEBUG, INFO, WARN, ERROR, FATAL
  message: string;
  name?: string;     // logger name
  timestamp: Time;
  file?: string;
  line?: number;
}
```

Supported input formats:

- `rosgraph_msgs/Log` (ROS 1)
- `rcl_interfaces/msg/Log` (ROS 2)
- `foxglove.Log`

## Filtering (`filterMessages.ts`)

```typescript
function filterMessages(
  messages: NormalizedLogMessage[],
  minLevel: LogLevel,
  searchTerm: string,
): NormalizedLogMessage[];
```

- **Level filter**: show only messages at or above the selected level
- **Text search**: case-insensitive substring match on the message text
- Filtering runs on every new batch — it must stay fast for 10k+ messages

## Performance considerations

1. **Virtualization**: only visible rows are rendered (react-window handles this)
2. **Height caching**: measured heights are cached to avoid layout thrashing
3. **Batch processing**: messages are accumulated and filtered in batches (250ms debounce)
4. **Autoscroll optimization**: `scrollToItem` is only called when actually at the bottom
5. **Filter efficiency**: simple string includes + level comparison (no regex by default)

## Key files

- `packages/suite-base/src/panels/Log/index.tsx`
- `packages/suite-base/src/panels/Log/LogList.tsx`
- `packages/suite-base/src/panels/Log/filterMessages.ts`
- `packages/suite-base/src/panels/Log/conversion.tsx`

## Related skills

- `lichtblick-performance` — virtualized list rendering and scroll performance
- `lichtblick-panel-extension-api` — `PanelExtensionAdapter` and the panel API that hosts the Log panel
