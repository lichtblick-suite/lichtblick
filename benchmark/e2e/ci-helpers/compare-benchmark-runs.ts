// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Usage: yarn test:e2e:benchmark:compare <base artifacts dir> <head artifacts dir>
// Prints a markdown A/B table of scenario KPIs (see `result/compareRuns.ts`).

import fs from "node:fs";
import path from "node:path";

import { compareRuns, formatComparisonMarkdown } from "../result/compareRuns";
import { RESULT_V1_SUFFIX } from "../result/constants";
import { withRunKpis } from "../result/kpis";
import type { PersistedResultV1, StoredResultV1 } from "../result/schemaV1";
import { parseArtifactJson } from "../shared/artifactJson";

function readResults(dir: string): PersistedResultV1[] {
  if (!fs.existsSync(dir)) {
    throw new Error(`Artifacts directory not found: ${dir}`);
  }
  const results: PersistedResultV1[] = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(RESULT_V1_SUFFIX)) {
      continue;
    }
    const parsed = parseArtifactJson<StoredResultV1>(
      file,
      fs.readFileSync(path.join(dir, file), "utf-8"),
    );
    if (parsed != undefined) {
      results.push(withRunKpis(parsed));
    }
  }
  return results;
}

function main(): void {
  const [baseDir, headDir] = process.argv.slice(2);
  if (baseDir == undefined || headDir == undefined) {
    process.stderr.write(
      "Usage: compare-benchmark-runs <base artifacts dir> <head artifacts dir>\n",
    );
    process.exitCode = 1;
    return;
  }
  const comparison = compareRuns(readResults(baseDir), readResults(headDir));
  process.stdout.write(formatComparisonMarkdown(comparison));
}

main();
