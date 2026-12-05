"""Shared Screeps API token source for all Python tooling.

Checks SCREEPS_TOKEN in the environment first; if unset, falls back to
parsing it out of tools/capture_config.bat — the existing gitignored,
never-committed file that already holds it for the .bat-based capture
workflow. This is a single read of one line's value: the batch file is
never executed or sourced, only its SCREEPS_TOKEN assignment is parsed
with a regular expression. One canonical source, no second copy of the
secret, nothing to keep in sync between the two.

Security constraints (same as screeps_api.py):
- Never logged, never written to any output file.
- Never accepted as a command-line argument.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

CONFIG_PATH = Path(__file__).parent / "capture_config.bat"
_TOKEN_RE = re.compile(r'SCREEPS_TOKEN=([^"\r\n]+)')


class TokenSourceError(Exception):
    """No usable token found in the environment or capture_config.bat."""


def load_token() -> str:
    env_token = os.environ.get("SCREEPS_TOKEN", "").strip()
    if env_token:
        return env_token

    if not CONFIG_PATH.exists():
        raise TokenSourceError(
            "SCREEPS_TOKEN is not set, and tools/capture_config.bat does not exist. "
            "Set the environment variable, or copy and edit capture_config.bat."
        )

    content = CONFIG_PATH.read_text(encoding="utf-8", errors="replace")
    match = _TOKEN_RE.search(content)
    if not match:
        raise TokenSourceError("No SCREEPS_TOKEN assignment found in capture_config.bat.")

    token = match.group(1).strip()
    if not token or token == "PASTE_YOUR_TOKEN_HERE":
        raise TokenSourceError(
            "capture_config.bat has no real token set (placeholder or empty)."
        )
    return token
