# SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
# SPDX-License-Identifier: MPL-2.0

"""Validate the generated agent plugin distribution.

* Every skill is checked with the Agent Skills reference validator (skills-ref). The only fields
  outside the spec that are tolerated are the harness extensions the plugin uses on purpose.
* plugin.json and mcp.json are checked against the vendored Agent Plugins 1.0.0 JSON Schemas.

Run from the repository root (see ai/README.md):

    uv run --no-project \
      --with "skills-ref @ git+https://github.com/agentskills/agentskills@<sha>#subdirectory=skills-ref" \
      --with jsonschema==4.26.0 \
      python ai/scripts/validate_dist.py ai/dist/lichtblick-agent-plugins
"""

import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator
from skills_ref.errors import ParseError
from skills_ref.parser import find_skill_md, parse_frontmatter
from skills_ref.validator import validate_metadata

# Frontmatter fields defined by GitHub Copilot and Claude Code on top of the Agent Skills spec.
HARNESS_FIELDS = {"user-invocable", "disable-model-invocation", "argument-hint"}
SCHEMAS = Path(__file__).resolve().parent.parent / "schemas" / "agent-plugins-1.0.0"


def validate_skill(skill_dir: Path) -> list[str]:
    skill_md = find_skill_md(skill_dir)
    if skill_md is None:
        return ["Missing required file: SKILL.md"]
    try:
        metadata, _ = parse_frontmatter(skill_md.read_text())
    except ParseError as error:
        return [str(error)]
    for field in HARNESS_FIELDS:
        metadata.pop(field, None)
    return validate_metadata(metadata, skill_dir)


def validate_json(document: Path, schema_name: str) -> list[str]:
    schema = json.loads((SCHEMAS / schema_name).read_text())
    instance = json.loads(document.read_text())
    validator = Draft202012Validator(schema)
    return [
        f"{'/'.join(str(part) for part in error.absolute_path) or '<root>'}: {error.message}"
        for error in validator.iter_errors(instance)
    ]


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    dist = Path(sys.argv[1])
    plugins = sorted(path.parent for path in dist.glob("plugins/*/plugin.json"))
    if not plugins:
        print(f"no plugins/*/plugin.json under {dist}")
        return 1
    failures = 0
    for plugin in plugins:
        checks = [
            (plugin / "plugin.json", validate_json(plugin / "plugin.json", "plugin.schema.json")),
        ]
        if (plugin / "mcp.json").exists():
            checks.append(
                (plugin / "mcp.json", validate_json(plugin / "mcp.json", "mcp.schema.json"))
            )
        skills = sorted(path for path in (plugin / "skills").iterdir() if path.is_dir())
        checks += [(skill, validate_skill(skill)) for skill in skills]
        for path, errors in checks:
            for error in errors:
                print(f"error: {path}: {error}")
            failures += len(errors)
        print(f"{plugin}: plugin.json, mcp.json and {len(skills)} skills checked")
    if failures:
        print(f"{failures} error(s)")
        return 1
    print("valid")
    return 0


if __name__ == "__main__":
    sys.exit(main())
