// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Checks that the AI agent docs (AGENTS.md, .github/agents, .github/skills, ...) stay consistent
// with the repository. Pure functions; `lint-ai-docs.ts` wires them to the file system.

import path from "path";

export type AiDoc = { path: string; content: string };

export type AiDocsInput = {
  docs: readonly AiDoc[];
  /** Directory names under `.github/skills/`. */
  skillNames: readonly string[];
  /** File stems of `.github/agents/*.agent.md`. */
  agentNames: readonly string[];
  /** True when a repo-relative path exists (or is an intentionally gitignored location). */
  pathExists: (repoPath: string) => boolean;
};

export const CATALOG_PATH = "docs/ai-agents/README.md";
export const AGENTS_MD_PATH = "AGENTS.md";

const SKILL_NAME = /^[a-z0-9-]{1,64}$/;
const MAX_DESCRIPTION = 1024;
const REPO_PATH =
  /`((?:packages|desktop|web|benchmark|e2e|ci|docs|\.github)\/[^`\s:]+?)(?::\d+(?:-\d+)?)?`/g;
const RELATIVE_LINK = /\]\((\.{1,2}\/[^)#\s]+)(?:#[^)]*)?\)/g;

/** Top-level scalar keys of a YAML frontmatter block (enough for name/description/flags). */
export function parseFrontmatter(content: string): Record<string, string> | undefined {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(content);
  if (match == undefined) {
    return undefined;
  }
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const field = /^([\w-]+):\s*(.*)$/.exec(line);
    if (field == undefined) {
      continue;
    }
    let value = field[2]!.trim();
    if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    fields[field[1]!] = value;
  }
  return fields;
}

function checkFrontmatter(doc: AiDoc, expectedName: string, kind: "skill" | "agent"): string[] {
  const fields = parseFrontmatter(doc.content);
  if (fields == undefined) {
    return [`${doc.path}: missing YAML frontmatter`];
  }
  const problems: string[] = [];
  const name = fields.name;
  if (kind === "skill" && name == undefined) {
    problems.push(`${doc.path}: missing \`name\``);
  }
  if (name != undefined && name !== expectedName) {
    problems.push(`${doc.path}: \`name: ${name}\` must equal "${expectedName}"`);
  }
  if (kind === "skill" && !SKILL_NAME.test(expectedName)) {
    problems.push(`${doc.path}: skill names may only use lowercase letters, digits and hyphens`);
  }
  const description = fields.description;
  if (description == undefined || description === "") {
    problems.push(`${doc.path}: missing \`description\``);
  } else if (description.length > MAX_DESCRIPTION) {
    problems.push(
      `${doc.path}: description is ${description.length} characters (max ${MAX_DESCRIPTION})`,
    );
  }
  if (kind === "skill" && expectedName.startsWith("lb-")) {
    if (fields["disable-model-invocation"] !== "true") {
      problems.push(`${doc.path}: workflow skills (lb-*) need \`disable-model-invocation: true\``);
    }
  }
  return problems;
}

function checkPaths(doc: AiDoc, pathExists: AiDocsInput["pathExists"]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [, raw] of doc.content.matchAll(REPO_PATH)) {
    const repoPath = raw!.replace(/[/.,;]+$/, "");
    if (/[*<>{}$]/.test(repoPath) || seen.has(repoPath)) {
      continue;
    }
    seen.add(repoPath);
    if (!pathExists(repoPath)) {
      problems.push(`${doc.path}: path does not exist: ${repoPath}`);
    }
  }
  for (const [, link] of doc.content.matchAll(RELATIVE_LINK)) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(doc.path), link!));
    if (!pathExists(target)) {
      problems.push(`${doc.path}: broken link: ${link}`);
    }
  }
  return problems;
}

function mentions(content: string, name: string): boolean {
  return content.includes(`\`${name}\``) || content.includes(`\`/${name}\``);
}

/** Skill names in the last column of the "Subsystem Map" table in AGENTS.md. */
export function subsystemMapSkills(agentsMd: string): string[] {
  const section = /## Subsystem Map\n([\s\S]*?)(?:\n## |$)/.exec(agentsMd)?.[1] ?? "";
  const names: string[] = [];
  for (const line of section.split("\n")) {
    const cells = line.split("|").filter((cell) => cell.trim() !== "");
    const last = cells.at(-1);
    if (cells.length < 2 || last == undefined || /^\s*-+\s*$/.test(last)) {
      continue;
    }
    for (const [, name] of last.matchAll(/`([a-z0-9-]+)`/g)) {
      names.push(name!);
    }
  }
  return names;
}

export function lintAiDocs(input: AiDocsInput): string[] {
  const problems: string[] = [];
  const byPath = new Map(input.docs.map((doc) => [doc.path, doc]));

  for (const doc of input.docs) {
    const skill = /^\.github\/skills\/([^/]+)\/SKILL\.md$/.exec(doc.path);
    const agent = /^\.github\/agents\/([^/]+)\.agent\.md$/.exec(doc.path);
    if (skill != undefined) {
      problems.push(...checkFrontmatter(doc, skill[1]!, "skill"));
    } else if (agent != undefined) {
      problems.push(...checkFrontmatter(doc, agent[1]!, "agent"));
    }
    problems.push(...checkPaths(doc, input.pathExists));
  }

  const catalog = byPath.get(CATALOG_PATH)?.content;
  if (catalog == undefined) {
    problems.push(`${CATALOG_PATH}: missing`);
  } else {
    for (const name of [...input.skillNames, ...input.agentNames]) {
      if (!mentions(catalog, name)) {
        problems.push(`${CATALOG_PATH}: \`${name}\` is not listed in the catalog`);
      }
    }
  }

  const agentsMd = byPath.get(AGENTS_MD_PATH)?.content;
  if (agentsMd != undefined) {
    const known = new Set([...input.skillNames, ...input.agentNames]);
    for (const name of subsystemMapSkills(agentsMd)) {
      if (!known.has(name)) {
        problems.push(`${AGENTS_MD_PATH}: subsystem map references unknown skill \`${name}\``);
      }
    }
  }
  return problems;
}
