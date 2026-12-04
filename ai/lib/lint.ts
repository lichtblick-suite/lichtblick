// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import fs from "node:fs";
import path from "node:path";

import { OWNERSHIP_TABLE_MARKER, ROUTER_SKILL, SKILL_GUARD_LINE, SKILL_LICENSE } from "../config";
import { createOwnershipMatcher, isFileTypePattern } from "./glob";
import { Agent, Problem, Skill } from "./sources";

const SKILL_KEYS = [
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
  "user-invocable",
  "disable-model-invocation",
  "argument-hint",
];
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_COMPATIBILITY_LENGTH = 500;
const MAX_SKILL_LINES = 500;
const MAX_AGENT_DESCRIPTION_LENGTH = 600;

// `lichtblick-*` identifiers that are not skills.
const NON_SKILL_NAMES = new Set([
  "lichtblick-suite",
  "lichtblick-docs",
  "lichtblick-docs-mcp",
  "lichtblick-dev",
  "lichtblick-agent-plugins",
  // IndexedDB databases of the extension loaders.
  "lichtblick-extensions-local",
  "lichtblick-extensions-org",
]);
// Long playbooks that are read in full; every other SKILL.md should move detail to references/.
const LONG_SKILLS = new Set(["lichtblick-benchmark-analysis"]);

const FORBIDDEN_CONTENT: Array<[RegExp, string]> = [
  [/read_file\(/, "Copilot-specific read_file(...) call; name the skill or the file instead"],
  [
    /\.github\/(?:skills|agents|prompts|instructions)\b|copilot-instructions\.md/,
    "reference to the repository's AI configuration, which does not exist where the plugin is installed",
  ],
  [/\b[\w-]+\.(?:agent|prompt|instructions)\.md\b/, "reference to a Copilot-only file"],
  [/@lb-[a-z0-9-]+/, "Copilot mention syntax; use the plain agent name or a lichtblick-* skill"],
];

const LINK = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const SKILL_MENTION = /(?:`|(?:^|[^\w./-])\/)(lichtblick-[a-z0-9]+(?:-[a-z0-9]+)*)(?=`|[^\w-]|$)/gm;
const AGENT_MENTION = /\blb-[a-z0-9]+(?:-[a-z0-9]+)*\b(?![*-])/g;

function error(file: string, message: string): Problem {
  return { severity: "error", file, message };
}

function warning(file: string, message: string): Problem {
  return { severity: "warning", file, message };
}

// Returns the lines that are outside fenced code blocks, with their 1-based line numbers.
function proseLines(text: string): Array<{ line: string; number: number }> {
  const result: Array<{ line: string; number: number }> = [];
  let inFence = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (!inFence) {
      result.push({ line, number: index + 1 });
    }
  });
  return result;
}

function lintSkillFrontmatter(skill: Skill, file: string): Problem[] {
  const problems: Problem[] = [];
  const fm = skill.frontmatter;
  for (const key of Object.keys(fm)) {
    if (!SKILL_KEYS.includes(key)) {
      problems.push(error(file, `unknown frontmatter key '${key}'`));
    }
  }
  const { name, description, license, compatibility, metadata } = fm;
  if (typeof name !== "string") {
    problems.push(error(file, "'name' must be a string"));
  } else {
    if (name !== skill.name) {
      problems.push(error(file, `'name' (${name}) must equal the directory name (${skill.name})`));
    }
    if (!NAME_PATTERN.test(name) || name.length > MAX_NAME_LENGTH) {
      problems.push(error(file, `'name' must be kebab-case, at most ${MAX_NAME_LENGTH} chars`));
    }
    if (!name.startsWith("lichtblick-")) {
      problems.push(error(file, "'name' must start with 'lichtblick-'"));
    }
  }
  if (typeof description !== "string" || description.trim().length === 0) {
    problems.push(error(file, "'description' must be a non-empty string"));
  } else {
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      problems.push(error(file, `'description' exceeds ${MAX_DESCRIPTION_LENGTH} characters`));
    }
    if (!description.startsWith("Use when")) {
      problems.push(error(file, "'description' must start with 'Use when'"));
    }
    if (!description.includes("Lichtblick")) {
      problems.push(error(file, "'description' must scope the skill to Lichtblick"));
    }
    if (/[<>]/.test(description)) {
      problems.push(error(file, "'description' must not contain '<' or '>'"));
    }
  }
  if (license !== SKILL_LICENSE) {
    problems.push(error(file, `'license' must be ${SKILL_LICENSE}`));
  }
  if (typeof compatibility !== "string" || compatibility.length === 0) {
    problems.push(error(file, "'compatibility' must be a non-empty string"));
  } else if (compatibility.length > MAX_COMPATIBILITY_LENGTH) {
    problems.push(error(file, `'compatibility' exceeds ${MAX_COMPATIBILITY_LENGTH} characters`));
  }
  if (metadata != undefined && (typeof metadata !== "object" || Array.isArray(metadata))) {
    problems.push(error(file, "'metadata' must be a map of strings"));
  }
  for (const key of ["user-invocable", "disable-model-invocation"]) {
    if (fm[key] != undefined && typeof fm[key] !== "boolean") {
      problems.push(error(file, `'${key}' must be true or false`));
    }
  }
  for (const key of ["allowed-tools", "argument-hint"]) {
    if (fm[key] != undefined && typeof fm[key] !== "string") {
      problems.push(error(file, `'${key}' must be a string`));
    }
  }
  if (fm["user-invocable"] === false && fm["disable-model-invocation"] === true) {
    problems.push(error(file, "a skill that neither users nor models can invoke is useless"));
  }
  if (fm["disable-model-invocation"] === true && fm["argument-hint"] == undefined) {
    problems.push(warning(file, "user-invoked workflow skills should declare 'argument-hint'"));
  }
  return problems;
}

function lintSkillBody(skill: Skill, file: string): Problem[] {
  const problems: Problem[] = [];
  const nonEmpty = skill.body.split("\n").filter((line) => line.trim().length > 0);
  if (nonEmpty[0]?.startsWith("# ") !== true) {
    problems.push(error(file, "the body must start with an H1 title"));
  }
  if (nonEmpty[1] !== SKILL_GUARD_LINE) {
    problems.push(error(file, `the line after the H1 must be the guard line: ${SKILL_GUARD_LINE}`));
  }
  const h1Count = proseLines(skill.body).filter(({ line }) => line.startsWith("# ")).length;
  if (h1Count !== 1) {
    problems.push(error(file, `expected exactly one H1 heading, found ${h1Count}`));
  }
  const lineCount = skill.body.split("\n").length;
  if (lineCount > MAX_SKILL_LINES && !LONG_SKILLS.has(skill.name)) {
    problems.push(
      warning(file, `SKILL.md body has ${lineCount} lines; move detail to references/`),
    );
  }
  if (skill.name === ROUTER_SKILL && skill.body.split(OWNERSHIP_TABLE_MARKER).length !== 2) {
    problems.push(error(file, `the router skill must contain ${OWNERSHIP_TABLE_MARKER} once`));
  }
  return problems;
}

function lintSkillContent(
  skill: Skill,
  relativeFile: string,
  text: string,
  names: { skills: Set<string>; agents: Set<string> },
): Problem[] {
  const problems: Problem[] = [];
  const file = path.join(skill.dir, relativeFile);
  if (!text.endsWith("\n") || text.endsWith("\n\n")) {
    problems.push(error(file, "file must end with exactly one newline"));
  }
  text.split("\n").forEach((line, index) => {
    for (const [pattern, message] of FORBIDDEN_CONTENT) {
      if (pattern.test(line)) {
        problems.push(error(file, `line ${index + 1}: ${message}`));
      }
    }
  });
  for (const { line, number } of proseLines(text)) {
    for (const match of line.matchAll(LINK)) {
      const target = match[1]!;
      if (/^(?:https?:|mailto:|#)/.test(target)) {
        continue;
      }
      const resolved = path.resolve(path.dirname(file), target.split("#")[0]!);
      const relative = path.relative(skill.dir, resolved);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        problems.push(
          error(file, `line ${number}: link '${target}' leaves the skill; use an absolute URL`),
        );
      } else if (!fs.existsSync(resolved)) {
        problems.push(error(file, `line ${number}: link target '${target}' does not exist`));
      }
    }
  }
  for (const match of text.matchAll(SKILL_MENTION)) {
    const name = match[1]!;
    if (!names.skills.has(name) && !NON_SKILL_NAMES.has(name)) {
      problems.push(error(file, `mentions unknown skill '${name}'`));
    }
  }
  for (const match of text.replace(/lb-[a-z0-9-]*\*/g, "").matchAll(AGENT_MENTION)) {
    if (!names.agents.has(match[0])) {
      problems.push(error(file, `mentions unknown agent '${match[0]}'`));
    }
  }
  return problems;
}

export function lintSkills(skills: Skill[], agents: Agent[]): Problem[] {
  const problems: Problem[] = [];
  const names = {
    skills: new Set(skills.map((skill) => skill.name)),
    agents: new Set(agents.map((agent) => agent.name)),
  };
  for (const skill of skills) {
    const skillFile = path.join(skill.dir, "SKILL.md");
    problems.push(...lintSkillFrontmatter(skill, skillFile), ...lintSkillBody(skill, skillFile));
    for (const relativeFile of skill.files.filter((file) => file.endsWith(".md"))) {
      const text = fs.readFileSync(path.join(skill.dir, relativeFile), "utf8");
      problems.push(...lintSkillContent(skill, relativeFile, text, names));
    }
  }
  const router = skills.find((skill) => skill.name === ROUTER_SKILL);
  if (router == undefined) {
    problems.push(error(ROUTER_SKILL, "the router skill is missing"));
  } else {
    for (const agent of agents.filter((candidate) => candidate.role !== "router")) {
      if (!router.body.includes(`\`${agent.name}\``)) {
        problems.push(
          error(path.join(router.dir, "SKILL.md"), `routing rules never mention ${agent.name}`),
        );
      }
    }
  }
  const referenced = new Set(
    agents.flatMap((agent) => [...agent.skills, ...agent.relatedSkills.map((s) => s.name)]),
  );
  for (const skill of skills) {
    const isWorkflow = skill.frontmatter["disable-model-invocation"] === true;
    const mentioned = skills.some(
      (other) => other !== skill && other.body.includes(`\`${skill.name}\``),
    );
    if (!isWorkflow && !referenced.has(skill.name) && !mentioned) {
      problems.push(warning(skill.dir, "knowledge skill is not referenced by any agent or skill"));
    }
  }
  return problems;
}

function lintAgent(agent: Agent, skills: Map<string, Skill>): Problem[] {
  const problems: Problem[] = [];
  const file = agent.file;
  const base = path.basename(file, ".md");
  if (agent.name !== base) {
    problems.push(error(file, `'name' (${agent.name}) must equal the file name (${base})`));
  }
  if (!NAME_PATTERN.test(agent.name) || !agent.name.startsWith("lb-")) {
    problems.push(error(file, "'name' must be kebab-case and start with 'lb-'"));
  }
  if (agent.description.length > MAX_AGENT_DESCRIPTION_LENGTH) {
    problems.push(warning(file, `description exceeds ${MAX_AGENT_DESCRIPTION_LENGTH} characters`));
  }
  if (agent.body.length === 0) {
    problems.push(error(file, "the body must describe the agent persona"));
  }
  const canEdit = agent.tools.includes("edit");
  if (agent.role === "writer") {
    if (agent.owns.filter((glob) => !glob.startsWith("!")).length === 0) {
      problems.push(error(file, "writer agents must own at least one path"));
    }
    if (!canEdit) {
      problems.push(error(file, "writer agents need the 'edit' tool"));
    }
    if (!agent.skills.includes("lichtblick-conventions")) {
      problems.push(error(file, "writer agents must load lichtblick-conventions"));
    }
  } else {
    if (agent.owns.length > 0) {
      problems.push(error(file, `${agent.role} agents must not own paths`));
    }
    if (canEdit) {
      problems.push(error(file, `${agent.role} agents must not have the 'edit' tool`));
    }
  }
  if (agent.role === "router" && !agent.tools.includes("agent")) {
    problems.push(error(file, "router agents need the 'agent' tool"));
  }
  const seen = new Set<string>();
  for (const name of [...agent.skills, ...agent.relatedSkills.map((skill) => skill.name)]) {
    if (seen.has(name)) {
      problems.push(error(file, `skill '${name}' is listed twice`));
    }
    seen.add(name);
    if (!skills.has(name)) {
      problems.push(error(file, `unknown skill '${name}'`));
    }
  }
  for (const name of agent.skills) {
    if (skills.get(name)?.frontmatter["disable-model-invocation"] === true) {
      problems.push(error(file, `'${name}' is user-invoked only and cannot be preloaded`));
    }
  }
  return problems;
}

function lintOwnership(agents: Agent[], trackedFiles: string[]): Problem[] {
  const problems: Problem[] = [];
  const writers = agents.filter((agent) => agent.role === "writer");
  for (const agent of writers) {
    const matcher = createOwnershipMatcher(agent.owns);
    for (const { glob, regexp } of [...matcher.include, ...matcher.exclude]) {
      if (!trackedFiles.some((file) => regexp.test(file))) {
        problems.push(error(agent.file, `ownership pattern '${glob}' matches no tracked file`));
      }
    }
  }
  const directoryMatchers = writers.map((agent) => ({
    agent,
    matcher: createOwnershipMatcher(
      agent.owns.filter((glob) => glob.startsWith("!") || !isFileTypePattern(glob)),
    ),
  }));
  const overlaps = new Map<string, string[]>();
  for (const file of trackedFiles) {
    const owners = directoryMatchers
      .filter(({ agent, matcher }) => agent.owns.length > 0 && matcher.matches(file))
      .map(({ agent }) => agent.name);
    if (owners.length > 1) {
      const key = owners.join(" and ");
      overlaps.set(key, [...(overlaps.get(key) ?? []), file]);
    }
  }
  for (const [owners, files] of overlaps) {
    problems.push(
      error(
        "ai/agents",
        `${owners} both own ${files.length} file(s), e.g. ${files.slice(0, 3).join(", ")}`,
      ),
    );
  }
  return problems;
}

// Ownership patterns are checked against the tracked files when they are available.
export function lintAgents(
  agents: Agent[],
  skills: Skill[],
  trackedFiles: string[] | undefined,
): Problem[] {
  const problems: Problem[] = [];
  const skillsByName = new Map(skills.map((skill) => [skill.name, skill]));
  const names = new Set<string>();
  for (const agent of agents) {
    if (names.has(agent.name) || skillsByName.has(agent.name)) {
      problems.push(error(agent.file, `name '${agent.name}' is not unique`));
    }
    names.add(agent.name);
    problems.push(...lintAgent(agent, skillsByName));
  }
  if (agents.filter((agent) => agent.role === "router").length !== 1) {
    problems.push(error("ai/agents", "exactly one agent must have role 'router'"));
  }
  if (trackedFiles != undefined) {
    problems.push(...lintOwnership(agents, trackedFiles));
  }
  return problems;
}
