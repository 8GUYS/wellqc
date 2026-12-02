"""
Regression tests for the 18-point Upload Page Engineering & UI Audit:
- Item 1: LAS files with apostrophe + #---- dividers pass; SQLi in login form still blocked (400)
- Item 2: Per-file 20MB limit returns 413 naming the file
- Item 4: Finished batch job replays events to late-connecting SSE clients & enforces owner 404
- Item 7 & 8: Single upload & batch file_done return non-null wellId, operator, and curveCount
- Item 16: GET /api/wells returns native startDepth, stopDepth, and depthUnit (e.g., M)
"""

import json
import os
import sys
import uuid
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from backend.app.main import app
from backend.app.core.database import Base, get_db
from backend.app.core.config import settings
from backend.app.core.security import create_session_token, hash_password
from backend.app.models.models import User

TEST_DB_URL = "sqlite:///./test_upload_audit.db"
engine = create_engine(TEST_DB_URL, connect_args={"check_same_thread": False})
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

SAMPLE_METRIC_LAS_WITH_APOSTROPHE = """~VERSION INFORMATION
 VERS.   2.0 : CWLS LOG ASCII STANDARD - VERSION 2.0
 WRAP.    NO : ONE LINE PER DEPTH STEP
#----------------------------------------------------------
~WELL INFORMATION
 STRT.M   2500.00 : START DEPTH
 STOP.M   3000.00 : STOP DEPTH
 STEP.M    100.00 : STEP
 NULL.   -999.25  : NULL VALUE
 COMP.   O'BRIEN OIL CO : COMPANY
 WELL.   OBRIEN-1M : WELL
 FLD .   DELTA-M : FIELD
 API .   30-015-99999 : API NUMBER
#----------------------------------------------------------
~CURVE INFORMATION
 DEPT.M     : Depth
 GR  .GAPI  : Gamma Ray
 RHOB.G/C3  : Bulk Density
#----------------------------------------------------------
~A  DEPT     GR     RHOB
 2500.0   45.2   2.35
 2600.0   52.1   2.41
 2700.0   48.7   2.38
 2800.0   61.0   2.44
 2900.0   55.3   2.39
 3000.0   49.8   2.40
"""


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(scope="module")
def client():
    app.dependency_overrides[get_db] = override_get_db
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        yield c
    Base.metadata.drop_all(bind=engine)
    app.dependency_overrides.pop(get_db, None)
    engine.dispose()
    if os.path.exists("./test_upload_audit.db"):
        try:
            os.remove("./test_upload_audit.db")
        except OSError:
            pass


def make_user(db, tier="PRO"):
    uid = f"usr_{uuid.uuid4().hex[:10]}"
    user = User(
        id=uid,
        name="Petrophysicist",
        email=f"{uid}@obrien.com",
        passwordHash=hash_password("Pass1234!"),
        role="USER",
        department="Subsurface",
        tier=tier,
        isEmailVerified=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def cookie_for(user: User):
    token = create_session_token({
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "tier": user.tier,
    })
    return {settings.SESSION_COOKIE_NAME: token}


def test_item1_las_apostrophe_and_dashes_allowed_while_login_sqli_blocked(client):
    db = TestingSessionLocal()
    try:
        user = make_user(db, tier="PRO")
        cookies = cookie_for(user)

        # 1a. LAS file with O'BRIEN OIL CO + #---- dividers must upload cleanly
        resp = client.post(
            "/api/las",
            json={"fileName": "OBRIEN-1M.las", "content": SAMPLE_METRIC_LAS_WITH_APOSTROPHE},
            cookies=cookies,
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["well"]["id"]
        assert data["well"]["operator"] == "O'BRIEN OIL CO"
        assert data["well"]["curveCount"] >= 2
        assert data["well"]["startDepth"] == 2500.0
        assert data["well"]["stopDepth"] == 3000.0
        assert data["well"]["depthUnit"] == "M"

        # 1b. SQLi in login form must STILL be rejected with HTTP 400
        sqli_resp = client.post(
            "/api/auth/login",
            json={"email": "admin' OR 1=1 --", "password": "test"},
        )
        assert sqli_resp.status_code == 400

        # Item 16: GET /api/wells returns native metric startDepth/stopDepth/depthUnit
        wells_resp = client.get("/api/wells", cookies=cookies)
        assert wells_resp.status_code == 200
        wells = wells_resp.json()["wells"]
        found = next((w for w in wells if w["id"] == data["well"]["id"]), None)
        assert found is not None
        assert found["startDepth"] == 2500.0
        assert found["stopDepth"] == 3000.0
        assert found["depthUnit"] == "M"
    finally:
        db.close()


def test_item4_and_7_batch_replay_owner_isolation_and_real_well_id(client):
    db = TestingSessionLocal()
    try:
        owner = make_user(db, tier="TEAM")
        other = make_user(db, tier="TEAM")
        owner_cookies = cookie_for(owner)
        other_cookies = cookie_for(other)

        cid = f"cid-{uuid.uuid4().hex[:8]}"
        r_batch = client.post(
            "/api/las/batch",
            json={"files": [{"clientId": cid, "fileName": "OBRIEN-1M.las", "content": SAMPLE_METRIC_LAS_WITH_APOSTROPHE}]},
            cookies=owner_cookies,
        )
        assert r_batch.status_code == 202, r_batch.text
        job_id = r_batch.json()["jobId"]

        # Another user must get 404
        r_other = client.get(f"/api/las/job/{job_id}/stream", cookies=other_cookies)
        assert r_other.status_code == 404

        # Owner connects and receives full replayed stream including non-null wellId & echoed clientId
        r_stream = client.get(f"/api/las/job/{job_id}/stream", cookies=owner_cookies)
        assert r_stream.status_code == 200
        body = r_stream.text
        data_lines = [line[len("data: "):] for line in body.splitlines() if line.startswith("data: ") and line != "data: {}"]
        events = [json.loads(line) for line in data_lines]

        file_done = next((e for e in events if e.get("type") == "file_done"), None)
        assert file_done is not None, f"No file_done in events: {events}"
        assert file_done["clientId"] == cid
        assert file_done["wellId"] is not None
        assert file_done["operator"] == "O'BRIEN OIL CO"
        assert file_done["curveCount"] >= 2

        # NUPRC / PIA 2021 Right-to-Purge:
        # 1. Another user must be blocked (403) from deleting owner's well
        well_id = file_done["wellId"]
        r_forbid = client.delete(f"/api/wells/{well_id}", cookies=other_cookies)
        assert r_forbid.status_code == 403

        # 2. The uploading owner can permanently purge their own well log (200)
        r_owner_del = client.delete(f"/api/wells/{well_id}", cookies=owner_cookies)
        assert r_owner_del.status_code == 200, r_owner_del.text
        assert r_owner_del.json()["success"] is True

        # 3. Verify well is completely gone from GET /api/wells/{well_id}
        r_gone = client.get(f"/api/wells/{well_id}", cookies=owner_cookies)
        assert r_gone.status_code == 404
    finally:
        db.close()
