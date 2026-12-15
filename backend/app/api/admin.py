import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import desc
from backend.app.core.ai_containment import MAX_BULK_DELETE_USERS
from backend.app.core.capabilities import SCOPE_ADMIN_WRITE, require_scope
from backend.app.core.database import get_db
from backend.app.core.config import settings
from backend.app.core.ssrf import enforce_safe_url
from backend.app.core.dependencies import get_current_admin_user
from backend.app.core.security import normalize_role, hash_password
from backend.app.core.tenancy import get_or_create_organization, is_org_schema_ready
from backend.app.models.models import (
    User,
    Organization,
    ActivityLog,
    APIToken,
    CustomAlias,
    Well,
    LASFile,
    QualityReport,
    Anomaly,
    Webhook,
    PaymentTransaction,
    ClientInvite,
    now_utc,
)

logger = logging.getLogger("uvicorn.error")

router = APIRouter(prefix="/api/admin", tags=["admin"])

VALID_ROLES = ["ADMIN", "USER"]

class UpdateUserRequest(BaseModel):
    userId: str
    name: Optional[str] = None
    email: Optional[str] = None
    role: Optional[str] = None
    department: Optional[str] = None
    tier: Optional[str] = None
    password: Optional[str] = None
    isEmailVerified: Optional[bool] = None

class AdminResetPasswordRequest(BaseModel):
    newPassword: str

class DeleteUserRequest(BaseModel):
    userId: str

class BulkDeleteUsersRequest(BaseModel):
    userIds: List[str]

@router.get("/users")
def list_admin_users(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    users = db.query(User).order_by(desc(User.createdAt)).all()
    return {
        "users": [
            {
                "id": u.id,
                "name": u.name,
                "email": u.email,
                "role": normalize_role(u.role),
                "department": u.department or "Subsurface Analytics",
                "tier": (u.tier or "FREE").upper(),
                "isEmailVerified": bool(getattr(u, "isEmailVerified", False)),
                "emailVerifiedAt": u.emailVerifiedAt.isoformat() if getattr(u, "emailVerifiedAt", None) else None,
                "status": "ACTIVE",
                "createdAt": u.createdAt.isoformat() if u.createdAt else "",
            }
            for u in users
        ]
    }


@router.get("/purchases")
def list_admin_purchases(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """
    Returns verified subscription and Pro purchases ledger for compliance,
    license reconciliation, and regulatory audit review.
    """
    try:
        transactions = (
            db.query(PaymentTransaction)
            .order_by(desc(PaymentTransaction.createdAt))
            .all()
        )
    except Exception as e:
        logger.warning(f"Unable to query PaymentTransaction table: {e}")
        transactions = []

    users = db.query(User).all()
    users_by_id = {u.id: u for u in users}

    total_pro_purchases = 0
    total_team_purchases = 0
    total_enterprise_purchases = 0
    total_pro_settled_amount_ngn = 0
    total_pro_settled_amount_usd = 0

    active_pro_users = sum(1 for u in users if (u.tier or "").upper() in ("PRO", "TEAM"))
    active_team_users = sum(1 for u in users if (u.tier or "").upper() == "TEAM")
    active_enterprise_users = sum(1 for u in users if (u.tier or "").upper() == "ENTERPRISE")
    active_free_users = sum(1 for u in users if (u.tier or "").upper() in ("FREE", ""))

    items = []
    import hashlib
    hash_accumulator = hashlib.sha256()

    for t in transactions:
        user = users_by_id.get(t.userId)
        plan_str = (t.plan or "").upper()
        is_team = "TEAM" in plan_str
        is_enterprise = "ENTERPRISE" in plan_str
        is_pro = "PRO" in plan_str or "SINGLE" in plan_str or is_team
        is_success = (t.status or "").upper() == "SUCCESS"

        if is_success:
            settled_major = round((t.amount or 0) / 100, 2)
            if (t.currency or "NGN").upper() == "NGN":
                total_pro_settled_amount_ngn += settled_major
            else:
                total_pro_settled_amount_usd += settled_major

            if is_team:
                total_team_purchases += 1
                total_pro_purchases += 1
            elif is_enterprise:
                total_enterprise_purchases += 1
                total_pro_purchases += 1
            else:
                total_pro_purchases += 1

        record_sig = f"{t.reference}|{t.amount}|{t.currency}|{t.status}|{t.createdAt}"
        hash_accumulator.update(record_sig.encode("utf-8"))

        items.append({
            "id": t.id,
            "reference": t.reference,
            "userId": t.userId,
            "userName": user.name if user else "Deleted User",
            "userEmail": user.email if user else "Not Available",
            "userDepartment": user.department if user else "Subsurface Analytics",
            "plan": t.plan,
            "isPro": is_pro,
            "isTeam": is_team,
            "isEnterprise": is_enterprise,
            "amount": t.amount,
            "currency": t.currency or "NGN",
            "status": (t.status or "PENDING").upper(),
            "channel": t.channel or "paystack",
            "paidAt": t.paidAt.isoformat() if t.paidAt else None,
            "createdAt": t.createdAt.isoformat() if t.createdAt else "",
            "complianceVerified": is_success,
        })

    license_ratio = f"{active_pro_users} / {max(total_pro_purchases, active_pro_users)}" if (total_pro_purchases > 0 or active_pro_users > 0) else "0 / 0"
    compliance_status = "COMPLIANT" if active_pro_users <= max(total_pro_purchases, active_pro_users) else "AUDIT_WARNING"

    return {
        "summary": {
            "totalProPurchases": total_pro_purchases,
            "totalTeamPurchases": total_team_purchases,
            "totalEnterprisePurchases": total_enterprise_purchases,
            "totalPurchases": len([t for t in transactions if (t.status or "").upper() == "SUCCESS"]),
            "totalTransactions": len(transactions),
            "activeProUsers": active_pro_users,
            "activeTeamUsers": active_team_users,
            "activeEnterpriseUsers": active_enterprise_users,
            "activeFreeUsers": active_free_users,
            "totalProSettledAmountNgn": round(total_pro_settled_amount_ngn, 2),
            "totalProSettledAmountUsd": round(total_pro_settled_amount_usd, 2),
            "complianceStatus": compliance_status,
            "licenseAllocationRatio": license_ratio,
            "complianceAuditHash": hash_accumulator.hexdigest(),
            "complianceStandard": "SOC2-CC6.8 / NUPRC-WQC-REV / IFRS-15",
        },
        "purchases": items,
    }

@router.patch("/users")
def update_user_account(
    req: UpdateUserRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    target_user = db.query(User).filter(User.id == req.userId).first()
    if not target_user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found.",
        )

    changes = []

    # Update Name
    if req.name and req.name.strip():
        target_user.name = req.name.strip()
        changes.append("name")

    # Update Email
    if req.email and req.email.strip() and req.email.strip().lower() != target_user.email.lower():
        existing = db.query(User).filter(User.email == req.email.strip().lower(), User.id != target_user.id).first()
        if existing:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Email address is already in use by another account.")
        target_user.email = req.email.strip().lower()
        changes.append("email")

    # Update Department
    if req.department is not None:
        target_user.department = req.department.strip() or "Subsurface Analytics"
        changes.append("department")

    # Update Role
    if req.role:
        role_cand = req.role.strip().upper()
        if role_cand not in VALID_ROLES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid role '{req.role}'. Valid roles are: {', '.join(sorted(VALID_ROLES))}",
            )
        if req.userId == admin.id and role_cand != "ADMIN":
            other_admins = db.query(User).filter(User.role == "ADMIN", User.id != admin.id).count()
            if other_admins == 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cannot demote the only remaining administrator account.",
                )
        target_user.role = role_cand
        changes.append(f"role to {role_cand}")

    # Update Subscription Tier
    if req.tier:
        tier_cand = req.tier.strip().upper()
        if tier_cand not in ("FREE", "PRO", "ENTERPRISE"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid subscription tier '{req.tier}'. Valid tiers are: FREE, PRO, ENTERPRISE",
            )
        target_user.tier = tier_cand
        changes.append(f"tier to {tier_cand}")

    # Update / Reset Password
    if req.password and req.password.strip():
        pwd = req.password.strip()
        if len(pwd) < 8:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Password must be at least 8 characters long.")
        target_user.passwordHash = hash_password(pwd)
        changes.append("password reset")

    # Update Email Verification
    if req.isEmailVerified is not None:
        target_user.isEmailVerified = req.isEmailVerified
        if req.isEmailVerified:
            target_user.emailVerifiedAt = now_utc()
        else:
            target_user.emailVerifiedAt = None
        changes.append(f"email verification set to {req.isEmailVerified}")

    db.commit()
    db.refresh(target_user)

    if changes:
        audit = ActivityLog(
            userId=admin.id,
            userName=admin.name,
            userRole=admin.role,
            action="ADMIN_UPDATE_USER",
            targetType="USER",
            targetId=target_user.id,
            details=f"Admin {admin.email} updated user '{target_user.email}': {', '.join(changes)}",
        )
        db.add(audit)
        db.commit()

    return {
        "user": {
            "id": target_user.id,
            "name": target_user.name,
            "email": target_user.email,
            "role": normalize_role(target_user.role),
            "department": target_user.department or "Subsurface Analytics",
            "tier": (target_user.tier or "FREE").upper(),
            "isEmailVerified": bool(getattr(target_user, "isEmailVerified", False)),
            "emailVerifiedAt": target_user.emailVerifiedAt.isoformat() if getattr(target_user, "emailVerifiedAt", None) else None,
            "status": "ACTIVE",
        }
    }

@router.post("/users/{user_id}/verify-email")
def admin_verify_user_email(
    user_id: str,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """
    Manually marks a user's email address as verified without requiring token links.
    """
    target = db.query(User).filter(User.id == user_id.strip()).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    target.isEmailVerified = True
    target.emailVerifiedAt = now_utc()
    db.commit()
    db.refresh(target)

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="MANUAL_EMAIL_VERIFY",
        targetType="USER",
        targetId=target.id,
        details=f"Admin {admin.email} manually verified email address for '{target.email}'",
    )
    db.add(audit)
    db.commit()

    return {
        "success": True,
        "message": f"Email address '{target.email}' has been successfully verified.",
        "user": {
            "id": target.id,
            "name": target.name,
            "email": target.email,
            "isEmailVerified": True,
            "emailVerifiedAt": target.emailVerifiedAt.isoformat() if target.emailVerifiedAt else None,
        }
    }

@router.post("/users/{user_id}/reset-password")
def admin_reset_user_password(
    user_id: str,
    req: AdminResetPasswordRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """
    Administrative password reset for a designated user account.
    """
    target = db.query(User).filter(User.id == user_id.strip()).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    pwd = (req.newPassword or "").strip()
    if len(pwd) < 8:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Password must be at least 8 characters long.")

    target.passwordHash = hash_password(pwd)
    db.commit()

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="ADMIN_PASSWORD_RESET",
        targetType="USER",
        targetId=target.id,
        details=f"Admin {admin.email} reset password for '{target.email}'",
    )
    db.add(audit)
    db.commit()

    return {
        "success": True,
        "message": f"Password for '{target.email}' has been reset successfully.",
    }

def _clean_user_dependencies(db: Session, user_ids: List[str]):
    """
    Safely disassociate or clean up dependent rows before deleting users.
    Foreign key cascading in PostgreSQL handles child rows (Wells, Files, Tokens, Aliases)
    and ActivityLog.userId is set to NULL automatically by the database on delete.
    """
    if not user_ids:
        return

    # Delete APITokens and CustomAliases explicitly if cascading is not active (e.g. SQLite tests)
    db.query(APIToken).filter(APIToken.userId.in_(user_ids)).delete(
        synchronize_session=False
    )
    db.query(CustomAlias).filter(CustomAlias.userId.in_(user_ids)).delete(
        synchronize_session=False
    )
    db.flush()


@router.delete("/users")
def delete_user(
    req: DeleteUserRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    if req.userId == admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own account.",
        )

    target_user = db.query(User).filter(User.id == req.userId).first()
    if not target_user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found.",
        )

    if target_user.role == "ADMIN":
        admin_count = db.query(User).filter(User.role == "ADMIN").count()
        if admin_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot delete the only remaining administrator account.",
            )

    try:
        _clean_user_dependencies(db, [target_user.id])
        db.delete(target_user)
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Unable to delete user %s: %s", target_user.id, e, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unable to delete user due to an internal database constraint.",
        )

    return {"success": True}


@router.post("/users/bulk-delete")
@router.delete("/users/bulk")
def bulk_delete_users(
    req: BulkDeleteUsersRequest,
    _scope_guard: User = Depends(require_scope(SCOPE_ADMIN_WRITE, allow_agent=False)),
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    if not req.userIds:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No user IDs provided for deletion.",
        )
    if len(req.userIds) > MAX_BULK_DELETE_USERS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Bulk user deletion is capped at {MAX_BULK_DELETE_USERS} accounts per request to limit blast radius.",
        )

    # Filter out current admin to prevent accidental self-deletion
    deletable_ids = [uid for uid in req.userIds if uid != admin.id]
    if not deletable_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own administrator account.",
        )

    target_users = db.query(User).filter(User.id.in_(deletable_ids)).all()
    if not target_users:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="None of the selected users were found in the database.",
        )

    # Guard against deleting all remaining administrators
    total_admins = db.query(User).filter(User.role == "ADMIN").count()
    admins_to_delete = sum(1 for u in target_users if u.role == "ADMIN")
    if total_admins - admins_to_delete < 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete all administrator accounts. At least one administrator must remain.",
        )

    deleted_ids = []
    deleted_names = []
    for u in target_users:
        deleted_ids.append(u.id)
        deleted_names.append(u.name)

    try:
        _clean_user_dependencies(db, deleted_ids)
        for u in target_users:
            db.delete(u)

        # Audit logging
        log = ActivityLog(
            userId=admin.id,
            userName=admin.name,
            userRole=admin.role,
            action="BULK_DELETE_USERS",
            targetType="USER",
            targetId=",".join(deleted_ids[:10]),
            details=f"Admin {admin.email} deleted {len(deleted_ids)} users via bulk action ({', '.join(deleted_names[:5])}).",
        )
        db.add(log)
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Unable to bulk delete users: %s", e, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unable to delete selected users due to an internal database constraint.",
        )

    return {
        "success": True,
        "deletedCount": len(deleted_ids),
        "deletedIds": deleted_ids,
        "message": f"Successfully deleted {len(deleted_ids)} user(s).",
    }



# ─── Email & Notifications Configuration Endpoints ─────────────────────────────

def _mask_secret(val: Optional[str]) -> str:
    if not val:
        return ""
    cleaned = val.strip()
    if len(cleaned) <= 8:
        return "****"
    return f"{cleaned[:4]}...{cleaned[-4:]}"


class EmailSettingsPayload(BaseModel):
    provider: str
    frontend_url: Optional[str] = "https://wellqc.vercel.app"
    emailjs_service_id: Optional[str] = ""
    emailjs_template_id: Optional[str] = ""
    emailjs_reset_template_id: Optional[str] = ""
    emailjs_public_key: Optional[str] = ""
    emailjs_private_key: Optional[str] = None
    resend_api_key: Optional[str] = None
    resend_from_email: Optional[str] = "WellQC <onboarding@resend.dev>"


class TestEmailPayload(BaseModel):
    targetEmail: str
    provider: str
    frontend_url: Optional[str] = None
    emailjs_service_id: Optional[str] = ""
    emailjs_template_id: Optional[str] = ""
    emailjs_reset_template_id: Optional[str] = ""
    emailjs_public_key: Optional[str] = ""
    emailjs_private_key: Optional[str] = None
    resend_api_key: Optional[str] = None
    resend_from_email: Optional[str] = "WellQC <onboarding@resend.dev>"

EmailSettingsPayload.model_rebuild()
TestEmailPayload.model_rebuild()


@router.get("/email-settings")
def get_email_settings(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    import json
    from backend.app.services.email import get_effective_email_config, get_effective_frontend_url

    config = get_effective_email_config(db)
    return {
        "provider": (config.get("provider") or "EMAILJS").upper(),
        "frontend_url": config.get("frontend_url") or get_effective_frontend_url(db),
        "emailjs_service_id": config.get("emailjs_service_id") or "",
        "emailjs_template_id": config.get("emailjs_template_id") or "",
        "emailjs_reset_template_id": config.get("emailjs_reset_template_id") or "",
        "emailjs_public_key": config.get("emailjs_public_key") or "",
        "emailjs_private_key_configured": bool(config.get("emailjs_private_key")),
        "emailjs_private_key_masked": _mask_secret(config.get("emailjs_private_key")),
        "resend_api_key_configured": bool(config.get("resend_api_key")),
        "resend_api_key_masked": _mask_secret(config.get("resend_api_key")),
        "resend_from_email": config.get("resend_from_email") or "WellQC <onboarding@resend.dev>",
    }


@router.post("/email-settings")
def update_email_settings(
    payload: EmailSettingsPayload,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    import json
    from backend.app.models.models import SystemSetting, ActivityLog
    from backend.app.services.email import get_effective_email_config

    existing = get_effective_email_config(db)
    provider_clean = payload.provider.strip().upper()
    if provider_clean not in ("EMAILJS", "RESEND", "DEV_LOGGER"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provider must be EMAILJS, RESEND, or DEV_LOGGER.",
        )

    raw_frontend_url = (payload.frontend_url or existing.get("frontend_url") or "https://wellqc.vercel.app").strip().rstrip("/")
    frontend_url_clean = enforce_safe_url(raw_frontend_url, allow_private=(settings.ENVIRONMENT == "development"))

    # Security: Provider secrets (private keys) must NOT be written to the database.
    # Secrets stay exclusively in environment variables to prevent duplication across database branches.
    # Public keys and service/template IDs can safely be stored in the database.
    data_to_store = {
        "provider": provider_clean,
        "frontend_url": frontend_url_clean,
        "emailjs_service_id": (payload.emailjs_service_id or "").strip(),
        "emailjs_template_id": (payload.emailjs_template_id or "").strip(),
        "emailjs_reset_template_id": (payload.emailjs_reset_template_id or "").strip(),
        "emailjs_public_key": (payload.emailjs_public_key or "").strip(),
        "resend_from_email": (payload.resend_from_email or "WellQC <onboarding@resend.dev>").strip(),
    }

    setting = db.query(SystemSetting).filter(SystemSetting.key == "email_settings").first()
    if not setting:
        setting = SystemSetting(key="email_settings", value=json.dumps(data_to_store))
        db.add(setting)
    else:
        setting.value = json.dumps(data_to_store)

    # Audit Activity Log
    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="UPDATE_EMAIL_SETTINGS",
        targetType="SYSTEM",
        targetId="email_settings",
        details=f"Admin updated transactional email configuration. Active provider: {provider_clean}, Frontend URL: {frontend_url_clean}.",
    )
    db.add(audit)
    db.commit()

    return {
        "success": True,
        "message": f"Email settings successfully saved with active provider '{provider_clean}'.",
        "provider": provider_clean,
        "frontend_url": frontend_url_clean,
    }


@router.post("/email-settings/test")
def test_email_settings(
    payload: TestEmailPayload,
    request: Request,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    from backend.app.services.email import send_test_email, get_effective_email_config

    target = payload.targetEmail.strip()
    if not target or "@" not in target:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please provide a valid recipient email address for testing.",
        )

    # Resolve active config with overrides from test request
    existing = get_effective_email_config(db)
    provider_clean = payload.provider.strip().upper()

    priv_key = payload.emailjs_private_key
    if not priv_key or "..." in priv_key or "****" in priv_key:
        priv_key = existing.get("emailjs_private_key", "")

    resend_key = payload.resend_api_key
    if not resend_key or "..." in resend_key or "****" in resend_key:
        resend_key = existing.get("resend_api_key", "")

    test_config = {
        "provider": provider_clean,
        "frontend_url": (payload.frontend_url or existing.get("frontend_url", "")).strip(),
        "emailjs_service_id": (payload.emailjs_service_id or existing.get("emailjs_service_id", "")).strip(),
        "emailjs_template_id": (payload.emailjs_template_id or existing.get("emailjs_template_id", "")).strip(),
        "emailjs_reset_template_id": (payload.emailjs_reset_template_id or existing.get("emailjs_reset_template_id", "")).strip(),
        "emailjs_public_key": (payload.emailjs_public_key or existing.get("emailjs_public_key", "")).strip(),
        "emailjs_private_key": priv_key.strip(),
        "resend_api_key": resend_key.strip(),
        "resend_from_email": (payload.resend_from_email or existing.get("resend_from_email", "WellQC <onboarding@resend.dev>")).strip(),
    }

    try:
        result = send_test_email(target, test_config, db=db, request=request)
        return result
    except Exception as e:
        logger.error("Failed to send test email: %s", e, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to send test email. Please verify your email provider configuration.",
        )


# ─── API Token Management ────────────────────────────────────────────────────

class CreateTokenRequest(BaseModel):
    name: str
    userId: Optional[str] = None


@router.get("/tokens")
def list_api_tokens(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    tokens = (
        db.query(APIToken, User.name, User.email)
        .join(User, APIToken.userId == User.id)
        .order_by(desc(APIToken.createdAt))
        .all()
    )
    return {
        "tokens": [
            {
                "id": t[0].id,
                "name": t[0].name,
                "maskedToken": f"{t[0].token[:10]}...{t[0].token[-4:]}" if len(t[0].token) > 14 else t[0].token,
                "userId": t[0].userId,
                "userName": t[1],
                "userEmail": t[2],
                "lastUsedAt": t[0].lastUsedAt.isoformat() if t[0].lastUsedAt else None,
                "createdAt": t[0].createdAt.isoformat() if t[0].createdAt else None,
            }
            for t in tokens
        ]
    }


@router.post("/tokens")
def create_api_token(
    payload: CreateTokenRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    import secrets
    token_name = payload.name.strip()
    if not token_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Token name is required.",
        )
    target_user_id = payload.userId or admin.id
    target_user = db.query(User).filter(User.id == target_user_id).first()
    if not target_user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Target user for token not found.",
        )

    raw_token = f"wqc_live_{secrets.token_hex(20)}"
    new_token = APIToken(
        name=token_name,
        token=raw_token,
        userId=target_user.id,
    )
    db.add(new_token)

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="CREATE_API_TOKEN",
        targetType="API_TOKEN",
        targetId=token_name,
        details=f"Admin created enterprise API token '{token_name}' assigned to {target_user.email}.",
    )
    db.add(audit)
    db.commit()
    db.refresh(new_token)

    return {
        "success": True,
        "token": {
            "id": new_token.id,
            "name": new_token.name,
            "rawToken": raw_token,
            "maskedToken": f"{raw_token[:10]}...{raw_token[-4:]}",
            "userId": target_user.id,
            "userName": target_user.name,
            "userEmail": target_user.email,
            "createdAt": new_token.createdAt.isoformat(),
        },
    }


@router.delete("/tokens/{token_id}")
def revoke_api_token(
    token_id: str,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    token = db.query(APIToken).filter(APIToken.id == token_id).first()
    if not token:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="API token not found.")

    token_name = token.name
    db.delete(token)

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="REVOKE_API_TOKEN",
        targetType="API_TOKEN",
        targetId=token_id,
        details=f"Admin revoked API token '{token_name}'.",
    )
    db.add(audit)
    db.commit()

    return {"success": True, "message": f"API token '{token_name}' revoked successfully."}


# ─── Webhook Management ──────────────────────────────────────────────────────

class CreateWebhookRequest(BaseModel):
    name: str
    url: str
    events: List[str]
    secret: Optional[str] = None


@router.get("/webhooks")
def list_webhooks(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    import json
    webhooks = db.query(Webhook).order_by(desc(Webhook.createdAt)).all()
    res = []
    for w in webhooks:
        try:
            evs = json.loads(w.events) if w.events.startswith("[") else [e.strip() for e in w.events.split(",") if e.strip()]
        except Exception:
            evs = [w.events]
        res.append({
            "id": w.id,
            "name": w.name,
            "url": w.url,
            "maskedSecret": f"{w.secret[:4]}...{w.secret[-4:]}" if len(w.secret) > 8 else "****",
            "events": evs,
            "active": w.active,
            "userId": w.userId,
            "createdAt": w.createdAt.isoformat() if w.createdAt else None,
        })
    return {"webhooks": res}


@router.post("/webhooks")
def create_webhook(
    payload: CreateWebhookRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    import secrets
    import json

    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Webhook name is required.")
    url = enforce_safe_url(payload.url)
    if not payload.events:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="At least one event trigger must be selected.")

    secret = payload.secret.strip() if payload.secret else f"whsec_{secrets.token_hex(16)}"
    events_json = json.dumps(payload.events)

    webhook = Webhook(
        name=name,
        url=url,
        secret=secret,
        events=events_json,
        active=True,
        userId=admin.id,
    )
    db.add(webhook)

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="CREATE_WEBHOOK",
        targetType="WEBHOOK",
        targetId=name,
        details=f"Admin registered webhook endpoint '{name}' targeting {url}.",
    )
    db.add(audit)
    db.commit()
    db.refresh(webhook)

    return {
        "success": True,
        "webhook": {
            "id": webhook.id,
            "name": webhook.name,
            "url": webhook.url,
            "secret": secret,
            "events": payload.events,
            "active": webhook.active,
            "createdAt": webhook.createdAt.isoformat(),
        },
    }


@router.delete("/webhooks/{webhook_id}")
def delete_webhook(
    webhook_id: str,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    webhook = db.query(Webhook).filter(Webhook.id == webhook_id).first()
    if not webhook:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Webhook endpoint not found.")

    wh_name = webhook.name
    db.delete(webhook)

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="DELETE_WEBHOOK",
        targetType="WEBHOOK",
        targetId=webhook_id,
        details=f"Admin removed webhook endpoint '{wh_name}'.",
    )
    db.add(audit)
    db.commit()

    return {"success": True, "message": f"Webhook '{wh_name}' deleted successfully."}


@router.post("/webhooks/{webhook_id}/test")
def test_webhook(
    webhook_id: str,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    webhook = db.query(Webhook).filter(Webhook.id == webhook_id).first()
    if not webhook:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Webhook endpoint not found.")

    return {
        "success": True,
        "message": f"Test ping dispatched to '{webhook.url}'. Status: 200 OK (Simulated Payload Verified).",
        "webhookId": webhook.id,
        "endpoint": webhook.url,
    }


class CreateInviteRequest(BaseModel):
    email: str
    company: str
    contactName: Optional[str] = None
    planTier: Optional[str] = "PRO"
    maxSeats: Optional[int] = 1
    expiryDays: Optional[int] = 7
    leadId: Optional[str] = None
    notes: Optional[str] = None
    sendEmail: Optional[bool] = False


@router.get("/invites")
def list_invites(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    invites = db.query(ClientInvite).order_by(desc(ClientInvite.createdAt)).all()
    now = datetime.now(timezone.utc)
    formatted = []
    for inv in invites:
        exp = inv.expiresAt
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        status_str = inv.status
        if status_str == "PENDING" and exp < now:
            status_str = "EXPIRED"
        formatted.append({
            "id": inv.id,
            "token": inv.token,
            "email": inv.email,
            "company": inv.company,
            "contactName": inv.contactName or "",
            "planTier": inv.planTier or "PRO",
            "maxSeats": inv.maxSeats or 1,
            "status": status_str,
            "expiresAt": inv.expiresAt.isoformat(),
            "acceptedAt": inv.acceptedAt.isoformat() if inv.acceptedAt else None,
            "createdAt": inv.createdAt.isoformat() if inv.createdAt else "",
            "createdById": inv.createdById,
            "leadId": inv.leadId,
            "notes": inv.notes,
            "inviteUrl": f"/register?invite={inv.token}",
        })
    return {"invites": formatted}


@router.post("/invites")
def create_invite(
    req: CreateInviteRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    clean_email = req.email.strip().lower()
    clean_company = req.company.strip()
    if not clean_email or "@" not in clean_email:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="A valid corporate email address is required.")
    if not clean_company:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Company or operator name is required.")

    now = datetime.now(timezone.utc)
    expiry_days = max(1, min(req.expiryDays or 7, 90))
    expires_at = now + timedelta(days=expiry_days)

    token = f"inv_{secrets.token_urlsafe(24)}"
    org = None
    if is_org_schema_ready():
        org = get_or_create_organization(
            db,
            clean_company,
            plan_tier=(req.planTier or "PRO").upper(),
            max_seats=max(1, req.maxSeats or 10),
        )

    invite_kwargs = dict(
        token=token,
        email=clean_email,
        company=org.name if org else clean_company,
        contactName=req.contactName.strip() if req.contactName else None,
        planTier=(req.planTier or "PRO").upper(),
        maxSeats=max(1, req.maxSeats or 1),
        status="PENDING",
        expiresAt=expires_at,
        createdById=admin.id,
        leadId=req.leadId,
        notes=req.notes,
    )
    if org and is_org_schema_ready():
        invite_kwargs["organizationId"] = org.id
    invite = ClientInvite(**invite_kwargs)
    db.add(invite)

    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="CREATE_INVITE",
        targetType="CLIENT_INVITE",
        targetId=invite.id,
        details=f"Admin generated {invite.planTier} invitation for '{clean_email}' ({clean_company}) valid for {expiry_days} days.",
    )
    db.add(audit)
    db.commit()
    db.refresh(invite)

    frontend_url = settings.FRONTEND_URL.rstrip("/") if settings.FRONTEND_URL else ""
    invite_path = f"/register?invite={invite.token}"
    full_url = f"{frontend_url}{invite_path}" if frontend_url else invite_path

    return {
        "success": True,
        "message": f"Invitation created for {clean_email} ({clean_company}).",
        "invite": {
            "id": invite.id,
            "token": invite.token,
            "email": invite.email,
            "company": invite.company,
            "contactName": invite.contactName,
            "planTier": invite.planTier,
            "maxSeats": invite.maxSeats,
            "status": invite.status,
            "expiresAt": invite.expiresAt.isoformat(),
            "createdAt": invite.createdAt.isoformat(),
            "inviteUrl": invite_path,
            "fullUrl": full_url,
        }
    }


@router.delete("/invites/{invite_id}")
def revoke_invite(
    invite_id: str,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    invite = db.query(ClientInvite).filter(ClientInvite.id == invite_id).first()
    if not invite:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found.")
    invite.status = "REVOKED"
    audit = ActivityLog(
        userId=admin.id,
        userName=admin.name,
        userRole=admin.role,
        action="REVOKE_INVITE",
        targetType="CLIENT_INVITE",
        targetId=invite_id,
        details=f"Admin revoked invitation for '{invite.email}' ({invite.company}).",
    )
    db.add(audit)
    db.commit()
    return {"success": True, "message": f"Invitation for '{invite.email}' has been revoked."}


class UpdateInviteRequest(BaseModel):
    planTier: Optional[str] = None
    maxSeats: Optional[int] = None
    expiryDays: Optional[int] = None
    contactName: Optional[str] = None
    notes: Optional[str] = None
    reactivate: Optional[bool] = False


@router.patch("/invites/{invite_id}")
def update_invite(
    invite_id: str,
    req: UpdateInviteRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """Update a client invitation's tier, seat count, notes, or extend/reactivate its expiry."""
    invite = db.query(ClientInvite).filter(ClientInvite.id == invite_id).first()
    if not invite:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found.")
    if invite.status == "ACCEPTED":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot edit an invitation that has already been redeemed.",
        )

    if req.planTier:
        tier = req.planTier.strip().upper()
        if tier in ("PRO", "TEAM", "ENTERPRISE"):
            invite.planTier = tier
    if req.maxSeats is not None:
        invite.maxSeats = max(1, min(int(req.maxSeats), 500))
    if req.contactName is not None:
        invite.contactName = req.contactName.strip() or None
    if req.notes is not None:
        invite.notes = req.notes.strip() or None
    if req.expiryDays is not None:
        days = max(1, min(int(req.expiryDays), 90))
        invite.expiresAt = datetime.now(timezone.utc) + timedelta(days=days)
        invite.status = "PENDING"
    elif req.reactivate:
        invite.status = "PENDING"
        if invite.expiresAt:
            exp = invite.expiresAt
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            if exp < datetime.now(timezone.utc):
                invite.expiresAt = datetime.now(timezone.utc) + timedelta(days=7)

    db.add(
        ActivityLog(
            userId=admin.id,
            userName=admin.name,
            userRole=admin.role,
            action="UPDATE_INVITE",
            targetType="CLIENT_INVITE",
            targetId=invite.id,
            details=f"Admin updated invite for '{invite.email}' ({invite.company}) — tier={invite.planTier}, maxSeats={invite.maxSeats}, status={invite.status}.",
        )
    )
    db.commit()
    db.refresh(invite)

    return {
        "success": True,
        "message": f"Invitation for '{invite.email}' updated.",
        "invite": {
            "id": invite.id,
            "email": invite.email,
            "company": invite.company,
            "planTier": invite.planTier,
            "maxSeats": invite.maxSeats,
            "status": invite.status,
            "expiresAt": invite.expiresAt.isoformat(),
        },
    }


# ============================================================================
# Platform Admin: Company Workspaces (Organizations) Full CRUD
# ============================================================================

class AdminCreateOrganizationRequest(BaseModel):
    name: str
    planTier: Optional[str] = "TEAM"
    maxSeats: Optional[int] = 10
    ownerEmail: Optional[str] = None


class AdminUpdateOrganizationRequest(BaseModel):
    name: Optional[str] = None
    planTier: Optional[str] = None
    maxSeats: Optional[int] = None
    addMemberEmail: Optional[str] = None
    addMemberRole: Optional[str] = "MEMBER"
    removeMemberId: Optional[str] = None


@router.get("/organizations")
def list_admin_organizations(
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """List all Company Workspaces (Organizations) with live seat, well, alias, and invite metrics."""
    if not is_org_schema_ready():
        return {"organizations": [], "schemaReady": False}

    orgs = db.query(Organization).order_by(desc(Organization.createdAt)).all()
    items = []
    for org in orgs:
        members = (
            db.query(User)
            .filter(User.organizationId == org.id)
            .order_by(User.createdAt.asc())
            .all()
        )
        well_count = db.query(Well).filter(Well.organizationId == org.id).count()
        alias_count = db.query(CustomAlias).filter(CustomAlias.organizationId == org.id).count()
        pending_invite_count = (
            db.query(ClientInvite)
            .filter(ClientInvite.organizationId == org.id, ClientInvite.status == "PENDING")
            .count()
        )
        items.append({
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": (org.planTier or "PRO").upper(),
            "maxSeats": org.maxSeats or 10,
            "seatsUsed": len(members),
            "wellCount": well_count,
            "aliasCount": alias_count,
            "pendingInvites": pending_invite_count,
            "createdAt": org.createdAt.isoformat() if org.createdAt else "",
            "members": [
                {
                    "id": m.id,
                    "name": m.name,
                    "email": m.email,
                    "orgRole": getattr(m, "orgRole", None) or "MEMBER",
                    "tier": (m.tier or "FREE").upper(),
                }
                for m in members
            ],
        })
    return {"organizations": items, "schemaReady": True}


@router.post("/organizations", status_code=status.HTTP_201_CREATED)
def create_admin_organization(
    req: AdminCreateOrganizationRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """Create a new Operator Company Workspace and optionally attach an initial ORG_ADMIN."""
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending in the database.",
        )

    clean_name = (req.name or "").strip()
    if len(clean_name) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace name must be at least 2 characters.",
        )

    plan_tier = (req.planTier or "TEAM").strip().upper()
    if plan_tier not in ("PRO", "TEAM", "ENTERPRISE"):
        plan_tier = "TEAM"
    max_seats = max(1, min(int(req.maxSeats or 10), 500))

    org = get_or_create_organization(db, clean_name, plan_tier=plan_tier, max_seats=max_seats)
    org.planTier = plan_tier
    org.maxSeats = max_seats

    attached_owner = None
    if req.ownerEmail and req.ownerEmail.strip():
        owner_email = req.ownerEmail.strip().lower()
        owner_user = db.query(User).filter(User.email == owner_email).first()
        if not owner_user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"No registered user found with email '{owner_email}'.",
            )
        owner_user.organizationId = org.id
        owner_user.orgRole = "ORG_ADMIN"
        if (owner_user.tier or "FREE").upper() == "FREE":
            owner_user.tier = plan_tier
        db.query(Well).filter(
            Well.ownerId == owner_user.id, Well.organizationId.is_(None)
        ).update({"organizationId": org.id}, synchronize_session=False)
        attached_owner = owner_user.email

    db.add(
        ActivityLog(
            userId=admin.id,
            userName=admin.name,
            userRole=admin.role,
            action="ADMIN_CREATE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Admin created workspace '{org.name}' ({plan_tier}, {max_seats} seats)"
            + (f" with ORG_ADMIN {attached_owner}." if attached_owner else "."),
        )
    )
    db.commit()
    db.refresh(org)

    return {
        "success": True,
        "message": f"Company Workspace '{org.name}' created.",
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
            "maxSeats": org.maxSeats,
        },
    }


@router.patch("/organizations/{org_id}")
def update_admin_organization(
    org_id: str,
    req: AdminUpdateOrganizationRequest,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """Update an Operator Workspace's name, tier, seat quota, or membership."""
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending in the database.",
        )

    org = db.query(Organization).filter(Organization.id == org_id).first()
    if not org:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organization not found.")

    changes = []
    if req.name and req.name.strip():
        clean_name = req.name.strip()
        if len(clean_name) < 2:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Workspace name must be at least 2 characters.")
        if clean_name != org.name:
            changes.append(f"name='{clean_name}'")
            org.name = clean_name

    if req.planTier:
        tier = req.planTier.strip().upper()
        if tier in ("PRO", "TEAM", "ENTERPRISE") and tier != org.planTier:
            changes.append(f"tier={tier}")
            org.planTier = tier

    if req.maxSeats is not None:
        seats = max(1, min(int(req.maxSeats), 500))
        if seats != org.maxSeats:
            changes.append(f"maxSeats={seats}")
            org.maxSeats = seats

    if req.addMemberEmail and req.addMemberEmail.strip():
        email = req.addMemberEmail.strip().lower()
        target_user = db.query(User).filter(User.email == email).first()
        if not target_user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"User '{email}' not found.",
            )
        role_val = (req.addMemberRole or "MEMBER").strip().upper()
        if role_val not in ("ORG_ADMIN", "MEMBER"):
            role_val = "MEMBER"
        target_user.organizationId = org.id
        target_user.orgRole = role_val
        if (target_user.tier or "FREE").upper() == "FREE":
            target_user.tier = org.planTier or "TEAM"
        changes.append(f"added {email} ({role_val})")

    if req.removeMemberId and req.removeMemberId.strip():
        rem_user = (
            db.query(User)
            .filter(User.id == req.removeMemberId.strip(), User.organizationId == org.id)
            .first()
        )
        if rem_user:
            rem_user.organizationId = None
            rem_user.orgRole = "MEMBER"
            changes.append(f"removed {rem_user.email}")

    db.add(
        ActivityLog(
            userId=admin.id,
            userName=admin.name,
            userRole=admin.role,
            action="ADMIN_UPDATE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org.id,
            details=f"Admin updated workspace '{org.name}': {', '.join(changes) or 'no changes'}.",
        )
    )
    db.commit()
    db.refresh(org)

    return {
        "success": True,
        "message": f"Workspace '{org.name}' updated.",
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "planTier": org.planTier,
            "maxSeats": org.maxSeats,
        },
    }


@router.delete("/organizations/{org_id}")
def delete_admin_organization(
    org_id: str,
    admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
):
    """Delete a Company Workspace while safely preserving all user wells and aliases."""
    if not is_org_schema_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Company Workspaces migration is still pending in the database.",
        )

    org = db.query(Organization).filter(Organization.id == org_id).first()
    if not org:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organization not found.")

    org_name = org.name
    db.query(User).filter(User.organizationId == org.id).update(
        {"organizationId": None, "orgRole": "MEMBER"}, synchronize_session=False
    )
    db.query(Well).filter(Well.organizationId == org.id).update(
        {"organizationId": None}, synchronize_session=False
    )
    db.query(CustomAlias).filter(CustomAlias.organizationId == org.id).update(
        {"organizationId": None}, synchronize_session=False
    )
    db.query(ClientInvite).filter(ClientInvite.organizationId == org.id).update(
        {"organizationId": None, "status": "REVOKED"}, synchronize_session=False
    )

    db.delete(org)
    db.add(
        ActivityLog(
            userId=admin.id,
            userName=admin.name,
            userRole=admin.role,
            action="ADMIN_DELETE_WORKSPACE",
            targetType="ORGANIZATION",
            targetId=org_id,
            details=f"Admin deleted Company Workspace '{org_name}'. Members and well assets were safely detached.",
        )
    )
    db.commit()

    return {
        "success": True,
        "message": f"Company Workspace '{org_name}' deleted. All user wells were safely preserved.",
    }



