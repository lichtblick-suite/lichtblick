// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import fs from "node:fs";
import path from "node:path";

import { ABSTRACT_TOOLS, AbstractTool } from "../config";
import { Frontmatter, FrontmatterError, parseFrontmatter, splitFrontmatter } from "./frontmatter";

export type Problem = { severity: "error" | "warning"; file: string; message: string };

export type Skill = {
  name: string;
  dir: string;
  frontmatter: Frontmatter;
  body: string;
  // Paths relative to `dir`, sorted, always including "SKILL.md".
  files: string[];
};

export const AGENT_ROLES = ["writer", "knowledge", "router"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export type RelatedSkill = { name: string; when: string };

export type Agent = {
  name: string;
  file: string;
  description: string;
  role: AgentRole;
  tools: AbstractTool[];
  owns: string[];
  skills: string[];
  relatedSkills: RelatedSkill[];
  body: string;
};

const AGENT_KEYS = ["name", "description", "role", "tools", "owns", "skills", "related-skills"];

export function listFiles(dir: string, base: string = dir): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(full, base));
    } else {
      files.push(path.relative(base, full).split(path.sep).join("/"));
    }
  }
  return files.sort();
}

function readFrontmatterFile(
  file: string,
  problems: Problem[],
): { frontmatter: Frontmatter; body: string } | undefined {
  try {
    const { raw, body } = splitFrontmatter(fs.readFileSync(file, "utf8"));
    return { frontmatter: parseFrontmatter(raw), body };
  } catch (error) {
    if (error instanceof FrontmatterError) {
      problems.push({ severity: "error", file, message: `frontmatter: ${error.message}` });
      return undefined;
    }
    throw error;
  }
}

export function loadSkills(skillsDir: string, problems: Problem[]): Skill[] {
  const skills: Skill[] = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    const dir = path.join(skillsDir, entry.name);
    const skillFile = path.join(dir, "SKILL.md");
    if (!fs.existsSync(skillFile)) {
      problems.push({ severity: "error", file: dir, message: "missing SKILL.md" });
      continue;
    }
    const parsed = readFrontmatterFile(skillFile, problems);
    if (parsed != undefined) {
      skills.push({ name: entry.name, dir, ...parsed, files: listFiles(dir) });
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

function stringList(value: unknown): string[] | undefined {
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value;
  }
  return undefined;
}

function isAbstractTool(tool: string): tool is AbstractTool {
  return (ABSTRACT_TOOLS as readonly string[]).includes(tool);
}

function isAgentRole(role: string): role is AgentRole {
  return (AGENT_ROLES as readonly string[]).includes(role);
}

export function loadAgents(agentsDir: string, problems: Problem[]): Agent[] {
  const agents: Agent[] = [];
  for (const fileName of fs.readdirSync(agentsDir).sort()) {
    if (!fileName.endsWith(".md")) {
      continue;
    }
    const file = path.join(agentsDir, fileName);
    const parsed = readFrontmatterFile(file, problems);
    if (parsed == undefined) {
      continue;
    }
    const { frontmatter: fm, body } = parsed;
    const errors: string[] = [];
    for (const key of Object.keys(fm)) {
      if (!AGENT_KEYS.includes(key)) {
        errors.push(`unknown key '${key}' (allowed: ${AGENT_KEYS.join(", ")})`);
      }
    }
    const name = fm.name;
    const description = fm.description;
    const role = fm.role;
    const tools = stringList(fm.tools);
    const owns = fm.owns == undefined ? [] : stringList(fm.owns);
    const skills = stringList(fm.skills);
    const related = fm["related-skills"];
    if (typeof name !== "string") {
      errors.push("'name' must be a string");
    }
    if (typeof description !== "string" || description.trim().length === 0) {
      errors.push("'description' must be a non-empty string");
    }
    if (typeof role !== "string" || !isAgentRole(role)) {
      errors.push(`'role' must be one of ${AGENT_ROLES.join(", ")}`);
    }
    if (tools == undefined || tools.length === 0 || !tools.every(isAbstractTool)) {
      errors.push(`'tools' must be a list of ${ABSTRACT_TOOLS.join(", ")}`);
    }
    if (owns == undefined) {
      errors.push("'owns' must be a list of glob patterns");
    }
    if (skills == undefined || skills.length === 0) {
      errors.push("'skills' must be a non-empty list of skill names");
    }
    const relatedIsMap =
      related != undefined &&
      typeof related === "object" &&
      !Array.isArray(related) &&
      Object.values(related).every((value) => typeof value === "string");
    if (related != undefined && !relatedIsMap) {
      errors.push("'related-skills' must map skill names to 'when to load' strings");
    }
    if (errors.length > 0) {
      problems.push(...errors.map((message) => ({ severity: "error" as const, file, message })));
      continue;
    }
    agents.push({
      name: name as string,
      file,
      description: description as string,
      role: role as AgentRole,
      tools: tools as AbstractTool[],
      owns: owns ?? [],
      skills: skills ?? [],
      relatedSkills: Object.entries((related ?? {}) as Record<string, string>).map(
        ([skill, when]) => ({ name: skill, when }),
      ),
      body: body.trim(),
    });
  }
  return agents;
}
