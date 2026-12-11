// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Minimal glob matching for agent ownership patterns: `**` spans directories, `*` and `?` stay
// within one path segment, and a leading `!` excludes paths from the preceding patterns.

export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  let index = 0;
  while (index < glob.length) {
    const char = glob[index]!;
    if (char === "*" && glob[index + 1] === "*") {
      const atSegmentStart = index === 0 || glob[index - 1] === "/";
      if (glob[index + 2] === "/" && atSegmentStart) {
        pattern += "(?:.*/)?";
        index += 3;
      } else {
        pattern += ".*";
        index += 2;
      }
    } else if (char === "*") {
      pattern += "[^/]*";
      index++;
    } else if (char === "?") {
      pattern += "[^/]";
      index++;
    } else {
      pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      index++;
    }
  }
  return new RegExp(`^${pattern}$`);
}

export type OwnershipMatcher = {
  matches: (file: string) => boolean;
  include: Array<{ glob: string; regexp: RegExp }>;
  exclude: Array<{ glob: string; regexp: RegExp }>;
};

export function createOwnershipMatcher(patterns: readonly string[]): OwnershipMatcher {
  const include = patterns
    .filter((glob) => !glob.startsWith("!"))
    .map((glob) => ({ glob, regexp: globToRegExp(glob) }));
  const exclude = patterns
    .filter((glob) => glob.startsWith("!"))
    .map((glob) => ({ glob: glob.slice(1), regexp: globToRegExp(glob.slice(1)) }));
  return {
    include,
    exclude,
    matches: (file) =>
      include.some(({ regexp }) => regexp.test(file)) &&
      !exclude.some(({ regexp }) => regexp.test(file)),
  };
}

// File-type patterns such as `**/*.test.ts` layer on top of directory ownership and are therefore
// excluded from the overlap check.
export function isFileTypePattern(glob: string): boolean {
  return glob.startsWith("**/");
}
