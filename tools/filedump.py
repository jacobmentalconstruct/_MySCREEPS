"""filedump.py — generate a human+AI-readable markdown snapshot of _ScreepsBRAIN.

Outputs a single .md file with a file tree and every tracked source module,
suitable for pasting into an AI code-review context.

Usage:
    python tools/filedump.py [--output PATH]

Default output: ./_ScreepsBRAIN_project_filedump.md
Only files tracked by git are included (uses `git ls-files`).
sys.epoch.js is gitignored live-tuning; it is noted but not embedded.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).parent.parent.resolve()

# JS extensions map to these fenced-code language tags.
_LANG = {
    ".js": "js",
    ".py": "python",
    ".md": "markdown",
    ".bat": "bat",
    ".json": "json",
    ".txt": "text",
}

# Files to skip even if tracked — secrets or noise.
_SKIP = {
    "tools/capture_config.bat",
}


def git_ls_files() -> list[Path]:
    result = subprocess.run(
        ["git", "ls-files"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    paths = []
    for line in result.stdout.splitlines():
        p = Path(line)
        if str(p) in _SKIP:
            continue
        paths.append(p)
    return sorted(paths)


def build_tree(paths: list[Path]) -> str:
    dirs: dict[str, list[str]] = {}
    for p in paths:
        parent = str(p.parent) if str(p.parent) != "." else "(root)"
        dirs.setdefault(parent, []).append(p.name)
    lines = []
    for d in sorted(dirs):
        lines.append(f"  {d}/")
        for name in sorted(dirs[d]):
            lines.append(f"    {name}")
    return "\n".join(lines)


def render_file(rel: Path) -> str:
    abs_path = ROOT / rel
    lang = _LANG.get(rel.suffix, "text")
    try:
        content = abs_path.read_text(encoding="utf-8")
    except Exception as exc:
        content = f"(could not read: {exc})"
    return f"### `{rel}`\n\n```{lang}\n{content.rstrip()}\n```\n"


def main() -> None:
    parser = argparse.ArgumentParser(description="Dump tracked project source to markdown.")
    parser.add_argument(
        "--output",
        default=str(ROOT / "_ScreepsBRAIN_project_filedump.md"),
        help="Output path (default: _ScreepsBRAIN_project_filedump.md)",
    )
    args = parser.parse_args()

    out = Path(args.output)
    files = git_ls_files()

    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    head = f"# _ScreepsBRAIN — project filedump\n\nGenerated: {ts}\n\n"

    # Note about live-tuned file that is intentionally excluded
    epoch_note = (
        "> **`sys.epoch.js`** is gitignored live-tuning (never committed by design).\n"
        "> The reviewer will not see the operator's current epoch/role targets here;\n"
        "> share it separately if relevant.\n\n"
    )

    tree_section = f"## File tree\n\n```\n{build_tree(files)}\n```\n\n"

    sections = [head, epoch_note, tree_section, "## Source files\n\n"]
    for rel in files:
        sections.append(render_file(rel))

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(sections), encoding="utf-8")
    print(f"Wrote {len(files)} files -> {out}")
    print(f"Size: {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
