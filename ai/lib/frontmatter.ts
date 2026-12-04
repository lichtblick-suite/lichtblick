// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Parser and serializer for a strict subset of YAML frontmatter, so the generator needs no YAML
// dependency and every output is also valid for strict parsers such as strictyaml (skills-ref):
//   key: scalar | "json string" | 'single quoted' | true | false | [flow, list]
//   key:            followed by "  - item" lines (list) or "  sub: scalar" lines (string map)
// Multi-line scalars, anchors, flow maps and unquoted numbers are rejected.

export type FrontmatterValue = string | boolean | string[] | Record<string, string>;
export type Frontmatter = Record<string, FrontmatterValue>;

export class FrontmatterError extends Error {
  public constructor(message: string, line?: number) {
    super(line == undefined ? message : `line ${line}: ${message}`);
    this.name = "FrontmatterError";
  }
}

const KEY_LINE = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/;
const NESTED_MAP_LINE = /^ {2}([A-Za-z0-9][A-Za-z0-9_.-]*):[ \t]+(.+)$/;
const NESTED_LIST_LINE = /^ {2}-[ \t]+(.+)$/;
const PLAIN_SCALAR = /^[^\s"'[\]{}#&*!|>%@`,-][^#]*$/;
const AMBIGUOUS_PLAIN =
  /^(?:true|false|null|~|yes|no|on|off|y|n|[-+]?(?:\d[\d_]*)?\.?\d+(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+)$/i;

export function splitFrontmatter(text: string): { raw: string; body: string } {
  if (text.includes("\r")) {
    throw new FrontmatterError("CRLF line endings are not allowed");
  }
  if (!text.startsWith("---\n")) {
    throw new FrontmatterError("file must start with a '---' frontmatter block");
  }
  const end = text.indexOf("\n---\n", 3);
  if (end === -1) {
    throw new FrontmatterError("frontmatter block is not closed with '---'");
  }
  return { raw: text.slice(4, end + 1), body: text.slice(end + 5) };
}

function parseQuoted(text: string, line: number): string {
  if (text.startsWith('"')) {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new FrontmatterError(`invalid double-quoted string: ${text}`, line);
    }
    if (typeof value !== "string") {
      throw new FrontmatterError(`expected a string: ${text}`, line);
    }
    return value;
  }
  if (!text.endsWith("'") || text.length < 2) {
    throw new FrontmatterError(`unterminated single-quoted string: ${text}`, line);
  }
  const inner = text.slice(1, -1);
  if (inner.replace(/''/g, "").includes("'")) {
    throw new FrontmatterError(`unescaped quote in single-quoted string: ${text}`, line);
  }
  return inner.replace(/''/g, "'");
}

function parseScalar(text: string, line: number): string | boolean {
  const value = text.trim();
  if (value === "true" || value === "false") {
    return value === "true";
  }
  if (value.startsWith('"') || value.startsWith("'")) {
    return parseQuoted(value, line);
  }
  if (!PLAIN_SCALAR.test(value) || value.includes(": ") || value.endsWith(":")) {
    throw new FrontmatterError(`value must be double-quoted: ${value}`, line);
  }
  if (AMBIGUOUS_PLAIN.test(value)) {
    throw new FrontmatterError(`ambiguous plain value, quote it: ${value}`, line);
  }
  return value;
}

function parseString(text: string, line: number): string {
  const value = parseScalar(text, line);
  if (typeof value !== "string") {
    throw new FrontmatterError(`expected a string, got ${String(value)}`, line);
  }
  return value;
}

function splitFlowItems(inner: string, line: number): string[] {
  const items: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (const char of inner) {
    if (quote != undefined) {
      current += char;
      if (char === quote) {
        quote = undefined;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      items.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quote != undefined) {
    throw new FrontmatterError("unterminated string in flow list", line);
  }
  if (current.trim().length > 0 || items.length > 0) {
    items.push(current);
  }
  return items.map((item) => item.trim());
}

function parseFlowList(text: string, line: number): string[] {
  const value = text.trim();
  if (!value.endsWith("]")) {
    throw new FrontmatterError(`flow list must end with ']': ${value}`, line);
  }
  const items = splitFlowItems(value.slice(1, -1), line);
  if (items.some((item) => item.length === 0)) {
    throw new FrontmatterError(`empty item in flow list: ${value}`, line);
  }
  return items.map((item) => parseString(item, line));
}

function parseNestedBlock(
  lines: string[],
  start: number,
  key: string,
): { value: string[] | Record<string, string>; next: number } {
  const list: string[] = [];
  const map: Record<string, string> = {};
  let index = start;
  while (index < lines.length && lines[index]!.startsWith("  ")) {
    const nestedLine = lines[index]!;
    const lineNumber = index + 2;
    index++;
    const listMatch = NESTED_LIST_LINE.exec(nestedLine);
    const mapMatch = NESTED_MAP_LINE.exec(nestedLine);
    if (listMatch != undefined && Object.keys(map).length === 0) {
      list.push(parseString(listMatch[1]!, lineNumber));
    } else if (mapMatch != undefined && list.length === 0) {
      const subKey = mapMatch[1]!;
      if (subKey in map) {
        throw new FrontmatterError(`duplicate key '${key}.${subKey}'`, lineNumber);
      }
      map[subKey] = parseString(mapMatch[2]!, lineNumber);
    } else {
      throw new FrontmatterError(
        `nested lines must all be '  - item' or all '  key: value': ${nestedLine}`,
        lineNumber,
      );
    }
  }
  if (list.length === 0 && Object.keys(map).length === 0) {
    throw new FrontmatterError(`key '${key}' has no value`, start + 1);
  }
  return { value: list.length > 0 ? list : map, next: index };
}

export function parseFrontmatter(raw: string): Frontmatter {
  const result: Frontmatter = {};
  const lines = raw.split("\n");
  let index = 0;
  while (index < lines.length) {
    const lineNumber = index + 2;
    const line = lines[index]!;
    index++;
    if (line.trim().length === 0 || line.startsWith("#")) {
      continue;
    }
    const match = KEY_LINE.exec(line);
    if (match == undefined) {
      throw new FrontmatterError(`expected 'key: value': ${line}`, lineNumber);
    }
    const key = match[1]!;
    if (key in result) {
      throw new FrontmatterError(`duplicate key '${key}'`, lineNumber);
    }
    const rest = match[2]?.trim() ?? "";
    if (rest.length > 0) {
      result[key] = rest.startsWith("[")
        ? parseFlowList(rest, lineNumber)
        : parseScalar(rest, lineNumber);
    } else {
      const nested = parseNestedBlock(lines, index, key);
      result[key] = nested.value;
      index = nested.next;
    }
  }
  return result;
}

const SAFE_PLAIN = /^[A-Za-z][A-Za-z0-9._/@+-]*$/;

function serializeString(value: string): string {
  return SAFE_PLAIN.test(value) && !AMBIGUOUS_PLAIN.test(value) ? value : JSON.stringify(value);
}

export type SerializeOptions = {
  // Keys whose list values are written in flow style: `key: ["a", "b"]`.
  flowLists?: string[];
};

export function serializeFrontmatter(
  entries: Array<[string, FrontmatterValue | undefined]>,
  options: SerializeOptions = {},
): string {
  const lines = ["---"];
  for (const [key, value] of entries) {
    if (value == undefined) {
      continue;
    }
    if (typeof value === "boolean") {
      lines.push(`${key}: ${String(value)}`);
    } else if (typeof value === "string") {
      lines.push(`${key}: ${serializeString(value)}`);
    } else if (Array.isArray(value)) {
      if (options.flowLists?.includes(key) === true) {
        lines.push(`${key}: [${value.map((item) => JSON.stringify(item)).join(", ")}]`);
      } else {
        lines.push(`${key}:`, ...value.map((item) => `  - ${serializeString(item)}`));
      }
    } else {
      lines.push(
        `${key}:`,
        ...Object.entries(value).map(([sub, item]) => `  ${sub}: ${serializeString(item)}`),
      );
    }
  }
  lines.push("---");
  return lines.join("\n") + "\n";
}
