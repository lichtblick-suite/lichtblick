// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Agent-scoped preToolUse hook for analysis-only agents (lb-reviewer, lb-benchmark-analyst).
// Denies file-writing tools, state-changing MCP tools and any shell command outside a read-only
// allowlist. Defence in depth, not a sandbox: command hooks fail closed on errors (this script
// also denies unknown payloads) but fail open on timeouts.
"use strict";

const WRITE_TOOLS = new Set([
  // Copilot harness
  "edit",
  "create",
  "write",
  "str_replace_editor",
  "apply_patch",
  "multiedit",
  "notebookedit",
  // VS Code Local harness
  "create_file",
  "create_directory",
  "replace_string_in_file",
  "multi_replace_string_in_file",
  "insert_edit_into_file",
  "edit_notebook_file",
  "edit_files",
  // Tools that run code or spawn agents with their own permissions
  "run_task",
  "create_and_run_task",
  "run_tests",
  "runtests",
  "task",
  "runsubagent",
]);
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "execute", "run_in_terminal"]);
// Read-only MCP tools, matched on the tool's own name (after `server/` or `…mcp-server-`).
// `mark_all_notifications_read` ends in `_read` but marks notifications as read.
const MCP_READ_TOOL = /^(get|list|search)_|^actions_(get|list)$|^(?!mark_)\w+_read$/;

const GIT_READ_SUBCOMMANDS = new Set([
  "log",
  "blame",
  "show",
  "diff",
  "status",
  "rev-parse",
  "merge-base",
  "ls-files",
  "grep",
]);
const NODE_MODULES = new Set(["fs", "node:fs", "path", "node:path", "util", "node:util"]);
const NODE_FORBIDDEN =
  /child_process|worker_threads|process\.(binding|dlopen)|\bimport\s*\(|\beval\s*\(|\bFunction\s*\(|\bfetch\s*\(|\bWebSocket\b/;
const NODE_FS_WRITE =
  /\b(writeFile|appendFile|createWriteStream|rm|rmdir|unlink|rename|copyFile|cp|mkdir|mkdtemp|truncate|ftruncate|symlink|link|chmod|fchmod|lchmod|chown|fchown|lchown|utimes|futimes|lutimes|open)(Sync)?\s*\(/;
const REDIRECT_TARGETS = new Set(["/dev/null", "&1", "&2"]);

class Denied extends Error {}

/**
 * Splits a shell command into simple commands (arrays of words), honouring single/double quotes
 * and backslash escapes. Throws `Denied` for shell features that could hide writes or other
 * programs: command/process substitution, background `&`, subshells, heredocs, and output
 * redirection to anything but /dev/null or another descriptor.
 */
function tokenize(command) {
  const commands = [];
  let words = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) {
      words.push(word);
    }
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) {
      commands.push(words);
    }
    words = [];
  };
  const readRedirectTarget = (start) => {
    let i = start;
    while (command[i] === " " || command[i] === "\t") {
      i++;
    }
    let target = "";
    // A leading `&` is part of a descriptor target such as `&1`.
    while (
      i < command.length &&
      (!/[\s;&|<>()]/.test(command[i]) || (command[i] === "&" && target === ""))
    ) {
      target += command[i];
      i++;
    }
    return { target, next: i };
  };

  let i = 0;
  while (i < command.length) {
    const c = command[i];
    const next = command[i + 1];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) {
        throw new Denied("Unbalanced single quote.");
      }
      word += command.slice(i + 1, end);
      inWord = true;
      i = end + 1;
    } else if (c === '"') {
      i++;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === "\\" && i + 1 < command.length) {
          word += command[i + 1];
          i += 2;
          continue;
        }
        if (command[i] === "`" || (command[i] === "$" && command[i + 1] === "(")) {
          throw new Denied("Command substitution is not allowed.");
        }
        word += command[i];
        i++;
      }
      if (i >= command.length) {
        throw new Denied("Unbalanced double quote.");
      }
      inWord = true;
      i++;
    } else if (c === "\\") {
      if (next === "\n") {
        i += 2;
        continue;
      }
      word += next ?? "";
      inWord = true;
      i += 2;
    } else if (c === "`" || (c === "$" && next === "(")) {
      throw new Denied("Command substitution is not allowed.");
    } else if (c === "(" || c === ")") {
      throw new Denied("Subshells and process substitution are not allowed.");
    } else if (c === ">" || (c === "&" && next === ">")) {
      // An fd number written right before `>` (e.g. `2>`) belongs to the redirect.
      if (inWord && /^\d+$/.test(word)) {
        word = "";
        inWord = false;
      }
      let j = c === "&" ? i + 2 : i + 1;
      if (command[j] === ">") {
        j++;
      }
      const { target, next: after } = readRedirectTarget(j);
      if (!REDIRECT_TARGETS.has(target)) {
        throw new Denied(`Output redirection is only allowed to /dev/null (got "${target}").`);
      }
      endWord();
      i = after;
    } else if (c === "<") {
      if (next === "<" || next === "(") {
        throw new Denied("Heredocs and process substitution are not allowed.");
      }
      endWord();
      i++;
    } else if (c === "&") {
      if (next !== "&") {
        throw new Denied("Background commands are not allowed.");
      }
      endCommand();
      i += 2;
    } else if (c === "|") {
      if (next === "&") {
        throw new Denied("`|&` is not allowed.");
      }
      endCommand();
      i += next === "|" ? 2 : 1;
    } else if (c === ";" || c === "\n") {
      endCommand();
      i++;
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord();
      i++;
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  endCommand();
  return commands;
}

function checkNodeScript(script) {
  if (NODE_FORBIDDEN.test(script)) {
    throw new Denied("node -e snippets may not spawn processes, load code or use the network.");
  }
  if (NODE_FS_WRITE.test(script)) {
    throw new Denied("node -e snippets may only read files and print.");
  }
  const requires = script.match(/\brequire\s*\(/g) ?? [];
  const literal = [...script.matchAll(/\brequire\s*\(\s*(["'`])([^"'`]+)\1\s*\)/g)];
  if (requires.length !== literal.length) {
    throw new Denied("node -e snippets may only require() literal module names.");
  }
  for (const [, , name] of literal) {
    if (!NODE_MODULES.has(name) && !name.endsWith(".json")) {
      throw new Denied(`node -e snippets may not require "${name}".`);
    }
  }
}

function checkSimpleCommand(words) {
  const [program, ...args] = words;
  switch (program) {
    case "git": {
      const sub = args[0] === "--no-pager" ? args[1] : args[0];
      if (!GIT_READ_SUBCOMMANDS.has(sub ?? "")) {
        throw new Denied(`git ${sub ?? ""} is not a read-only subcommand here.`);
      }
      if (args.some((a) => /^(--output|-O|--open-files-in-pager|--ext-diff)/.test(a))) {
        throw new Denied("git output/pager/external-diff options are not allowed.");
      }
      return;
    }
    case "rg":
      if (args.some((a) => a.startsWith("--pre"))) {
        throw new Denied("rg --pre runs programs.");
      }
      return;
    case "sort":
      if (args.some((a) => /^(-o|--output|--compress-program)/.test(a))) {
        throw new Denied("sort may not write files or run programs.");
      }
      return;
    case "uniq":
      if (args.filter((a) => !a.startsWith("-")).length > 1) {
        throw new Denied("uniq may not write an output file.");
      }
      return;
    case "node": {
      if ((args[0] !== "-e" && args[0] !== "--eval") || args[1] == undefined) {
        throw new Denied("node is only allowed as `node -e '<read-only script>'`.");
      }
      checkNodeScript(args[1]);
      return;
    }
    case "ls":
    case "cat":
    case "head":
    case "tail":
    case "wc":
    case "grep":
    case "cut":
    case "tr":
    case "jq":
    case "echo":
    case "cd":
      return;
    default:
      throw new Denied(`Command not in the read-only allowlist: "${program}".`);
  }
}

/** Returns the reason a shell command is denied, or undefined when it is allowed. */
function checkShell(command) {
  if (typeof command !== "string" || command.trim() === "") {
    return "Missing shell command.";
  }
  try {
    for (const words of tokenize(command)) {
      checkSimpleCommand(words);
    }
    return undefined;
  } catch (error) {
    if (error instanceof Denied) {
      return error.message;
    }
    throw error;
  }
}

function isMcpTool(name) {
  return name.includes("/") || name.includes("mcp") || /^(github|playwright)[-_]/.test(name);
}

function mcpToolName(name) {
  return name
    .split("/")
    .pop()
    .replace(/^.*mcp-server-/, "");
}

function deny(reason) {
  return {
    permissionDecision: "deny",
    permissionDecisionReason: reason,
    // VS Code Local harness format.
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

function decide(event) {
  // Copilot harness: toolName/toolArgs; VS Code Local harness: tool_name/tool_input.
  const rawName = event.toolName ?? event.tool_name;
  if (typeof rawName !== "string" || rawName === "") {
    return deny("Unrecognized hook payload; denying by default.");
  }
  const toolName = rawName.toLowerCase();
  let args = event.toolArgs ?? event.tool_input;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      args = { command: args };
    }
  }
  if (WRITE_TOOLS.has(toolName)) {
    return deny("This agent is read-only.");
  }
  if (SHELL_TOOLS.has(toolName)) {
    const reason = checkShell(args?.command);
    return reason == undefined ? {} : deny(reason);
  }
  if (isMcpTool(toolName) && !MCP_READ_TOOL.test(mcpToolName(toolName))) {
    return deny(`MCP tool "${rawName}" may change state; this agent is read-only.`);
  }
  return {};
}

module.exports = { decide, checkShell };

if (require.main === module) {
  const input = require("node:fs").readFileSync(0, "utf8");
  process.stdout.write(JSON.stringify(decide(JSON.parse(input))));
}
