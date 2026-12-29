// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Usage: yarn lint:ai-docs
// Fails when AI agent docs reference missing files, have invalid skill/agent frontmatter, or the
// catalog / AGENTS.md subsystem map is out of sync with .github/skills and .github/agents.

import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";

import { type AiDoc, lintAiDocs } from "./aiDocs";

const ROOT = path.resolve(__dirname, "..");

function listDocs(): AiDoc[] {
  const files = [
    "AGENTS.md",
    ".github/copilot-instructions.md",
    "docs/ai-agents/README.md",
    ...fs
      .readdirSync(path.join(ROOT, ".github/agents"))
      .filter((file) => file.endsWith(".md"))
      .map((file) => `.github/agents/${file}`),
    ...fs
      .readdirSync(path.join(ROOT, ".github/instructions"))
      .filter((file) => file.endsWith(".md"))
      .map((file) => `.github/instructions/${file}`),
    ...fs
      .readdirSync(path.join(ROOT, ".github/skills"))
      .map((dir) => `.github/skills/${dir}/SKILL.md`)
      .filter((file) => fs.existsSync(path.join(ROOT, file))),
  ];
  return files.map((file) => ({
    path: file,
    content: fs.readFileSync(path.join(ROOT, file), "utf8"),
  }));
}

function isGitIgnored(repoPath: string): boolean {
  // A trailing slash also matches directory patterns (e.g. `stories/mocks/`) for paths that
  // don't exist locally.
  return [repoPath, `${repoPath}/`].some(
    (candidate) =>
      spawnSync("git", ["check-ignore", "-q", "--no-index", candidate], { cwd: ROOT }).status === 0,
  );
}

function pathExists(repoPath: string): boolean {
  const absolute = path.join(ROOT, repoPath);
  if (fs.existsSync(absolute)) {
    return true;
  }
  // Allow extension-less references such as `util/CachedFilelike`.
  const dir = path.dirname(absolute);
  const base = path.basename(absolute);
  if (fs.existsSync(dir) && fs.readdirSync(dir).some((file) => file.startsWith(`${base}.`))) {
    return true;
  }
  return isGitIgnored(repoPath);
}

function main(): void {
  const problems = lintAiDocs({
    docs: listDocs(),
    skillNames: fs
      .readdirSync(path.join(ROOT, ".github/skills"))
      .filter((dir) => fs.existsSync(path.join(ROOT, ".github/skills", dir, "SKILL.md"))),
    agentNames: fs
      .readdirSync(path.join(ROOT, ".github/agents"))
      .filter((file) => file.endsWith(".agent.md"))
      .map((file) => file.replace(/\.agent\.md$/, "")),
    pathExists,
  });
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s) in AI agent docs.`);
    process.exitCode = 1;
  }
}

main();
