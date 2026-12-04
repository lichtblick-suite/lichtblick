// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import fs from "node:fs";
import path from "node:path";

import { DIST_REPO, MCP_SERVERS, PLUGIN, ROUTER_SKILL } from "../config";
import { Agent, Skill } from "./sources";

const TEMPLATE = path.join(__dirname, "..", "templates", "README.md");

// GitHub tables split cells on "|" even inside code spans.
function cell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

function title(skill: Skill): string {
  const heading = /^# (.+)$/m.exec(skill.body);
  return heading?.[1]?.trim() ?? skill.name;
}

function ownership(agent: Agent): string {
  if (agent.role === "knowledge") {
    return "advises only, never edits";
  }
  if (agent.role === "router") {
    return "routes to the owners";
  }
  const include = agent.owns.filter((glob) => !glob.startsWith("!")).map((glob) => `\`${glob}\``);
  const excluded = agent.owns.length - include.length;
  return excluded > 0 ? `${include.join(", ")} (with exclusions)` : include.join(", ");
}

export function renderReadme(input: { skills: Skill[]; agents: Agent[]; version: string }): string {
  const { skills, agents, version } = input;
  const workflows = skills.filter(
    (skill) => skill.frontmatter["disable-model-invocation"] === true,
  );
  const knowledge = skills.filter(
    (skill) => !workflows.includes(skill) && skill.name !== ROUTER_SKILL,
  );
  const docsServer = MCP_SERVERS["lichtblick-docs"];
  const values: Record<string, string> = {
    version,
    knowledgeCount: String(knowledge.length),
    workflowCount: String(workflows.length),
    agentCount: String(agents.length),
    docsMcpPackage: docsServer?.args.find((arg) => arg.startsWith("@")) ?? "@lichtblick/docs-mcp",
    deepLink: `vscode://chat-plugin/install?source=${encodeURIComponent(DIST_REPO)}&plugin=${encodeURIComponent(PLUGIN.name)}`,
    workflowsTable: workflows
      .map((skill) => {
        const hint = skill.frontmatter["argument-hint"];
        return `| \`/${skill.name}\` | ${cell(title(skill))} | ${typeof hint === "string" ? cell(`\`${hint}\``) : ""} |`;
      })
      .join("\n"),
    skillsTable: knowledge
      .map((skill) => `| \`${skill.name}\` | ${cell(title(skill))} |`)
      .join("\n"),
    agentsTable: agents
      .map((agent) => `| \`${agent.name}\` | ${agent.role} | ${ownership(agent)} |`)
      .join("\n"),
  };
  return fs.readFileSync(TEMPLATE, "utf8").replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    const value = values[key];
    if (value == undefined) {
      throw new Error(`README template: unknown placeholder ${match}`);
    }
    return value;
  });
}
