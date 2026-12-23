// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Run with: node --test .github/hooks/
"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");

const { checkShell, decide } = require("./read-only-guard.cjs");

test("Given a read-only command, when checked, then it is allowed", () => {
  const allowed = [
    "git --no-pager log --oneline -n 20 -- packages/suite-base/src/players",
    "git --no-pager blame -L 10,20 packages/suite-base/src/players/IterablePlayer/IterablePlayer.ts",
    `node -e 'const r = require("./a.json"); console.log(r.samples.filter((s) => s.value > 0).length)'`,
    "ls benchmark/.artifacts | head -5",
    "jq '.summary.kpis' x.json 2>/dev/null",
    "cd benchmark && ls",
  ];
  for (const command of allowed) {
    assert.equal(checkShell(command), undefined, command);
  }
});

test("Given a command that writes or escapes the allowlist, when checked, then it is denied", () => {
  const denied = [
    "git commit -m x",
    "echo hi > file.txt",
    "cat a.json | tee copy.json",
    "rm -rf benchmark/.artifacts",
    "ls $(rm -rf x)",
    'ls "`rm x`"',
    `node -e 'require("fs").writeFileSync("x", "y")'`,
    "sed -i s/a/b/ file.ts",
    "git diff --output=patch.diff",
    "yarn test:e2e:benchmark",
    "ls; npm install left-pad",
    "awk '{ system(\"rm x\") }' a.txt",
  ];
  for (const command of denied) {
    assert.notEqual(checkShell(command), undefined, command);
  }
});

test("Given an edit tool call, when decided, then it is denied", () => {
  assert.equal(decide({ toolName: "edit", toolArgs: {} }).permissionDecision, "deny");
  assert.equal(decide({ toolName: "create", toolArgs: "{}" }).permissionDecision, "deny");
});

test("Given an MCP tool that writes, when decided, then it is denied", () => {
  for (const toolName of [
    "github/create_pull_request",
    "github/add_issue_comment",
    "github-mcp-server-pull_request_review_write",
    "github/request_copilot_review",
  ]) {
    assert.equal(decide({ toolName, toolArgs: {} }).permissionDecision, "deny", toolName);
  }
});

test("Given a read tool, when decided, then no decision is made", () => {
  for (const toolName of [
    "view",
    "grep",
    "github/pull_request_read",
    "github-mcp-server-get_file_contents",
    "github/list_pull_requests",
    "github/search_issues",
  ]) {
    assert.deepEqual(decide({ toolName, toolArgs: { path: "a.ts" } }), {}, toolName);
  }
});

test("Given the hook runs as a process, when it receives a denied bash call, then it prints a deny decision", () => {
  const output = execFileSync("node", [path.join(__dirname, "read-only-guard.cjs")], {
    input: JSON.stringify({ toolName: "bash", toolArgs: JSON.stringify({ command: "rm x" }) }),
  }).toString();
  assert.equal(JSON.parse(output).permissionDecision, "deny");
});
