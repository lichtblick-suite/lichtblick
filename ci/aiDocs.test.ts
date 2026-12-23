// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  type AiDoc,
  CATALOG_PATH,
  lintAiDocs,
  parseFrontmatter,
  subsystemMapSkills,
} from "./aiDocs";

const CATALOG: AiDoc = {
  path: CATALOG_PATH,
  content: "Skills: `player-internals`, `/lb-bug-fix`. Agents: `lb-reviewer`.",
};

function skill(name: string, frontmatter: string, body = ""): AiDoc {
  return { path: `.github/skills/${name}/SKILL.md`, content: `---\n${frontmatter}\n---\n${body}` };
}

function lint(docs: AiDoc[], existing: string[] = []): string[] {
  return lintAiDocs({
    docs: [CATALOG, ...docs],
    skillNames: ["player-internals", "lb-bug-fix"],
    agentNames: ["lb-reviewer"],
    pathExists: (repoPath) => existing.includes(repoPath),
  });
}

describe("parseFrontmatter", () => {
  it("Given quoted and nested fields, when parsed, then top-level scalars are returned unquoted", () => {
    // Given
    const content = '---\nname: lb-x\ndescription: "A: b"\nhooks:\n  preToolUse:\n---\nbody';

    // When
    const fields = parseFrontmatter(content);

    // Then
    expect(fields).toEqual({ name: "lb-x", description: "A: b", hooks: "" });
  });
});

describe("lintAiDocs", () => {
  it("Given valid skills, agents and paths, when linted, then there are no problems", () => {
    // Given
    const docs = [
      skill(
        "player-internals",
        'name: player-internals\ndescription: "Player. Use when editing players."',
        "See `packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts:42` and [x](../lb-bug-fix/SKILL.md).",
      ),
      skill(
        "lb-bug-fix",
        'name: lb-bug-fix\ndescription: "Fix bugs."\ndisable-model-invocation: true',
      ),
      {
        path: ".github/agents/lb-reviewer.agent.md",
        content: '---\ndescription: "Reviews."\n---\n',
      },
    ];

    // When
    const problems = lint(docs, [
      "packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts",
      ".github/skills/lb-bug-fix/SKILL.md",
    ]);

    // Then
    expect(problems).toEqual([]);
  });

  it("Given broken metadata, paths and links, when linted, then each is reported", () => {
    // Given
    const docs = [
      skill(
        "player-internals",
        "name: Player Internals",
        "Old path `packages/suite-base/src/gone.ts`, glob `packages/**` and [dead](./nope.md).",
      ),
      skill("lb-bug-fix", `name: lb-bug-fix\ndescription: "${"x".repeat(1025)}"`),
    ];

    // When
    const problems = lint(docs);

    // Then
    expect(problems).toEqual([
      '.github/skills/player-internals/SKILL.md: `name: Player Internals` must equal "player-internals"',
      ".github/skills/player-internals/SKILL.md: missing `description`",
      ".github/skills/player-internals/SKILL.md: path does not exist: packages/suite-base/src/gone.ts",
      ".github/skills/player-internals/SKILL.md: broken link: ./nope.md",
      ".github/skills/lb-bug-fix/SKILL.md: description is 1025 characters (max 1024)",
      ".github/skills/lb-bug-fix/SKILL.md: workflow skills (lb-*) need `disable-model-invocation: true`",
    ]);
  });

  it("Given a skill missing from the catalog and an unknown skill in the subsystem map, when linted, then both are reported", () => {
    // Given
    const docs: AiDoc[] = [
      { path: CATALOG_PATH, content: "`lb-bug-fix` `lb-reviewer`" },
      {
        path: "AGENTS.md",
        content:
          "## Subsystem Map\n\n| Path | Skill(s) |\n| --- | --- |\n| `players/**` | `player-internals`, `ghost-skill` |\n\n## Next",
      },
    ];

    // When
    const problems = lintAiDocs({
      docs,
      skillNames: ["player-internals", "lb-bug-fix"],
      agentNames: ["lb-reviewer"],
      pathExists: () => true,
    });

    // Then
    expect(problems).toEqual([
      `${CATALOG_PATH}: \`player-internals\` is not listed in the catalog`,
      "AGENTS.md: subsystem map references unknown skill `ghost-skill`",
    ]);
  });
});

describe("subsystemMapSkills", () => {
  it("Given a map row with notes and an agent mention, when parsed, then only skill names are returned", () => {
    // When
    const names = subsystemMapSkills(
      "## Subsystem Map\n| Path | Skill(s) |\n| --- | --- |\n| `e2e/**` | `test-conventions` (or the `@lb-e2e-test` agent) |\n",
    );

    // Then
    expect(names).toEqual(["test-conventions"]);
  });
});
