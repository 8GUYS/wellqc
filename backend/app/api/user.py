from datetime import datetime, timezone
import logging
import re
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session
from sqlalchemy import desc
from backend.app.core.capabilities import SCOPE_ACCOUNT_DELETE, require_scope
from backend.app.core.database import get_db
from backend.app.core.dependencies import get_current_user
from backend.app.core.security import (
    hash_password,
    verify_password,
    create_session_token,
    normalize_role,
    detect_sql_injection,
    sanitize_text,
)
from backend.app.core.rate_limit import RateLimitDependency
from backend.app.core.config import settings
from backend.app.models.models import ActivityLog, CustomAlias, LASFile, User, Well
from backend.app.services.r2_storage import delete_las

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/user", tags=["user"])

class UpdateProfileRequest(BaseModel):
    name: Optional[str] = Field(None, max_length=100)
    department: Optional[str] = Field(None, max_length=100)
    role: Optional[str] = Field(None, max_length=20)
    avatarUrl: Optional[str] = Field(None, max_length=500000)
    currentPassword: Optional[str] = Field(None, max_length=128)
    newPassword: Optional[str] = Field(None, max_length=128)

    @field_validator("name", "department")
    @classmethod
    def sanitize_profile_text(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        threat = detect_sql_injection(v, "profile_field")
        if threat:
            raise ValueError(f"Malicious input detected: {threat}")
        return sanitize_text(v, max_length=100)

    @field_validator("currentPassword", "newPassword")
    @classmethod
    def validate_password_chars(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and "\x00" in v:
            raise ValueError("Password contains prohibited null bytes.")
        return v


@router.get("/profile")
def get_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    activity_logs = (
        db.query(ActivityLog)
        .filter(
            ActivityLog.userId == current_user.id,
            ActivityLog.action.in_(["UPGRADE_SUBSCRIPTION", "LOGIN", "NDA_ACCEPTED"]),
        )
        .order_by(desc(ActivityLog.createdAt))
        .limit(10)
        .all()
    )

    # Format payment records from UPGRADE_SUBSCRIPTION activity logs
    payment_records = []
    for log in activity_logs:
        if log.action == "UPGRADE_SUBSCRIPTION":
            is_annual = "Annual" in log.details
            is_ngn = "₦" in log.details or "$" not in log.details
            amount = ("₦750,000" if is_ngn else "$490") if is_annual else ("₦75,000" if is_ngn else "$49")
            match = re.search(r"Ref:\s*([^\s.]+)", log.details)
            ref = match.group(1) if match else (current_user.stripeSubscriptionId or "PSTK_REF_DIRECT")
            payment_records.append({
                "id": log.id,
                "reference": ref,
                "planName": "Pro Petrophysicist (Annual)" if is_annual else "Pro Petrophysicist (Monthly)",
                "amount": amount,
                "channel": "Card / Paystack" if "Card" in log.details else "Transfer / USSD",
                "status": "SUCCESS",
                "date": log.createdAt.isoformat() if log.createdAt else "",
            })

    return {
        "user": {
            "id": current_user.id,
            "name": current_user.name,
            "email": current_user.email,
            "role": normalize_role(current_user.role),
            "department": current_user.department or "Subsurface Analytics",
            "avatarUrl": current_user.avatarUrl or "",
            "tier": current_user.tier or "FREE",
            "freeChecksUsed": current_user.freeChecksUsed or 0,
            "maxFreeChecks": 2,
            "totalFilesUploaded": len(current_user.lasFiles),
            "ndaAcceptedAt": current_user.ndaAcceptedAt.isoformat() if current_user.ndaAcceptedAt else None,
            "createdAt": current_user.createdAt.isoformat() if current_user.createdAt else "",
        },
        "paymentRecords": payment_records,
        "recentActivity": [
            {
                "id": l.id,
                "action": l.action,
                "details": l.details,
                "createdAt": l.createdAt.isoformat() if l.createdAt else "",
                "ipAddress": l.ipAddress,
            }
            for l in activity_logs
        ],
    }


@router.put("/profile", dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="update_profile"))])
def update_profile(
    req: UpdateProfileRequest,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if req.name is not None and req.name.strip():
        current_user.name = req.name.strip()
    if req.department is not None:
        current_user.department = req.department.strip()
    if req.avatarUrl is not None:
        current_user.avatarUrl = req.avatarUrl.strip()

    if req.role is not None and req.role.strip():
        requested_role = req.role.strip().upper()
        valid_roles = ["USER", "ADMIN"]
        if requested_role not in valid_roles:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid role specified. Must be USER or ADMIN.",
            )
        if requested_role == "ADMIN" and normalize_role(current_user.role) != "ADMIN":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Privilege escalation restricted: Users cannot self-assign the Administrator (ADMIN) role.",
            )
        current_user.role = requested_role

    if req.newPassword:
        if not req.currentPassword:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is required to set a new password.",
            )
        if not verify_password(req.currentPassword, current_user.passwordHash):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is incorrect.",
            )
        if len(req.newPassword) < 8:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="New password must be at least 8 characters.",
            )
        current_user.passwordHash = hash_password(req.newPassword)

    current_user.updatedAt = datetime.now(timezone.utc)
    db.commit()
    db.refresh(current_user)

    # Refresh session cookie without large data URLs
    user_dict = {
        "id": current_user.id,
        "name": current_user.name,
        "email": current_user.email,
        "role": normalize_role(current_user.role),
        "department": current_user.department or "",
        "avatarUrl": current_user.avatarUrl or "",
        "tier": current_user.tier or "FREE",
        "freeChecksUsed": current_user.freeChecksUsed or 0,
        "ndaAcceptedAt": current_user.ndaAcceptedAt.isoformat() if current_user.ndaAcceptedAt else None,
    }
    cookie_user = {k: v for k, v in user_dict.items() if k != "avatarUrl" or not str(v or "").startswith("data:")}
    token = create_session_token(cookie_user)
    response.set_cookie(
        key=settings.SESSION_COOKIE_NAME,
        value=token,
        max_age=settings.SESSION_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.ENVIRONMENT == "production",
        path="/",
    )

    return {
        "user": user_dict,
        "message": "Profile updated successfully.",
    }


class DeleteAccountRequest(BaseModel):
    confirmation: str = Field(..., min_length=1, max_length=32)


@router.get(
    "/data-export",
    dependencies=[Depends(RateLimitDependency(max_requests=10, window_seconds=300, action="data_export"))],
)
def export_my_data(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    NDPA 2023 / GDPR Article 20 (Right to Data Portability):
    Exports a machine-readable JSON archive of the authenticated user's profile,
    owned well metadata, custom mnemonic aliases, and activity logs.
    """
    owned_wells = (
        db.query(Well)
        .filter(Well.ownerId == current_user.id)
        .order_by(desc(Well.createdAt))
        .all()
    )
    aliases = (
        db.query(CustomAlias)
        .filter(CustomAlias.userId == current_user.id)
        .all()
    )
    logs = (
        db.query(ActivityLog)
        .filter(ActivityLog.userId == current_user.id)
        .order_by(desc(ActivityLog.createdAt))
        .limit(500)
        .all()
    )

    return {
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "complianceStandards": ["NDPA 2023", "GDPR Art. 20", "ISO/IEC 27701"],
        "profile": {
            "id": current_user.id,
            "name": current_user.name,
            "email": current_user.email,
            "role": normalize_role(current_user.role),
            "department": current_user.department or "",
            "tier": current_user.tier or "FREE",
            "ndaAcceptedAt": current_user.ndaAcceptedAt.isoformat() if current_user.ndaAcceptedAt else None,
            "createdAt": current_user.createdAt.isoformat() if current_user.createdAt else None,
        },
        "wells": [
            {
                "id": w.id,
                "name": w.name,
                "apiNo": w.apiNo,
                "operatorName": w.operatorName,
                "fieldName": w.fieldName,
                "basin": w.basin,
                "country": w.country,
                "createdAt": w.createdAt.isoformat() if w.createdAt else None,
            }
            for w in owned_wells
        ],
        "customAliases": [
            {
                "id": a.id,
                "standardMnemonic": a.standardMnemonic,
                "alias": a.alias,
                "addedAt": a.addedAt.isoformat() if a.addedAt else None,
            }
            for a in aliases
        ],
        "activityLogs": [
            {
                "id": l.id,
                "action": l.action,
                "details": l.details,
                "createdAt": l.createdAt.isoformat() if l.createdAt else None,
            }
            for l in logs
        ],
    }


@router.delete(
    "/account",
    dependencies=[Depends(RateLimitDependency(max_requests=5, window_seconds=300, action="delete_account"))],
)
def delete_my_account(
    req: DeleteAccountRequest,
    response: Response,
    current_user: User = Depends(require_scope(SCOPE_ACCOUNT_DELETE, allow_agent=False)),
    db: Session = Depends(get_db),
):
    """
    NDPA 2023 / GDPR Article 17 (Right to Erasure) & NUPRC PIA 2021:
    Permanently deletes the authenticated user's account, owned wells, R2 LAS blobs,
    custom aliases, and activity logs.
    """
    if req.confirmation.strip().upper() != "DELETE":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please type DELETE to confirm permanent account erasure.",
        )

    if normalize_role(current_user.role) == "ADMIN":
        admin_count = db.query(User).filter(User.role == "ADMIN").count()
        if admin_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot delete the only remaining Administrator account. Promote another administrator first.",
            )

    try:
        owned_wells = db.query(Well).filter(Well.ownerId == current_user.id).all()
        purged_r2 = 0
        for well in owned_wells:
            las_files = db.query(LASFile).filter(LASFile.wellId == well.id).all()
            for lf in las_files:
                r2_key = getattr(lf, "r2Key", None)
                if r2_key:
                    try:
                        if delete_las(r2_key):
                            purged_r2 += 1
                    except Exception as r2_err:
                        logger.warning("R2 purge skipped for %s: %s", r2_key, r2_err)
            db.delete(well)

        db.query(CustomAlias).filter(CustomAlias.userId == current_user.id).delete(synchronize_session=False)
        db.query(ActivityLog).filter(ActivityLog.userId == current_user.id).delete(synchronize_session=False)
        db.delete(current_user)
        db.commit()
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error("Failed to erase user account %s: %s", current_user.id, e, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to permanently delete account. Please contact support.",
        )

    response.delete_cookie(
        key=settings.SESSION_COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.ENVIRONMENT == "production",
    )

    return {
        "success": True,
        "deletedWells": len(owned_wells),
        "purgedR2Objects": purged_r2,
        "message": "Your account and all associated subsurface well logs have been permanently erased.",
    }
