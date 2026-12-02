"""
Company Workspaces (Organization Multi-Tenancy) Helpers.

Provides shared, backward-compatible tenant resolution so invited teammates
from the same petroleum operating company automatically share wells, LAS files,
analytics, and custom mnemonic alias dictionaries—while solo users remain
strictly isolated to their own account and unmigrated databases never crash.
"""

import re
from typing import Optional
from sqlalchemy import or_
from sqlalchemy.orm import Session
from backend.app.core.security import normalize_role
from backend.app.models.models import CustomAlias, Organization, User, Well

_ORG_SCHEMA_READY: bool = False


def set_org_schema_ready(ready: bool) -> None:
    global _ORG_SCHEMA_READY
    _ORG_SCHEMA_READY = bool(ready)


def is_org_schema_ready() -> bool:
    return _ORG_SCHEMA_READY


def safe_user_org_id(user: Optional[User]) -> Optional[str]:
    """Read user.organizationId only when the DB schema has been migrated."""
    if not user or not _ORG_SCHEMA_READY:
        return None
    try:
        return getattr(user, "organizationId", None)
    except Exception:
        return None


def safe_user_org_role(user: Optional[User]) -> str:
    if not user or not _ORG_SCHEMA_READY:
        return "MEMBER"
    try:
        return getattr(user, "orgRole", None) or "MEMBER"
    except Exception:
        return "MEMBER"


def slugify_org_name(name: str) -> str:
    clean = (name or "").strip().lower()
    slug = re.sub(r"[^a-z0-9]+", "-", clean).strip("-")
    return slug or "workspace"


def get_or_create_organization(
    db: Session,
    name: str,
    plan_tier: str = "PRO",
    max_seats: int = 10,
) -> Organization:
    """Find an existing Organization by normalized slug or create a new Company Workspace."""
    clean_name = (name or "").strip()[:150]
    slug = slugify_org_name(clean_name)

    org = (
        db.query(Organization)
        .filter(or_(Organization.slug == slug, Organization.name == clean_name))
        .first()
    )
    if org:
        if max_seats and (org.maxSeats or 1) < max_seats:
            org.maxSeats = max_seats
        if plan_tier and plan_tier.upper() == "ENTERPRISE" and (org.planTier or "").upper() != "ENTERPRISE":
            org.planTier = "ENTERPRISE"
        return org

    org = Organization(
        name=clean_name,
        slug=slug,
        planTier=(plan_tier or "PRO").upper(),
        maxSeats=max(1, max_seats or 10),
    )
    db.add(org)
    db.flush()
    return org


def well_access_filter(user: User):
    """
    Returns a SQLAlchemy filter expression for Wells accessible to `user`,
    or `None` if `user` is a platform ADMIN (full visibility).
    """
    if normalize_role(user.role) == "ADMIN":
        return None
    user_org = safe_user_org_id(user)
    if user_org:
        return or_(
            Well.organizationId == user_org,
            Well.ownerId == user.id,
        )
    return Well.ownerId == user.id


def can_access_well(user: User, well: Well) -> bool:
    """Return True if `user` may view/operate on `well` (platform admin, owner, or same org)."""
    if normalize_role(user.role) == "ADMIN":
        return True
    if well.ownerId == user.id:
        return True
    user_org = safe_user_org_id(user)
    if user_org:
        try:
            well_org = getattr(well, "organizationId", None)
            if well_org and user_org == well_org:
                return True
        except Exception:
            pass
    return False


def alias_access_filter(user: Optional[User]):
    """Returns a SQLAlchemy filter expression for CustomAlias entries visible to `user`."""
    user_id = user.id if user else "anonymous"
    user_email = user.email if user else ""
    conditions = [CustomAlias.userId == user_id]
    if user_email:
        conditions.append(CustomAlias.userEmail == user_email)
    user_org = safe_user_org_id(user)
    if user_org:
        conditions.append(CustomAlias.organizationId == user_org)
    return or_(*conditions)
