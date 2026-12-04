// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { parseFrontmatter, serializeFrontmatter, splitFrontmatter } from "./frontmatter";

describe("parseFrontmatter", () => {
  it("should parse scalars, quoted strings, lists and maps when they use the supported subset", () => {
    // Given
    const raw = [
      "name: lichtblick-player-internals",
      'description: "Use when: working on the player"',
      "title: 'It''s quoted'",
      "user-invocable: false",
      'tools: [read, edit, "lichtblick-docs/*"]',
      "skills:",
      "  - lichtblick-conventions",
      "metadata:",
      '  version: "1.31.0"',
      "",
    ].join("\n");

    // When
    const result = parseFrontmatter(raw);

    // Then
    expect(result).toEqual({
      name: "lichtblick-player-internals",
      description: "Use when: working on the player",
      title: "It's quoted",
      "user-invocable": false,
      tools: ["read", "edit", "lichtblick-docs/*"],
      skills: ["lichtblick-conventions"],
      metadata: { version: "1.31.0" },
    });
  });

  it.each([
    ["an unquoted value with a colon", "description: Use when: x"],
    ["an unquoted number", "version: 1.0"],
    ["a YAML 1.1 boolean", "enabled: yes"],
    ["a capitalized boolean", "enabled: True"],
    ["a multi-line block scalar", "description: >"],
    ["a duplicate key", "name: a\nname: b"],
  ])("should reject %s", (_case, raw) => {
    // Given / When / Then
    expect(() => parseFrontmatter(raw)).toThrow();
  });

  it("should round-trip values written by serializeFrontmatter", () => {
    // Given
    const text = serializeFrontmatter([
      ["name", "lb-player"],
      ["description", 'Text with "quotes", colons: and #hashes'],
      ["tools", ["read", "edit"]],
      ["metadata", { version: "1.31.0", internal: "true" }],
      ["user-invocable", false],
    ]);

    // When
    const { raw, body } = splitFrontmatter(`${text}\n# Title\n`);

    // Then
    expect(body).toBe("\n# Title\n");
    expect(parseFrontmatter(raw)).toEqual({
      name: "lb-player",
      description: 'Text with "quotes", colons: and #hashes',
      tools: ["read", "edit"],
      metadata: { version: "1.31.0", internal: "true" },
      "user-invocable": false,
    });
  });
});
