// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SKILL_GUARD_LINE } from "../config";
import { lintAgents, lintSkills } from "./lint";
import { Agent, Problem, loadSkills } from "./sources";

function writeSkill(root: string, name: string, body: string): void {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    [
      "---",
      `name: ${name}`,
      'description: "Use when testing the Lichtblick lint."',
      "license: MPL-2.0",
      'compatibility: "Lichtblick monorepo checkout."',
      "user-invocable: false",
      "---",
      "",
      body,
    ].join("\n"),
  );
}

function errorMessages(problems: Problem[]): string[] {
  return problems.filter((p) => p.severity === "error").map((p) => p.message);
}

function buildAgent(overrides: Partial<Agent>): Agent {
  return {
    name: "lb-a",
    file: "/ai/agents/lb-a.md",
    description: "Writer agent for tests.",
    role: "writer",
    tools: ["read", "edit", "search"],
    owns: [],
    skills: ["lichtblick-conventions"],
    relatedSkills: [],
    body: "Persona.",
    ...overrides,
  };
}

describe("lintSkills", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-lint-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("should accept a skill with the guard line and links inside the skill folder", () => {
    // Given
    writeSkill(
      root,
      "lichtblick-router",
      `# Router\n\n${SKILL_GUARD_LINE}\n\n<!-- generated:ownership-table -->\n`,
    );
    writeSkill(
      root,
      "lichtblick-x",
      `# X\n\n${SKILL_GUARD_LINE}\n\nSee [details](references/a.md) and \`lichtblick-router\`.\n`,
    );
    fs.mkdirSync(path.join(root, "lichtblick-x", "references"));
    fs.writeFileSync(path.join(root, "lichtblick-x", "references", "a.md"), "# A\n");
    const problems: Problem[] = [];

    // When
    const skills = loadSkills(root, problems);
    problems.push(...lintSkills(skills, []));

    // Then
    expect(errorMessages(problems)).toEqual([]);
  });

  it("should report repository-coupled content when a skill depends on .github or relative links", () => {
    // Given
    writeSkill(
      root,
      "lichtblick-router",
      `# Router\n\n${SKILL_GUARD_LINE}\n\n<!-- generated:ownership-table -->\n`,
    );
    writeSkill(
      root,
      "lichtblick-x",
      [
        "# X",
        "",
        "> not the guard line",
        "",
        'Load read_file(".github/skills/player-internals/SKILL.md").',
        "See [CONTRIBUTING](../../CONTRIBUTING.md), `lichtblick-missing` and @lb-player.",
        "",
      ].join("\n"),
    );
    const problems: Problem[] = [];

    // When
    const skills = loadSkills(root, problems);
    const messages = errorMessages([...problems, ...lintSkills(skills, [])]);

    // Then
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining("guard line"),
        expect.stringContaining("read_file"),
        expect.stringContaining("AI configuration"),
        expect.stringContaining("leaves the skill"),
        expect.stringContaining("unknown skill 'lichtblick-missing'"),
        expect.stringContaining("Copilot mention syntax"),
      ]),
    );
  });
});

describe("lintAgents", () => {
  it("should report two writers owning the same tracked file and patterns that match nothing", () => {
    // Given
    const tracked = ["packages/a/x.ts", "packages/a/x.test.ts"];
    const agents = [
      buildAgent({ name: "lb-a", file: "/ai/agents/lb-a.md", owns: ["packages/a/**"] }),
      buildAgent({
        name: "lb-b",
        file: "/ai/agents/lb-b.md",
        owns: ["packages/a/x.ts", "gone/**"],
      }),
      buildAgent({ name: "lb-c", file: "/ai/agents/lb-c.md", owns: ["**/*.test.ts"] }),
      buildAgent({
        name: "lb-router",
        file: "/ai/agents/lb-router.md",
        role: "router",
        tools: ["agent", "read", "search"],
        skills: ["lichtblick-conventions"],
      }),
    ];

    // When
    const messages = errorMessages(lintAgents(agents, [], tracked));

    // Then
    expect(messages).toEqual(
      expect.arrayContaining([
        "lb-a and lb-b both own 1 file(s), e.g. packages/a/x.ts",
        "ownership pattern 'gone/**' matches no tracked file",
      ]),
    );
    expect(messages.some((message) => message.includes("lb-c"))).toBe(false);
  });
});
