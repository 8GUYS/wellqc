"""
Security Hardening Regression Tests:
- Verifies all previously unauthenticated LAS & Standardisation endpoints reject
  anonymous requests with HTTP 401.
- Verifies authenticated users retain access to standardisation aliases.
- Verifies defense-in-depth OWASP security headers are attached to responses.
- Verifies SQLi payloads in auth requests are rejected with HTTP 400.
"""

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

TEST_DB_PATH = os.path.abspath("./test_security_hardening.db")
TEST_DB_URL = f"sqlite:///{TEST_DB_PATH}"
engine = create_engine(TEST_DB_URL, connect_args={"check_same_thread": False})
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(scope="module")
def client():
    prev_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override_get_db
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        yield c
    Base.metadata.drop_all(bind=engine)
    engine.dispose()
    if prev_override is not None:
        app.dependency_overrides[get_db] = prev_override
    else:
        app.dependency_overrides.pop(get_db, None)
    if os.path.exists(TEST_DB_PATH):
        try:
            os.remove(TEST_DB_PATH)
        except OSError:
            pass


@pytest.fixture(scope="module")
def auth_cookie(client):
    db = TestingSessionLocal()
    try:
        user = User(
            id=str(uuid.uuid4()),
            email=f"sec-test-{uuid.uuid4().hex[:8]}@wellqc.test",
            name="Security Tester",
            passwordHash=hash_password("StrongPass!123"),
            tier="PRO",
            role="USER",
            isEmailVerified=True,
        )
        db.add(user)
        db.commit()
        token = create_session_token(
            {
                "id": user.id,
                "email": user.email,
                "name": user.name,
                "role": user.role,
                "tier": user.tier,
            }
        )
        return {settings.SESSION_COOKIE_NAME: token}
    finally:
        db.close()


@pytest.mark.parametrize(
    "method,path,payload",
    [
        ("GET", "/api/standardisation/curves", None),
        ("GET", "/api/standardisation/aliases", None),
        ("POST", "/api/standardisation/aliases", {"alias": "GR_X", "standardMnemonic": "GR"}),
        ("PUT", "/api/standardisation/aliases", {"standardMnemonic": "GR", "oldAlias": "GR_X", "newAlias": "GR_Y"}),
        ("DELETE", "/api/standardisation/aliases", {"standardMnemonic": "GR", "alias": "GR_X"}),
    ],
)
def test_standardisation_endpoints_require_auth(client, method, path, payload):
    client.cookies.clear()
    res = client.request(method, path, json=payload)
    assert res.status_code == 401, f"{method} {path} returned {res.status_code}, expected 401"


@pytest.mark.parametrize(
    "path,payload",
    [
        ("/api/las/analyze", {"rawContent": ""}),
        ("/api/las/qa", {"rawContent": ""}),
        ("/api/las/clean", {"rawContent": ""}),
        ("/api/las/diagnose", {"data": {"DEPT": [1.0], "GR": [50.0]}}),
        ("/api/las/impute", {"data": {"DEPT": [1.0], "GR": [None]}, "method": "linear"}),
        ("/api/las/benchmark", {"data": {"DEPT": [1.0], "GR": [50.0]}}),
        ("/api/las/drop-rows", {"data": {"DEPT": [1.0], "GR": [None]}}),
        ("/api/las", {"rawContent": ""}),
    ],
)
def test_las_endpoints_require_auth(client, path, payload):
    client.cookies.clear()
    res = client.post(path, json=payload)
    assert res.status_code == 401, f"POST {path} returned {res.status_code}, expected 401"


def test_authenticated_user_can_read_standardisation_aliases(client, auth_cookie):
    res = client.get("/api/standardisation/aliases", cookies=auth_cookie)
    assert res.status_code == 200
    body = res.json()
    assert "aliases" in body or isinstance(body, list)


def test_owasp_security_headers_present(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"
    assert res.headers.get("X-XSS-Protection") == "1; mode=block"
    assert "Permissions-Policy" in res.headers
    assert "camera=()" in res.headers["Permissions-Policy"]
    assert res.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"
    assert "x-powered-by" not in res.headers
    assert "server" not in res.headers


def test_sqli_payload_blocked_on_login(client):
    client.cookies.clear()
    res = client.post(
        "/api/auth/login",
        json={"email": "admin' OR '1'='1' --", "password": "test"},
    )
    assert res.status_code == 400


def test_ndpa_data_export_and_account_erasure(client):
    # 1. Anonymous requests must be rejected with 401
    client.cookies.clear()
    assert client.get("/api/user/data-export").status_code == 401
    assert client.request("DELETE", "/api/user/account", json={"confirmation": "DELETE"}).status_code == 401

    # 2. Create a disposable user to test export & self-erasure
    db = TestingSessionLocal()
    try:
        uid = str(uuid.uuid4())
        user = User(
            id=uid,
            email=f"ndpa-{uid[:8]}@wellqc.test",
            name="NDPA Test User",
            passwordHash=hash_password("StrongPass!123"),
            tier="PRO",
            role="USER",
            isEmailVerified=True,
        )
        db.add(user)
        db.commit()
        token = create_session_token(
            {
                "id": user.id,
                "email": user.email,
                "name": user.name,
                "role": user.role,
                "tier": user.tier,
            }
        )
        cookies = {settings.SESSION_COOKIE_NAME: token}
    finally:
        db.close()

    # 3. Data export returns structured NDPA/GDPR JSON
    exp_res = client.get("/api/user/data-export", cookies=cookies)
    assert exp_res.status_code == 200
    exp_data = exp_res.json()
    assert "NDPA 2023" in exp_data["complianceStandards"]
    assert exp_data["profile"]["email"].startswith("ndpa-")
    assert isinstance(exp_data["wells"], list)
    assert isinstance(exp_data["customAliases"], list)

    # 4. Account deletion rejects wrong confirmation
    bad_del = client.request("DELETE", "/api/user/account", json={"confirmation": "nope"}, cookies=cookies)
    assert bad_del.status_code == 400

    # 5. Account deletion succeeds with "DELETE" and erases user from DB
    ok_del = client.request("DELETE", "/api/user/account", json={"confirmation": "DELETE"}, cookies=cookies)
    assert ok_del.status_code == 200
    assert ok_del.json()["success"] is True

    # 6. Deleted user can no longer access protected endpoints
    post_del = client.get("/api/user/data-export", cookies=cookies)
    assert post_del.status_code == 401
