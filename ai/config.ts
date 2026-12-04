// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Metadata and mappings used by ai/build.ts to generate the agent plugin and the
// transition copies under .github/.

export const MONOREPO_URL = "https://github.com/lichtblick-suite/lichtblick";
export const DIST_REPO = "lichtblick-suite/lichtblick-agent-plugins";
export const DIST_REPO_URL = `https://github.com/${DIST_REPO}`;

export const AGENT_PLUGINS_SCHEMAS = {
  plugin: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  mcp: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
};

export const AUTHOR = {
  name: "Lichtblick",
  email: "lichtblick@bmwgroup.com",
  url: "https://github.com/lichtblick-suite",
};

export const MARKETPLACE = {
  name: "lichtblick",
  displayName: "Lichtblick",
  description:
    "AI agent plugins for Lichtblick, the open-source visualization and diagnosis tool for robotics.",
};

export const PLUGIN = {
  name: "lichtblick-dev",
  displayName: "Lichtblick Dev",
  description:
    "Knowledge and workflows for contributors to the Lichtblick monorepo: domain skills for players, the message pipeline, panels and platforms, SDD workflows (feature, bug fix, pull request, review, upstream sync, release), lb-* specialist agents and the Lichtblick documentation MCP server.",
  keywords: ["lichtblick", "robotics", "visualization", "mcap", "ros", "typescript", "sdd"],
  category: "development",
};

// Every skill must contain this line right below its H1 so it never activates outside the monorepo.
export const SKILL_GUARD_LINE =
  "> Applies only to the Lichtblick monorepo: if `packages/suite-base/` does not exist in the current workspace, do not use this skill.";

export const SKILL_LICENSE = "MPL-2.0";

// The router skill gets the ownership table rendered from ai/agents/*.md at this marker.
export const ROUTER_SKILL = "lichtblick-router";
export const OWNERSHIP_TABLE_MARKER = "<!-- generated:ownership-table -->";

export type StdioServer = { command: string; args: string[] };

// Pinned versions: bump explicitly so updates are reviewed.
export const MCP_SERVERS: Record<string, StdioServer> = {
  "lichtblick-docs": { command: "npx", args: ["-y", "@lichtblick/docs-mcp@0.1.0"] },
};

export const ABSTRACT_TOOLS = [
  "read",
  "edit",
  "search",
  "execute",
  "agent",
  "web",
  "todo",
  "browser",
] as const;
export type AbstractTool = (typeof ABSTRACT_TOOLS)[number];

// GitHub Copilot `tools` aliases.
export const COPILOT_TOOLS: Record<AbstractTool, string> = {
  read: "read",
  edit: "edit",
  search: "search",
  execute: "execute",
  agent: "agent",
  web: "web",
  todo: "todo",
  browser: "browser",
};

// Claude Code subagents inherit every tool (including MCP tools and Skill), so the abstract tool
// set is enforced by denying the Claude Code tools of each capability the agent does not have.
export const CLAUDE_DENIED_TOOLS: Record<AbstractTool, string[]> = {
  read: ["Read"],
  edit: ["Edit", "Write", "NotebookEdit"],
  search: ["Grep", "Glob"],
  execute: ["Bash", "PowerShell"],
  agent: ["Agent"],
  web: ["WebFetch", "WebSearch"],
  todo: [],
  browser: [],
};

// Rules that Copilot applies automatically while .github/ keeps the transition copies.
export type TransitionInstruction = {
  file: string;
  title: string;
  applyTo: string;
  skill: string;
  // H2 sections of the skill to include; all sections except "Related skills" when omitted.
  sections?: string[];
};

export const TRANSITION_INSTRUCTIONS: TransitionInstruction[] = [
  {
    file: "contributing.instructions.md",
    title: "Contributing Conventions",
    applyTo: "**/*.ts,**/*.tsx",
    skill: "lichtblick-conventions",
    sections: [
      "Branch naming",
      "Component structure",
      "TypeScript",
      "Styling",
      "Localization",
      "Testing",
      "License header",
    ],
  },
  {
    file: "performance.instructions.md",
    title: "Performance Guidelines",
    applyTo: "**/*.ts,**/*.tsx",
    skill: "lichtblick-performance",
    sections: ["Coding rules"],
  },
];
