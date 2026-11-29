"""
Company Workspaces (Organization Multi-Tenancy) Helpers.

Provides shared, backward-compatible tenant resolution so invited teammates
from the same petroleum operating company automatically share wells, LAS files,
analytics, and custom mnemonic alias dictionaries—while solo users remain
strictly isolated to their own account.
"""

import re
from typing import Optional
from sqlalchemy import or_
from sqlalchemy.orm import Session
from backend.app.core.security import normalize_role
from backend.app.models.models import CustomAlias, Organization, User, Well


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

    org = db.query(Organization).filter(Organization.slug == slug).first()
    if org:
        # Upgrade seat cap / tier if a newer invite grants higher capacity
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
    if getattr(user, "organizationId", None):
        return or_(
            Well.organizationId == user.organizationId,
            Well.ownerId == user.id,
        )
    return Well.ownerId == user.id


def can_access_well(user: User, well: Well) -> bool:
    """Return True if `user` may view/operate on `well` (platform admin, owner, or same org)."""
    if normalize_role(user.role) == "ADMIN":
        return True
    if well.ownerId == user.id:
        return True
    user_org = getattr(user, "organizationId", None)
    well_org = getattr(well, "organizationId", None)
    if user_org and well_org and user_org == well_org:
        return True
    return False


def alias_access_filter(user: Optional[User]):
    """Returns a SQLAlchemy filter expression for CustomAlias entries visible to `user`."""
    user_id = user.id if user else "anonymous"
    user_email = user.email if user else ""
    conditions = [CustomAlias.userId == user_id]
    if user_email:
        conditions.append(CustomAlias.userEmail == user_email)
    user_org = getattr(user, "organizationId", None) if user else None
    if user_org:
        conditions.append(CustomAlias.organizationId == user_org)
    return or_(*conditions)
