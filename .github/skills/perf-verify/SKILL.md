---
name: perf-verify
description: "Measure whether a change made Lichtblick faster or slower: run the same benchmark scenario on the base commit and on the working tree (interleaved, 6+ runs each) and compare KPIs (FPS, long tasks, CPU, memory, startup, render cost) with exact median confidence intervals. Use after changing players, IterablePlayer sources/caches, MessagePipeline, PanelExtensionAdapter, ThreeDeeRender, Plot, workers or other hot paths, for perf: PRs, or when asked whether a change regresses performance."
---

# Perf Verify

Turns "this should be faster" into evidence for the PR template's **Performance Evidence** section.
It runs real builds through the benchmark harness (`benchmark/README.md`) and compares base vs head
with `yarn test:e2e:benchmark:compare`. It takes roughly 15–30 minutes, so **tell the user the plan
and get a go-ahead before starting**.

## 1. Choose scenarios and platform

| Change touches | Scenario(s) (`benchmark/src/scenarios/registry.ts`) |
| --- | --- |
| Plot, MessagePipeline, PanelExtensionAdapter | `sinewave` |
| ThreeDeeRender point clouds, GPU buffers | `pointcloud` |
| Transforms, TransformTree | `transform`, `transformpreloading` |
| Players, IterablePlayer sources, caches, workers, MCAP, `HydratedSourcePool` | `mcap-multi-ingest` |

Default to **web** (headless Chromium, steadier numbers, no Electron build). Add Electron when the
change is desktop-specific or touches process/IPC behavior. Web 3D scenarios render with
SwiftShader at a few FPS: compare them only against each other, never against Electron.

## 2. Prepare base and head

```sh
BASE=$(git merge-base origin/develop HEAD)
git worktree add ../lichtblick-perf-base "$BASE"      # once; reuse for later comparisons
(cd ../lichtblick-perf-base && yarn install && yarn benchmark:build:prod)
yarn benchmark:build:prod                              # head = current working tree
```

For Electron use `yarn benchmark:desktop:build:prod` in both trees. Make sure the head build
includes all uncommitted changes you want to measure.

## 3. Run interleaved

Both trees write to their own `benchmark/.artifacts/`, which also holds generated MCAP fixtures,
so move only the result files out after each batch. Alternate base and head to spread
machine drift (thermal, background load) over both arms:

```sh
OUT=/tmp/perf-verify; mkdir -p $OUT/base $OUT/head
run() { # $1 = tree, $2 = arm
  (cd "$1" && BENCHMARK_SCREENSHOTS=0 yarn test:e2e:benchmark:web scenarios -g "<scenarioId>" --repeat-each=3 \
    && mv benchmark/.artifacts/*.benchmark-result.v1.json "$OUT/$2/")
}
run ../lichtblick-perf-base base; run . head; run ../lichtblick-perf-base base; run . head
```

- `-g` is a regex on the test title `should run the <scenarioId> <pipeline>-pipeline scenario…`,
  so `-g transform` also matches `transformpreloading`; use `-g "the transform synthetic"`.
- **Six or more runs per arm** are needed: below that no exact 95 % CI of the median exists and the
  verdict is `inconclusive`.
- `BENCHMARK_SCREENSHOTS=0` keeps screenshot work out of the numbers.
- Close other heavy apps; don't run two benchmarks at once. Before running, move any older
  `*.benchmark-result.v1.json` out of `benchmark/.artifacts/` so batches don't mix.

## 4. Compare

```sh
yarn test:e2e:benchmark:compare /tmp/perf-verify/base /tmp/perf-verify/head
```

Prints one row per scenario × platform × KPI: base and head median with exact CI95, Δ %, and a
verdict (`benchmark/e2e/result/compareRuns.ts`):

| Verdict | Meaning |
| --- | --- |
| `better` / `worse` | The two medians' 95 % CIs do not overlap (conservative). |
| `within noise` | They overlap. Not a regression and not an improvement. |
| `inconclusive` | An arm has fewer than 6 runs. Run more; do not report a direction. |

Also check the health lines: any unhealthy run (crash, pool invariant broken, dropped telemetry)
invalidates the comparison until explained.

## 5. Report

- Paste the table (or its relevant rows) into the PR's **Performance Evidence** section with the
  machine (CPU, OS) and platform.
- Report only `better` / `worse` as changes. "Within noise" is a valid, useful result.
- For a `worse` verdict or unexplained numbers, hand the two directories to `@lb-benchmark-analyst`
  (`analyze /tmp/perf-verify/head against /tmp/perf-verify/base`) to connect the metric to code.
- Clean up: `git worktree remove ../lichtblick-perf-base` when no further comparisons are planned.
