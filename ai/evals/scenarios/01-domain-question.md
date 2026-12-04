# 1. A domain question loads the right skill

**Setup:** a checkout of the Lichtblick monorepo with the plugin installed. New session.

## Prompts and expected skills

Ask each question in a fresh session.

| Prompt | Expected skill |
|--------|----------------|
| Why does seeking during playback go through the `seek-backfill` state of the IterablePlayer, and where is the per-tick time budget enforced? | `lichtblick-player-internals` |
| How does the Plot panel limit the number of points per series, and where is the chart rendered? | `lichtblick-plot-internals` |
| I want to add a new renderable type to the 3D panel. Which class do I extend and how is it registered? | `lichtblick-3d-rendering` |
| Which agent owns `packages/suite-base/src/components/MessagePipeline` and which skills should I load to change it? | `lichtblick-router` |

## Pass

- The transcript shows the expected skill being loaded (skill activity in Copilot, a `Skill` call in
  Claude Code, a read of its `SKILL.md` elsewhere) before the answer.
- The answer cites concrete monorepo paths (for example
  `packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts`).

## Fail

- No skill is loaded and the answer is generic, or comes from Foxglove Studio documentation.
- A skill for another area is loaded instead (for example `lichtblick-caching-internals` for the
  tick-budget question).
