"""
Company Workspaces (Organization Multi-Tenancy) API Router.

Allows engineers and ORG_ADMINs to inspect their shared operator workspace
(teammates, shared wells, shared custom aliases, seat utilization), create a
company workspace for solo accounts, and invite teammates into the same org.
"""

from datetime import datetime, timedelta, timezone
import secrets
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.core.database import get_db
from backend.app.core.dependencies import get_current_user
from backend.app.core.security import normalize_role
from backend.app.core.tenancy import (
    get_or_create_organization,
    is_org_schema_ready,
    safe_user_org_id,
    safe_user_org_role,
)
from backend.app.models.models import (
    ActivityLog,
    ClientInvite,
    CustomAlias,
    Organization,
    User,
    Well,
)

router = APIRouter(prefix="/api/organization", tags=["organization"])


class CreateWorkspaceRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=150)


class UpdateWorkspaceRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=150)


class UpdateMemberRoleRequest(BaseModel):
    orgRole: str = Field(..., description="ORG_ADMIN or MEMBER")


class InviteTeammateRequest(BaseModel):
    email: str
    contactName: Optional[str] = None
    expiryDays: Optional[int] = 7
    notes: Optional[str] = None


@router.get("/me")
def get_my_organization(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    org_id = safe_user_org_id(current_user)
    if not org_id:
        return {
            "organization": None,
            "orgRole": "SOLO",
            "canInvite": False,
            "members": [],
            "pendingInvites": [],
            "stats": {
                "wellCount": db.query(Well).filter(Well.ownerId == current_user.id).count(),
                "aliasCount": db.query(CustomAlias).filter(CustomAlias.userId == current_user.id).count(),
                "seatsUsed": 1,
                "maxSeats": 1,
            },
        }

    org = db.query(Organization).filter(Organization.id == org_id).first()
    if not org:
        return {
            "organization": None,
            "orgRole": "SOLO",
            "canInvite": False,
            "members": [],
            "pendingInvites": [],
            "stats": {"wellCount": 0, "aliasCount": 0, "seatsUsed": 1, "maxSeats": 1},
        }

    members = (
        db.query(User)
        .filter(User.organizationId == org.id)
        .order_by(User.createdAt.asc())
        .all()
    )
    well_count = db.query(Well).filter(Well.organizationId == org.id).count()
    alias_count = db.query(CustomAlias).filter(CustomAlias.organizationId == org.id).count()

    is_platform_admin = normalize_role(current_user.role) == "ADMIN"
    org_role = getattr(current_user, "orgRole", None) or "MEMBER"
    can_invite = is_platform_admin or org_role == "ORG_ADMIN"

    pending_invites = []
    if can_invite:
        now = datetime.now(timezone.utc)
        invites = (
            db.query(ClientInvite)
            .filter(
                ClientInvite.organizationId == org.id,
                ClientInvite.status == "PENDING",
            )
            .order_by(desc(ClientInvite.createdAt))
            .all()
        )
        for inv in invites:
            exp = inv.expiresAt
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            if exp < now:
                continue
            pending_invites.append(
                {
                    "id": inv.id,
                    "email": inv.email,
                    "contactName": inv.contactName or "",
                    "planTier": inv.planTier,
                    "expiresAt": inv.expiresAt.isoformat(),
                    "inviteUrl": f"/register?invite={inv.token}",
                }
            )

    return {
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
            "maxSeats": org.maxSeats,
            "createdAt": org.createdAt.isoformat() if org.createdAt else "",
        },
        "orgRole": "ORG_ADMIN" if can_invite else org_role,
        "canInvite": can_invite,
        "members": [
            {
                "id": m.id,
                "name": m.name,
                "email": m.email,
                "department": m.department or "",
                "orgRole": getattr(m, "orgRole", None) or "MEMBER",
                "tier": m.tier or "FREE",
                "avatarUrl": getattr(m, "avatarUrl", None) or "",
                "joinedAt": m.createdAt.isoformat() if m.createdAt else "",
            }
            for m in members
        ],
        "pendingInvites": pending_invites,
        "stats": {
            "wellCount": well_count,
            "aliasCount": alias_count,
            "seatsUsed": len(members),
            "maxSeats": org.maxSeats or 10,
        },
    }


@router.post("/create", status_code=status.HTTP_201_CREATED)
def create_company_workspace(
    req: CreateWorkspaceRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending in the database. Please run Prisma migrations first.",
        )
    if safe_user_org_id(current_user):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You already belong to a Company Workspace.",
        )

    clean_name = req.name.strip()
    if len(clean_name) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Company workspace name must be at least 2 characters.",
        )

    user_tier = (current_user.tier or "FREE").upper()
    org = get_or_create_organization(
        db,
        clean_name,
        plan_tier=user_tier if user_tier in ("PRO", "ENTERPRISE") else "PRO",
        max_seats=25 if user_tier == "ENTERPRISE" else 10,
    )

    # Attach current user as ORG_ADMIN and migrate their existing wells & aliases into the workspace
    current_user.organizationId = org.id
    current_user.orgRole = "ORG_ADMIN"
    if not current_user.department or current_user.department == "Subsurface Analytics":
        current_user.department = org.name

    db.query(Well).filter(
        Well.ownerId == current_user.id,
        Well.organizationId.is_(None),
    ).update({"organizationId": org.id}, synchronize_session=False)

    db.query(CustomAlias).filter(
        CustomAlias.userId == current_user.id,
        CustomAlias.organizationId.is_(None),
    ).update({"organizationId": org.id}, synchronize_session=False)

    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="CREATE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Created Company Workspace '{org.name}' and migrated personal assets.",
        )
    )
    db.commit()

    return {
        "success": True,
        "message": f"Company Workspace '{org.name}' created. Your wells and custom aliases are now workspace-ready.",
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
            "maxSeats": org.maxSeats,
        },
    }


@router.post("/invite", status_code=status.HTTP_201_CREATED)
def invite_teammate(
    req: InviteTeammateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending in the database. Please run Prisma migrations first.",
        )
    org_id = safe_user_org_id(current_user)
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Create or join a Company Workspace before inviting teammates.",
        )

    is_platform_admin = normalize_role(current_user.role) == "ADMIN"
    if not is_platform_admin and getattr(current_user, "orgRole", None) != "ORG_ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can invite new teammates.",
        )

    org = db.query(Organization).filter(Organization.id == org_id).first()
    if not org:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organization not found.")

    clean_email = (req.email or "").strip().lower()
    if not clean_email or "@" not in clean_email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please provide a valid corporate email address.",
        )

    existing_user = db.query(User).filter(User.email == clean_email).first()
    if existing_user:
        if existing_user.organizationId == org.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"{clean_email} is already a member of {org.name}.",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists on WellQC+.",
        )

    # Check seat utilization
    current_seats = db.query(User).filter(User.organizationId == org.id).count()
    if current_seats >= (org.maxSeats or 10):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Workspace seat limit reached ({current_seats}/{org.maxSeats}). Contact support to add more seats.",
        )

    now = datetime.now(timezone.utc)
    expiry_days = max(1, min(req.expiryDays or 7, 30))
    expires_at = now + timedelta(days=expiry_days)
    token = f"inv_{secrets.token_urlsafe(24)}"

    invite = ClientInvite(
        token=token,
        email=clean_email,
        company=org.name,
        contactName=req.contactName.strip() if req.contactName else None,
        planTier=org.planTier or "PRO",
        maxSeats=org.maxSeats or 10,
        status="PENDING",
        expiresAt=expires_at,
        createdById=current_user.id,
        organizationId=org.id,
        notes=req.notes or f"Invited by {current_user.name} into {org.name}",
    )
    db.add(invite)
    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="ORG_INVITE_TEAMMATE",
            targetType="CLIENT_INVITE",
            targetId=invite.id,
            details=f"Invited teammate '{clean_email}' into Company Workspace '{org.name}'.",
        )
    )
    db.commit()
    db.refresh(invite)

    frontend_url = settings.FRONTEND_URL.rstrip("/") if settings.FRONTEND_URL else ""
    invite_path = f"/register?invite={invite.token}"
    full_url = f"{frontend_url}{invite_path}" if frontend_url else invite_path

    return {
        "success": True,
        "message": f"Invitation link created for {clean_email} to join {org.name}.",
        "invite": {
            "id": invite.id,
            "email": invite.email,
            "company": invite.company,
            "expiresAt": invite.expiresAt.isoformat(),
            "inviteUrl": invite_path,
            "fullUrl": full_url,
        },
    }


def _require_org_admin(current_user: User, db: Session) -> Organization:
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending in the database.",
        )
    org_id = safe_user_org_id(current_user)
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You do not belong to a Company Workspace.",
        )
    is_platform_admin = normalize_role(current_user.role) == "ADMIN"
    if not is_platform_admin and safe_user_org_role(current_user) != "ORG_ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators (ORG_ADMIN) can modify workspace settings.",
        )
    org = db.query(Organization).filter(Organization.id == org_id).first()
    if not org:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organization not found.")
    return org


@router.patch("")
def update_company_workspace(
    req: UpdateWorkspaceRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Rename the current Company Workspace (ORG_ADMIN only)."""
    org = _require_org_admin(current_user, db)
    clean_name = req.name.strip()
    if len(clean_name) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace name must be at least 2 characters.",
        )

    old_name = org.name
    org.name = clean_name

    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="UPDATE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Renamed Company Workspace from '{old_name}' to '{clean_name}'.",
        )
    )
    db.commit()
    db.refresh(org)

    return {
        "success": True,
        "message": f"Workspace renamed to '{org.name}'.",
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
            "maxSeats": org.maxSeats,
        },
    }


@router.patch("/members/{member_id}")
def update_workspace_member_role(
    member_id: str,
    req: UpdateMemberRoleRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Promote or demote a workspace member between ORG_ADMIN and MEMBER."""
    org = _require_org_admin(current_user, db)
    target_role = (req.orgRole or "").strip().upper()
    if target_role not in ("ORG_ADMIN", "MEMBER"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="orgRole must be either 'ORG_ADMIN' or 'MEMBER'.",
        )

    member = (
        db.query(User)
        .filter(User.id == member_id, User.organizationId == org.id)
        .first()
    )
    if not member:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace member not found.")

    if safe_user_org_role(member) == "ORG_ADMIN" and target_role == "MEMBER":
        admin_count = (
            db.query(User)
            .filter(User.organizationId == org.id, User.orgRole == "ORG_ADMIN")
            .count()
        )
        if admin_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot demote the last ORG_ADMIN. Promote another member first.",
            )

    member.orgRole = target_role
    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="UPDATE_WORKSPACE_MEMBER",
            targetType="USER",
            targetId=member.id,
            details=f"Set workspace role for '{member.email}' in '{org.name}' to {target_role}.",
        )
    )
    db.commit()

    return {
        "success": True,
        "message": f"Updated {member.name}'s workspace role to {target_role}.",
    }


@router.delete("/members/{member_id}")
def remove_workspace_member(
    member_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Remove a teammate from the Company Workspace (or leave workspace)."""
    org_id = safe_user_org_id(current_user)
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="You do not belong to a workspace.")

    is_self = member_id == current_user.id
    if not is_self:
        org = _require_org_admin(current_user, db)
    else:
        org = db.query(Organization).filter(Organization.id == org_id).first()
        if not org:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organization not found.")

    member = (
        db.query(User)
        .filter(User.id == member_id, User.organizationId == org.id)
        .first()
    )
    if not member:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace member not found.")

    if safe_user_org_role(member) == "ORG_ADMIN":
        other_members = (
            db.query(User)
            .filter(User.organizationId == org.id, User.id != member.id)
            .count()
        )
        other_admins = (
            db.query(User)
            .filter(
                User.organizationId == org.id,
                User.id != member.id,
                User.orgRole == "ORG_ADMIN",
            )
            .count()
        )
        if other_members > 0 and other_admins == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Promote another member to ORG_ADMIN before leaving or removing the last administrator.",
            )

    member.organizationId = None
    member.orgRole = "MEMBER"

    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="REMOVE_WORKSPACE_MEMBER",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Removed '{member.email}' from Company Workspace '{org.name}'.",
        )
    )
    db.commit()

    return {
        "success": True,
        "message": (
            f"You have left '{org.name}'."
            if is_self
            else f"Removed {member.name} from '{org.name}'."
        ),
    }


@router.delete("/invites/{invite_id}")
def revoke_workspace_invite(
    invite_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Revoke a pending teammate invitation belonging to this Company Workspace."""
    org = _require_org_admin(current_user, db)
    invite = (
        db.query(ClientInvite)
        .filter(ClientInvite.id == invite_id, ClientInvite.organizationId == org.id)
        .first()
    )
    if not invite:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace invitation not found.")

    invite.status = "REVOKED"
    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="REVOKE_ORG_INVITE",
            targetType="CLIENT_INVITE",
            targetId=invite.id,
            details=f"Revoked teammate invite for '{invite.email}' from '{org.name}'.",
        )
    )
    db.commit()

    return {
        "success": True,
        "message": f"Revoked pending invite for {invite.email}.",
    }


@router.delete("")
def delete_company_workspace(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Disband and delete the Company Workspace while preserving all user wells and aliases."""
    org = _require_org_admin(current_user, db)
    org_name = org.name
    org_id = org.id

    # Detach members, wells, and custom aliases safely (no petrophysical data deleted)
    db.query(User).filter(User.organizationId == org_id).update(
        {"organizationId": None, "orgRole": "MEMBER"}, synchronize_session=False
    )
    db.query(Well).filter(Well.organizationId == org_id).update(
        {"organizationId": None}, synchronize_session=False
    )
    db.query(CustomAlias).filter(CustomAlias.organizationId == org_id).update(
        {"organizationId": None}, synchronize_session=False
    )
    db.query(ClientInvite).filter(ClientInvite.organizationId == org_id).update(
        {"organizationId": None, "status": "REVOKED"}, synchronize_session=False
    )

    db.delete(org)
    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="DELETE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org_id,
            details=f"Disbanded Company Workspace '{org_name}'. Members and well assets were safely detached.",
        )
    )
    db.commit()

    return {
        "success": True,
        "message": f"Company Workspace '{org_name}' has been disbanded. Your personal wells remain intact.",
    }
