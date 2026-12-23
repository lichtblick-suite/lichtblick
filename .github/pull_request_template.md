## User-Facing Changes

<!-- will be used as a changelog entry -->

## Description

<!-- link relevant GitHub issues -->
<!-- add `docs` label if this PR requires documentation updates -->
<!-- add relevant metric tracking for experimental / new features -->

## Performance Evidence

<!-- Required for `perf:` PRs and for changes to players/, MessagePipeline/, ThreeDeeRender/, Plot/ or workers; otherwise write "N/A". -->
<!-- Run the same scenario on the base commit and on this branch, 6+ runs each, and paste the output of -->
<!-- `yarn test:e2e:benchmark:compare <base> <head>` (see the perf-verify skill and benchmark/README.md). -->

| Scenario | Platform | KPI | Base | This PR | Runs (n) |
| -------- | -------- | --- | ---- | ------- | -------- |
|          |          |     |      |         |          |

## Checklist

- [ ] The web version was tested and it is running ok
- [ ] The desktop version was tested and it is running ok
- [ ] This change is covered by unit tests
- [ ] Files constants.ts, types.ts and *.style.ts have been checked and relevant code snippets have been relocated
