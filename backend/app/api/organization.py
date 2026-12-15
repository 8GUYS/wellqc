"""
Company Workspaces (Organization Multi-Tenancy) API Router.

Allows engineers and ORG_ADMINs to inspect their shared operator workspace
(teammates, shared wells, shared custom aliases, seat utilization), create a
company workspace for solo accounts, and invite teammates into the same org.
"""

from datetime import datetime, timedelta, timezone
import secrets
from typing import List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, func
from sqlalchemy.orm import Session

from backend.app.core.capabilities import SCOPE_ORG_ADMIN, require_scope
from backend.app.core.config import settings
from backend.app.core.database import get_db
from backend.app.core.dependencies import get_current_user
from backend.app.core.hitl import issue_approval_token, verify_and_consume_approval_token
from backend.app.core.rate_limit import RateLimitDependency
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
    wellIds: Optional[List[str]] = None
    aliasIds: Optional[List[str]] = None


class AcceptInviteRequest(BaseModel):
    wellIds: Optional[List[str]] = None
    aliasIds: Optional[List[str]] = None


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


@router.get("/share-preview")
def get_share_preview(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Item 44: List the user's personal wells and custom aliases so they can pick what to share."""
    wells_q = db.query(Well).filter(Well.ownerId == current_user.id)
    aliases_q = db.query(CustomAlias).filter(CustomAlias.userId == current_user.id)
    if is_org_schema_ready():
        wells_q = wells_q.filter(Well.organizationId.is_(None))
        aliases_q = aliases_q.filter(CustomAlias.organizationId.is_(None))

    wells = wells_q.order_by(desc(Well.updatedAt)).all()
    aliases = aliases_q.order_by(desc(CustomAlias.addedAt)).all()

    return {
        "wells": [
            {
                "id": w.id,
                "name": w.name,
                "fieldName": w.fieldName or "",
                "qualityScore": w.qualityScore,
                "qualityGrade": w.qualityGrade or "NOT_GRADED",
            }
            for w in wells
        ],
        "aliases": [
            {
                "id": a.id,
                "alias": a.alias,
                "standardMnemonic": a.standardMnemonic,
            }
            for a in aliases
        ],
    }


@router.post(
    "/create",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(RateLimitDependency(max_requests=10, window_seconds=60, action="org_create"))],
)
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

    # Item 44: Attach current user as ORG_ADMIN and share ONLY explicitly selected wells & aliases
    current_user.organizationId = org.id
    current_user.orgRole = "ORG_ADMIN"
    if not current_user.department or current_user.department == "Subsurface Analytics":
        current_user.department = org.name

    selected_well_ids = [str(wid) for wid in (req.wellIds or []) if wid]
    selected_alias_ids = [str(aid) for aid in (req.aliasIds or []) if aid]

    shared_wells_count = 0
    if selected_well_ids:
        shared_wells_count = (
            db.query(Well)
            .filter(
                Well.ownerId == current_user.id,
                Well.organizationId.is_(None),
                Well.id.in_(selected_well_ids),
            )
            .update({"organizationId": org.id}, synchronize_session=False)
        )

    shared_aliases_count = 0
    if selected_alias_ids:
        shared_aliases_count = (
            db.query(CustomAlias)
            .filter(
                CustomAlias.userId == current_user.id,
                CustomAlias.organizationId.is_(None),
                CustomAlias.id.in_(selected_alias_ids),
            )
            .update({"organizationId": org.id}, synchronize_session=False)
        )

    well_word = "well" if shared_wells_count == 1 else "wells"
    alias_word = "alias" if shared_aliases_count == 1 else "aliases"
    share_summary = (
        f"Shared with the workspace: {shared_wells_count} {well_word} and "
        f"{shared_aliases_count} {alias_word}. Everything else stays personal."
    )

    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="CREATE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Created Company Workspace '{org.name}'. {share_summary}",
        )
    )
    db.commit()

    from backend.app.api.wells import invalidate_wells_cache
    invalidate_wells_cache()

    return {
        "success": True,
        "message": share_summary,
        "sharedWellsCount": shared_wells_count,
        "sharedAliasesCount": shared_aliases_count,
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
            "maxSeats": org.maxSeats,
        },
    }


@router.post(
    "/invite",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="org_invite"))],
)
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

    # Item 45: Allow inviting existing WellQC accounts (they will see an in-app invite banner)
    existing_user = db.query(User).filter(func.lower(User.email) == clean_email).first()
    is_existing_account = False
    if existing_user:
        if safe_user_org_id(existing_user) == org.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"{clean_email} is already a member of {org.name}.",
            )
        is_existing_account = True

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

    msg = (
        f"{clean_email} already has a WellQC account. They'll see your invite the next time they sign in."
        if is_existing_account
        else f"Invitation link created for {clean_email} to join {org.name}."
    )

    return {
        "success": True,
        "existingAccount": is_existing_account,
        "message": msg,
        "invite": {
            "id": invite.id,
            "email": invite.email,
            "company": invite.company,
            "expiresAt": invite.expiresAt.isoformat(),
            "inviteUrl": invite_path,
            "fullUrl": full_url,
        },
    }


@router.get("/invites/mine")
def get_my_pending_invites(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Item 45: Return pending workspace invitations addressed to the signed-in user's email."""
    if not is_org_schema_ready() or not current_user.email:
        return {"invites": []}

    now = datetime.now(timezone.utc)
    invites = (
        db.query(ClientInvite)
        .filter(
            func.lower(ClientInvite.email) == current_user.email.strip().lower(),
            ClientInvite.status == "PENDING",
            ClientInvite.organizationId.isnot(None),
        )
        .order_by(desc(ClientInvite.createdAt))
        .all()
    )

    results = []
    current_org = safe_user_org_id(current_user)
    for inv in invites:
        exp = inv.expiresAt
        if exp and exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp and exp < now:
            continue
        inv_org_id = getattr(inv, "organizationId", None)
        if not inv_org_id or inv_org_id == current_org:
            continue
        org = db.query(Organization).filter(Organization.id == inv_org_id).first()
        if not org:
            continue
        inviter = db.query(User).filter(User.id == inv.createdById).first() if inv.createdById else None
        results.append(
            {
                "id": inv.id,
                "token": inv.token,
                "organizationId": org.id,
                "workspaceName": org.name,
                "invitedByName": inviter.name if inviter else "a workspace admin",
                "planTier": org.planTier or inv.planTier or "PRO",
                "expiresAt": inv.expiresAt.isoformat() if inv.expiresAt else "",
            }
        )

    return {"invites": results}


@router.post(
    "/invites/{token}/accept",
    dependencies=[Depends(RateLimitDependency(max_requests=15, window_seconds=60, action="org_invite_accept"))],
)
def accept_workspace_invite(
    token: str,
    req: Optional[AcceptInviteRequest] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Item 45: Accept a pending workspace invitation for an existing WellQC account."""
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending.",
        )

    inv = db.query(ClientInvite).filter(ClientInvite.token == token).first()
    if not inv or inv.status != "PENDING":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="This invitation is no longer valid.",
        )

    if (inv.email or "").strip().lower() != (current_user.email or "").strip().lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This invitation was sent to a different email address.",
        )

    now = datetime.now(timezone.utc)
    exp = inv.expiresAt
    if exp and exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if exp and exp < now:
        inv.status = "EXPIRED"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="This invitation has expired.",
        )

    inv_org_id = getattr(inv, "organizationId", None)
    org = db.query(Organization).filter(Organization.id == inv_org_id).first() if inv_org_id else None
    if not org:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="The invited workspace no longer exists.",
        )

    current_seats = db.query(User).filter(User.organizationId == org.id).count()
    if current_seats >= (org.maxSeats or 10):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"{org.name} has reached its seat limit.",
        )

    current_user.organizationId = org.id
    current_user.orgRole = "MEMBER"
    if not current_user.department or current_user.department == "Subsurface Analytics":
        current_user.department = org.name

    selected_well_ids = [str(wid) for wid in (req.wellIds if req and req.wellIds else []) if wid]
    selected_alias_ids = [str(aid) for aid in (req.aliasIds if req and req.aliasIds else []) if aid]

    shared_wells_count = 0
    if selected_well_ids:
        shared_wells_count = (
            db.query(Well)
            .filter(
                Well.ownerId == current_user.id,
                Well.organizationId.is_(None),
                Well.id.in_(selected_well_ids),
            )
            .update({"organizationId": org.id}, synchronize_session=False)
        )

    shared_aliases_count = 0
    if selected_alias_ids:
        shared_aliases_count = (
            db.query(CustomAlias)
            .filter(
                CustomAlias.userId == current_user.id,
                CustomAlias.organizationId.is_(None),
                CustomAlias.id.in_(selected_alias_ids),
            )
            .update({"organizationId": org.id}, synchronize_session=False)
        )

    inv.status = "ACCEPTED"
    inv.acceptedAt = now
    db.add(
        ActivityLog(
            userId=current_user.id,
            userName=current_user.name,
            userRole=normalize_role(current_user.role),
            action="ORG_INVITE_ACCEPTED",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Joined Company Workspace '{org.name}' (shared {shared_wells_count} wells, {shared_aliases_count} aliases).",
        )
    )
    db.commit()

    from backend.app.api.wells import invalidate_wells_cache
    invalidate_wells_cache()

    return {
        "success": True,
        "message": f"You joined {org.name}.",
        "sharedWellsCount": shared_wells_count,
        "sharedAliasesCount": shared_aliases_count,
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
        },
    }


@router.post(
    "/invites/{token}/decline",
    dependencies=[Depends(RateLimitDependency(max_requests=15, window_seconds=60, action="org_invite_decline"))],
)
def decline_workspace_invite(
    token: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Item 45: Decline a pending workspace invitation."""
    inv = db.query(ClientInvite).filter(ClientInvite.token == token).first()
    if not inv or inv.status != "PENDING":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="This invitation is no longer valid.",
        )
    if (inv.email or "").strip().lower() != (current_user.email or "").strip().lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This invitation was sent to a different email address.",
        )
    inv.status = "DECLINED"
    db.commit()
    return {"success": True, "message": "Invitation declined."}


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


@router.post(
    "/disband/preview",
    dependencies=[Depends(RateLimitDependency(max_requests=10, window_seconds=60, action="org_disband_preview"))],
)
def preview_disband_workspace(
    current_user: User = Depends(require_scope(SCOPE_ORG_ADMIN, allow_agent=False)),
    db: Session = Depends(get_db),
):
    """Pillar 3 (HITL): Preview workspace disband blast radius and issue signed approval token."""
    org = _require_org_admin(current_user, db)
    member_count = db.query(User).filter(User.organizationId == org.id).count()
    well_count = db.query(Well).filter(Well.organizationId == org.id).count()
    alias_count = db.query(CustomAlias).filter(CustomAlias.organizationId == org.id).count()

    approval = issue_approval_token(
        user_id=current_user.id,
        action="DISBAND_WORKSPACE",
        target_payload={"orgId": org.id},
    )
    return {
        "organizationId": org.id,
        "organizationName": org.name,
        "memberCount": member_count,
        "sharedWellCount": well_count,
        "sharedAliasCount": alias_count,
        "summary": (
            f"Will disband '{org.name}' and detach {member_count} member(s), "
            f"{well_count} shared well(s), and {alias_count} shared alias(es)."
        ),
        **approval,
    }


@router.delete("")
def delete_company_workspace(
    x_approval_token: Optional[str] = Header(None, alias="X-Approval-Token"),
    x_require_approval: Optional[str] = Header(None, alias="X-Require-Approval"),
    current_user: User = Depends(require_scope(SCOPE_ORG_ADMIN, allow_agent=False)),
    db: Session = Depends(get_db),
):
    """Disband and delete the Company Workspace while preserving all user wells and aliases."""
    org = _require_org_admin(current_user, db)
    if x_approval_token is not None or (x_require_approval or "").strip() == "1":
        verify_and_consume_approval_token(
            token=x_approval_token,
            user_id=current_user.id,
            action="DISBAND_WORKSPACE",
            target_payload={"orgId": org.id},
        )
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
