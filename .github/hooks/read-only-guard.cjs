// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Agent-scoped preToolUse hook for analysis-only agents (lb-reviewer, lb-benchmark-analyst).
// Denies file-writing tools and any shell command outside a read-only allowlist.
// Defence in depth, not a sandbox: command hooks fail closed on errors but fail open on timeouts.
"use strict";

const WRITE_TOOLS = new Set([
  "edit",
  "create",
  "write",
  "str_replace_editor",
  "apply_patch",
  "multiedit",
  "notebookedit",
]);
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "execute"]);
// MCP tools such as `github/create_pull_request` or `github-mcp-server-add_issue_comment`.
const MCP_WRITE_TOOL =
  /(^|[/-])(create|update|add|delete|remove|merge|push|submit|reply|resolve|assign|close|reopen|request|dismiss|fork|transition|upload|link|run|rerun|cancel)_|_write$/;

const ALLOWED = [
  /^git (--no-pager )?(log|blame|show|diff|status|rev-parse|merge-base|ls-files|grep)\b/,
  /^node -e\b/,
  /^(jq|ls|cat|head|tail|wc|grep|rg|sort|uniq|cut|tr|awk)\b/,
  /^sed -n\b/,
  /^cd\b/,
];
// Checked on the command with quoted text removed.
const FORBIDDEN = [
  { pattern: /(^|[^0-9&])>(?!&?\s*\/dev\/null)/, reason: "output redirection" },
  { pattern: /\btee\b/, reason: "tee" },
  { pattern: /\bxargs\b/, reason: "xargs" },
  { pattern: /--output\b/, reason: "--output" },
];
const NODE_WRITES =
  /\b(writeFile|appendFile|createWriteStream|unlink|rmSync|rmdir|rename|copyFile|mkdir|child_process|spawn|exec)\w*/;

function stripQuoted(command, { single, double }) {
  let result = command;
  if (single) {
    result = result.replace(/'[^']*'/g, "''");
  }
  if (double) {
    result = result.replace(/"(?:\\.|[^"\\])*"/g, '""');
  }
  return result;
}

function checkShell(command) {
  if (typeof command !== "string" || command.trim() === "") {
    return "Missing shell command.";
  }
  // Command substitution also runs inside double quotes.
  if (/\$\(|`/.test(stripQuoted(command, { single: true, double: false }))) {
    return "Command substitution is not allowed for read-only agents.";
  }
  const bare = stripQuoted(command, { single: true, double: true });
  for (const { pattern, reason } of FORBIDDEN) {
    if (pattern.test(bare)) {
      return `Not allowed for read-only agents: ${reason}.`;
    }
  }
  const parts = bare
    .split(/&&|\|\||;|\||\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const part of parts) {
    if (!ALLOWED.some((pattern) => pattern.test(part))) {
      return `Command not in the read-only allowlist: "${part}".`;
    }
    if (/^awk\b/.test(part) && /\bsystem\s*\(|print\s*\|/.test(command)) {
      return "awk may only read and print.";
    }
  }
  if (/(^|[\s;&|])node -e\b/.test(command) && NODE_WRITES.test(command)) {
    return "node -e snippets may only read and print.";
  }
  return undefined;
}

function decide(event) {
  const toolName = String(event.toolName ?? "").toLowerCase();
  let args = event.toolArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      args = { command: args };
    }
  }
  if (WRITE_TOOLS.has(toolName) || MCP_WRITE_TOOL.test(toolName)) {
    return { permissionDecision: "deny", permissionDecisionReason: "This agent is read-only." };
  }
  if (SHELL_TOOLS.has(toolName)) {
    const reason = checkShell(args?.command);
    if (reason != undefined) {
      return { permissionDecision: "deny", permissionDecisionReason: reason };
    }
  }
  return {};
}

module.exports = { decide, checkShell };

if (require.main === module) {
  const input = require("node:fs").readFileSync(0, "utf8");
  process.stdout.write(JSON.stringify(decide(JSON.parse(input))));
}
