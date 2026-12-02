"""
job_store.py — In-memory async job registry with numbered event replay for SSE workers.

Design decisions:
- Each batch upload creates one Job keyed by a UUID job_id and bound to `owner_id`.
- Instead of a destructive one-shot Queue, events are appended to a numbered log so:
  1. Fast jobs that finish before the browser opens EventSource still replay every event.
  2. Browser reconnects with `Last-Event-ID` resume cleanly without losing updates.
- Finished jobs are retained for 5 minutes (JOB_FINISHED_TTL_SECONDS); unfinished jobs
  expire after 1 hour (JOB_UNFINISHED_TTL_SECONDS) as a safety net.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

# ── Constants ────────────────────────────────────────────────────────────────
JOB_FINISHED_TTL_SECONDS   = 300   # 5 minutes after completion
JOB_UNFINISHED_TTL_SECONDS = 3600  # 1 hour safety net for stalled jobs
MAX_EVENTS_PER_JOB         = 512   # bounded memory per job

# ── Data model ───────────────────────────────────────────────────────────────


@dataclass
class Job:
    job_id:       str
    total:        int
    owner_id:     Optional[str] = None
    user_id:      Optional[str] = None
    created_at:   float = field(default_factory=time.monotonic)
    finished:     bool = False
    finished_at:  Optional[float] = None
    completed_at: Optional[float] = None
    events:       List[Tuple[int, Dict[str, Any]]] = field(default_factory=list)
    condition:    asyncio.Condition = field(init=False)

    def __post_init__(self) -> None:
        self.condition = asyncio.Condition()

    def is_expired(self) -> bool:
        now = time.monotonic()
        if self.finished and self.finished_at is not None:
            return (now - self.finished_at) > JOB_FINISHED_TTL_SECONDS
        return (now - self.created_at) > JOB_UNFINISHED_TTL_SECONDS


# ── Registry (module-level singleton) ────────────────────────────────────────

_jobs: Dict[str, Job] = {}
_lock: asyncio.Lock = asyncio.Lock()


async def create_job(
    total: int,
    owner_id: Optional[str] = None,
    user_id: Optional[str] = None,
) -> str:
    """Create a new job for `total` files owned by `owner_id`/`user_id`. Returns the job_id."""
    _evict_expired()
    effective_owner = owner_id if owner_id is not None else user_id
    job_id = str(uuid.uuid4())
    async with _lock:
        _jobs[job_id] = Job(
            job_id=job_id,
            total=total,
            owner_id=effective_owner,
            user_id=effective_owner,
        )
    return job_id


def get_job(job_id: str, owner_id: Optional[str] = None) -> Optional[Job]:
    """Return the Job or None if unknown, expired, or owned by a different user."""
    _evict_expired()
    job = _jobs.get(job_id)
    if job is None:
        return None
    if owner_id is not None and job.owner_id is not None and job.owner_id != owner_id:
        return None
    return job


async def push_event(job_id: str, event: Dict[str, Any]) -> Optional[int]:
    """Append one numbered SSE event dict to the job's log and wake listeners."""
    job = _jobs.get(job_id)
    if job is None:
        return None
    async with job.condition:
        seq = (job.events[-1][0] + 1) if job.events else 1
        job.events.append((seq, event))
        if len(job.events) > MAX_EVENTS_PER_JOB:
            job.events = job.events[-MAX_EVENTS_PER_JOB:]
        job.condition.notify_all()
        return seq


async def close_job(job_id: str) -> None:
    """Mark the job finished and wake all listeners; keep it for replay until TTL."""
    job = _jobs.get(job_id)
    if job is None:
        return
    async with job.condition:
        now = time.monotonic()
        job.finished = True
        job.finished_at = now
        job.completed_at = now
        job.condition.notify_all()


def _evict_expired() -> None:
    """Remove expired jobs (called on create/get)."""
    expired = [jid for jid, j in _jobs.items() if j.is_expired()]
    for jid in expired:
        _jobs.pop(jid, None)
