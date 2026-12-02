"""Tests for SSE batch job ownership and delayed eviction hardening."""

from types import SimpleNamespace
import pytest
from fastapi.testclient import TestClient

from backend.app.services import job_store


@pytest.mark.asyncio
async def test_job_store_retains_completed_job_until_done_ttl():
    job_id = await job_store.create_job(total=1, user_id="user-1")
    await job_store.push_event(job_id, {"type": "batch_complete", "total": 1})
    await job_store.close_job(job_id)

    job = job_store.get_job(job_id)
    assert job is not None
    assert job.user_id == "user-1"
    assert job.completed_at is not None
    assert not job.is_expired()


def test_stream_job_denies_non_owner():
    from backend.app.main import app
    from backend.app.core.dependencies import get_current_user

    import asyncio
    job_id = asyncio.run(job_store.create_job(total=1, user_id="owner-user"))

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="other-user", role="USER"
    )
    try:
        with TestClient(app) as client:
            resp = client.get(f"/api/las/job/{job_id}/stream")
            assert resp.status_code == 404
    finally:
        app.dependency_overrides.clear()
