"""Atomic job phases shared in sequence by the worker and SDK subprocess."""
import time
from pathlib import Path

from .store import read_json, write_json


class PhaseProgress:
    def __init__(self, path, clock_ms=None):
        self.path = Path(path)
        self.clock_ms = clock_ms or (lambda: time.time_ns() // 1_000_000)

    def update(self, value=None, **fields):
        changes = dict(value or {})
        changes.update(fields)
        # The native child takes over after worker validation; the worker resumes
        # after the child exits. Re-read so neither loses the other's phases.
        state = read_json(self.path) if self.path.exists() else {}
        now = self.clock_ms()
        previous = state.get("phase")
        phase = changes.get("phase", previous)
        history = state.get("phase_history", [])
        if phase != previous:
            if previous is not None:
                started = state.get("phase_started_unix_ms", now)
                history.append({"phase": previous, "phase_started_unix_ms": started,
                                "finished_unix_ms": now, "elapsed_ms": max(0, now - started)})
            state["phase_started_unix_ms"] = now
        for name in ("frames", "images", "imu", "bytes"):
            if name in changes:
                # Older bridges report zeros while draining; keep collected totals.
                changes[name] = max(state.get(name, 0), changes[name])
        state.update(changes)
        state.update(phase_history=history, updated_unix_ms=now)
        write_json(self.path, state)
        return state
