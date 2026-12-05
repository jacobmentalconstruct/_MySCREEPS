"""Screeps REST API client — rate-limited, token auth, GET + POST.

Security constraints (non-negotiable):
- Token read from SCREEPS_TOKEN env var only. Never logged, never written to
  any output file, never accepted as a command-line argument.
- No credential caching across runs.
- 500ms minimum gap between requests (conservative vs 120/min global cap).
- Retry on 429 using Retry-After or X-RateLimit-Reset, capped at 3 attempts.
"""
from __future__ import annotations

import base64
import gzip
import json
import os
import time
from typing import Any

import httpx

BASE_URL = "https://screeps.com"


class ScreepsAuthError(Exception):
    """Token missing or rejected."""


class ScreepsRateLimitError(Exception):
    """Rate limit exhausted after retries."""


class ScreepsClient:
    def __init__(
        self,
        token: str,
        shard: str = "shard1",
        min_gap: float = 0.5,
        retries: int = 3,
    ):
        self._token = token
        self.shard = shard
        self._min_gap = min_gap
        self._retries = retries
        self._last_request: float = 0.0

    # ── Public API methods ────────────────────────────────────────────────

    def get_room_terrain(self, room: str) -> dict:
        """GET /api/game/room-terrain?room=...&shard=...&encoded=1"""
        return self._get("/api/game/room-terrain", {
            "room": room,
            "shard": self.shard,
            "encoded": "1",
        })

    def get_map_stats(self, rooms: list[str]) -> dict:
        """POST /api/game/map-stats — owner/RCL/level for a batch of rooms."""
        return self._post("/api/game/map-stats", {
            "rooms": rooms,
            "shard": self.shard,
            "statName": "owner0",
        })

    def get_memory_segment(self, segment: int, *, user: str | None = None) -> str:
        """GET /api/user/memory-segment?segment=...&shard=...

        If user is provided, reads that user's public segment.
        Returns the raw segment string (may be empty).
        """
        params: dict[str, Any] = {"segment": str(segment), "shard": self.shard}
        if user is not None:
            params["user"] = user
        result = self._get("/api/user/memory-segment", params)
        return result.get("data", "") or ""

    def get_user_memory(self, path: str = "") -> Any:
        """GET /api/user/memory?shard=...&path=...

        Returns the decoded value at path (or the whole Memory tree if path
        is empty), or None if the path is unset. The raw response's "data"
        field is "gz:<base64 of gzip of JSON.stringify(value)>" — confirmed
        empirically (see tools/PLAYER_SURFACE_PROPOSAL.md §3), not a plain
        JSON value, so every caller needs this decode; it is not optional.
        """
        params: dict[str, Any] = {"shard": self.shard}
        if path:
            params["path"] = path
        result = self._get("/api/user/memory", params)
        data = result.get("data")
        if not data:
            return None
        if isinstance(data, str) and data.startswith("gz:"):
            raw = gzip.decompress(base64.b64decode(data[3:]))
            return json.loads(raw)
        return data

    def post_user_memory(self, path: str, value: Any) -> dict:
        """POST /api/user/memory — writes value at path.

        Not applied synchronously: the engine queues it as a console-style
        expression (Memory[path] = value) that only takes effect once the
        account's room has actually ticked since this call — confirmed
        empirically, not a fixed delay. value: None clears the path.
        """
        return self._post("/api/user/memory", {
            "shard": self.shard,
            "path": path,
            "value": value,
        })

    # ── Internal request machinery ────────────────────────────────────────

    def _get(self, route: str, params: dict[str, Any] | None = None) -> Any:
        url = BASE_URL + route
        for attempt in range(self._retries):
            self._pace()
            try:
                resp = httpx.get(
                    url,
                    params=params,
                    headers=self._headers(),
                    timeout=30.0,
                    follow_redirects=False,
                )
            except httpx.TransportError as exc:
                if attempt == self._retries - 1:
                    raise ValueError(f"GET {route} failed: {exc}") from exc
                time.sleep(1.0 * (attempt + 1))
                continue

            self._last_request = time.monotonic()

            if resp.status_code == 401:
                raise ScreepsAuthError("Token rejected (401)")
            if resp.status_code == 429:
                wait = self._rate_limit_wait(resp)
                if attempt == self._retries - 1:
                    raise ScreepsRateLimitError(f"Rate limited on GET {route}")
                time.sleep(wait)
                continue
            if resp.status_code >= 400:
                raise ValueError(f"GET {route} failed: HTTP {resp.status_code}")

            try:
                return resp.json()
            except Exception as exc:
                raise ValueError(f"GET {route} returned malformed JSON") from exc

        raise ValueError(f"GET {route} failed after {self._retries} attempts")

    def _post(self, route: str, body: Any) -> Any:
        url = BASE_URL + route
        for attempt in range(self._retries):
            self._pace()
            try:
                resp = httpx.post(
                    url,
                    json=body,
                    headers=self._headers(),
                    timeout=30.0,
                    follow_redirects=False,
                )
            except httpx.TransportError as exc:
                if attempt == self._retries - 1:
                    raise ValueError(f"POST {route} failed: {exc}") from exc
                time.sleep(1.0 * (attempt + 1))
                continue

            self._last_request = time.monotonic()

            if resp.status_code == 401:
                raise ScreepsAuthError("Token rejected (401)")
            if resp.status_code == 429:
                wait = self._rate_limit_wait(resp)
                if attempt == self._retries - 1:
                    raise ScreepsRateLimitError(f"Rate limited on POST {route}")
                time.sleep(wait)
                continue
            if resp.status_code >= 400:
                raise ValueError(f"POST {route} failed: HTTP {resp.status_code}")

            try:
                return resp.json()
            except Exception as exc:
                raise ValueError(f"POST {route} returned malformed JSON") from exc

        raise ValueError(f"POST {route} failed after {self._retries} attempts")

    def _headers(self) -> dict[str, str]:
        return {
            "X-Token": self._token,
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    def _pace(self) -> None:
        gap = self._min_gap - (time.monotonic() - self._last_request)
        if gap > 0:
            time.sleep(gap)

    @staticmethod
    def _rate_limit_wait(resp: httpx.Response) -> float:
        retry_after = resp.headers.get("Retry-After")
        if retry_after:
            try:
                return max(1.0, float(retry_after))
            except ValueError:
                pass
        reset = resp.headers.get("X-RateLimit-Reset")
        if reset:
            try:
                wait = float(reset) - time.time()
                return max(1.0, wait)
            except ValueError:
                pass
        return 5.0


def token_from_env() -> str:
    """Read SCREEPS_TOKEN from environment. Raises ScreepsAuthError if missing."""
    raw = os.environ.get("SCREEPS_TOKEN", "").strip()
    if not raw:
        raise ScreepsAuthError(
            "SCREEPS_TOKEN environment variable is not set. "
            "Set it before running: set SCREEPS_TOKEN=your_token"
        )
    return raw
