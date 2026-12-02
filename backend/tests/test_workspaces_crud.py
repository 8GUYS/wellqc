"""
Tests for Company Workspaces (Organization) CRUD and Client Invites CRUD.
Covers both self-service ORG_ADMIN (/api/organization) and platform ADMIN (/api/admin/organizations & /api/admin/invites).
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

TEST_DB_URL = "sqlite:///./test_workspaces_crud.db"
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
    app.dependency_overrides[get_db] = override_get_db
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        yield c
    Base.metadata.drop_all(bind=engine)
    app.dependency_overrides.pop(get_db, None)
    engine.dispose()
    if os.path.exists("./test_workspaces_crud.db"):
        try:
            os.remove("./test_workspaces_crud.db")
        except OSError:
            pass


def make_user(db, role="USER", tier="TEAM"):
    uid = f"usr_{uuid.uuid4().hex[:10]}"
    user = User(
        id=uid,
        name=f"Eng {uid[:6]}",
        email=f"{uid}@operator.com",
        passwordHash=hash_password("Pass1234!"),
        role=role,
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


def test_self_service_workspace_crud_and_invite_revoke(client):
    db = TestingSessionLocal()
    try:
        owner = make_user(db, role="USER", tier="TEAM")
        cookies = cookie_for(owner)

        # 1. Create workspace
        r_create = client.post("/api/organization/create", json={"name": "Seplat Subsurface"}, cookies=cookies)
        assert r_create.status_code == 201, r_create.text

        # 2. Rename workspace
        r_patch = client.patch("/api/organization", json={"name": "Seplat Energy PLC"}, cookies=cookies)
        assert r_patch.status_code == 200, r_patch.text
        assert r_patch.json()["organization"]["name"] == "Seplat Energy PLC"

        # 3. Invite teammate & revoke invite
        r_inv = client.post("/api/organization/invite", json={"email": "teammate@seplat.com"}, cookies=cookies)
        assert r_inv.status_code == 201, r_inv.text
        inv_id = r_inv.json()["invite"]["id"]

        r_rev = client.delete(f"/api/organization/invites/{inv_id}", cookies=cookies)
        assert r_rev.status_code == 200, r_rev.text

        # 4. Disband workspace
        r_del = client.delete("/api/organization", cookies=cookies)
        assert r_del.status_code == 200, r_del.text

        r_me = client.get("/api/organization/me", cookies=cookies)
        assert r_me.status_code == 200
        assert r_me.json()["organization"] is None
    finally:
        db.close()


def test_admin_organizations_and_invites_crud(client):
    db = TestingSessionLocal()
    try:
        admin = make_user(db, role="ADMIN", tier="ENTERPRISE")
        eng = make_user(db, role="USER", tier="FREE")
        cookies = cookie_for(admin)

        # 1. Create organization via Admin API
        r_create = client.post(
            "/api/admin/organizations",
            json={"name": "NNPC Exploration", "planTier": "TEAM", "maxSeats": 10, "ownerEmail": eng.email},
            cookies=cookies,
        )
        assert r_create.status_code == 201, r_create.text
        org_id = r_create.json()["organization"]["id"]

        # 2. List organizations
        r_list = client.get("/api/admin/organizations", cookies=cookies)
        assert r_list.status_code == 200
        orgs = r_list.json()["organizations"]
        assert any(o["id"] == org_id and o["seatsUsed"] == 1 for o in orgs)

        # 3. Update organization tier & seats
        r_upd = client.patch(
            f"/api/admin/organizations/{org_id}",
            json={"name": "NNPC Exploration Ltd", "planTier": "ENTERPRISE", "maxSeats": 50},
            cookies=cookies,
        )
        assert r_upd.status_code == 200, r_upd.text
        assert r_upd.json()["organization"]["planTier"] == "ENTERPRISE"
        assert r_upd.json()["organization"]["maxSeats"] == 50

        # 4. Create & PATCH (extend) client invite
        r_inv = client.post(
            "/api/admin/invites",
            json={"email": "client@nnpc.com", "company": "NNPC Exploration Ltd", "planTier": "TEAM", "maxSeats": 10},
            cookies=cookies,
        )
        assert r_inv.status_code == 200, r_inv.text
        inv_id = r_inv.json()["invite"]["id"]

        r_ext = client.patch(
            f"/api/admin/invites/{inv_id}",
            json={"expiryDays": 14, "planTier": "ENTERPRISE", "reactivate": True},
            cookies=cookies,
        )
        assert r_ext.status_code == 200, r_ext.text
        assert r_ext.json()["invite"]["planTier"] == "ENTERPRISE"

        # 5. Delete organization
        r_del = client.delete(f"/api/admin/organizations/{org_id}", cookies=cookies)
        assert r_del.status_code == 200, r_del.text
    finally:
        db.close()
