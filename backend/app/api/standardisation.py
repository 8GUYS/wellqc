from datetime import datetime, timezone
import logging
import uuid
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.orm import Session

from backend.app.core.database import get_db
from backend.app.core.dependencies import get_current_user
from backend.app.core.rate_limit import RateLimitDependency
from backend.app.core.security import normalize_role
from backend.app.core.tenancy import (
    alias_access_filter,
    can_access_well,
    is_org_schema_ready,
    safe_user_org_id,
    safe_user_org_role,
)
from backend.app.models.models import CustomAlias, Organization, User, Well
from backend.app.schemas.standardisation import (
    AliasCheckRequest,
    AliasCreateRequest,
    AliasUpdateRequest,
)
from backend.app.services.alias_service import (
    count_wells_by_alias_map,
    find_affected_wells,
    recheck_well,
)
from backend.app.services.standardiser import (
    CustomAliasEntry,
    STANDARD_CURVES,
    validate_alias_for_curve,
)

logger = logging.getLogger("uvicorn.error")

router = APIRouter(prefix="/api/standardisation", tags=["standardisation"])


def _safe_record_org_id(record: CustomAlias) -> Optional[str]:
    if not is_org_schema_ready():
        return None
    try:
        return getattr(record, "organizationId", None)
    except Exception:
        return None


def _safe_record_suggest_global(record: CustomAlias) -> bool:
    try:
        return bool(getattr(record, "suggestGlobal", False))
    except Exception:
        return False


def _can_modify_alias(user: User, record: CustomAlias) -> bool:
    """
    Items 41 & 49: Only the creator, a workspace admin of the alias's workspace,
    or a platform ADMIN may edit or delete a custom alias.
    """
    if normalize_role(user.role) == "ADMIN":
        return True
    if record.userId == user.id:
        return True
    if user.email and record.userEmail and record.userEmail.lower() == user.email.lower():
        return True
    rec_org = _safe_record_org_id(record)
    user_org = safe_user_org_id(user)
    if rec_org and user_org and rec_org == user_org and safe_user_org_role(user) == "ORG_ADMIN":
        return True
    return False


def _get_user_aliases(
    db: Session,
    user: Optional[User],
    include_well_counts: bool = False,
) -> List[CustomAliasEntry]:
    # Scoped strictly to this user + their Company Workspace (if any)
    db_records = (
        db.query(CustomAlias)
        .filter(alias_access_filter(user))
        .all()
    )

    counts_map: Dict[str, int] = {}
    if include_well_counts and user is not None and db_records:
        alias_scopes = [
            {
                "id": r.id,
                "alias": r.alias,
                "scope": "company" if _safe_record_org_id(r) else "personal",
            }
            for r in db_records
        ]
        try:
            counts_map = count_wells_by_alias_map(db, user, alias_scopes)
        except Exception:
            counts_map = {}

    db_entries: List[CustomAliasEntry] = []
    seen = set()
    for r in db_records:
        key = (r.standardMnemonic.upper(), r.alias.strip().upper())
        if key not in seen:
            seen.add(key)
            rec_org = _safe_record_org_id(r)
            db_entries.append(
                CustomAliasEntry(
                    id=r.id,
                    alias=r.alias,
                    standardMnemonic=r.standardMnemonic,
                    addedBy=r.addedBy or "You",
                    addedAt=r.addedAt.isoformat() if r.addedAt else datetime.now(timezone.utc).isoformat(),
                    userId=r.userId,
                    userEmail=r.userEmail,
                    organizationId=rec_org,
                    scope="company" if rec_org else "personal",
                    canModify=_can_modify_alias(user, r) if user else False,
                    wellCount=counts_map.get(r.id, 0) if include_well_counts else None,
                    suggestGlobal=_safe_record_suggest_global(r),
                )
            )

    return db_entries


def _workspace_context(db: Session, user: User) -> Dict[str, Any]:
    org_id = safe_user_org_id(user)
    workspace_name = None
    if org_id:
        org = db.query(Organization).filter(Organization.id == org_id).first()
        if org:
            workspace_name = org.name
    return {
        "hasWorkspace": bool(org_id and workspace_name),
        "workspaceName": workspace_name,
        "orgRole": safe_user_org_role(user) if org_id else "SOLO",
    }


@router.get("/curves")
def get_standard_curves(current_user: User = Depends(get_current_user)):
    return {"curves": [c.model_dump() for c in dict.values(STANDARD_CURVES)]}


@router.get("/aliases")
def get_aliases(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    aliases = _get_user_aliases(db, current_user, include_well_counts=True)
    ctx = _workspace_context(db, current_user)
    return {
        "aliases": [a.model_dump() for a in aliases],
        **ctx,
    }


@router.post(
    "/aliases/check",
    dependencies=[Depends(RateLimitDependency(max_requests=60, window_seconds=60, action="alias_check"))],
)
def check_alias_impact(
    req: AliasCheckRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Item 38: Return existing wells that contain a curve matching `req.alias` in the chosen scope."""
    clean_alias = (req.alias or "").strip()
    scope = (req.scope or "personal").strip().lower()
    if scope not in ("personal", "company"):
        scope = "personal"
    affected = find_affected_wells(db, current_user, clean_alias, scope=scope)
    return {
        "alias": clean_alias,
        "scope": scope,
        "affectedWells": affected,
    }


@router.post(
    "/aliases",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="alias_write"))],
)
def create_alias(
    req: AliasCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    clean_curve = req.standardMnemonic.strip().upper() if req.standardMnemonic else ""
    clean_alias = req.alias.strip() if req.alias else ""

    if not clean_curve:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a standard curve type to map this name to.",
        )
    if not clean_alias:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Type the curve name used in your LAS file.",
        )

    user_aliases = _get_user_aliases(db, current_user)
    validation = validate_alias_for_curve(
        clean_alias,
        clean_curve,
        custom_aliases_list=user_aliases,
        current_user_id=current_user.id,
    )

    if not validation.valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=validation.error,
        )

    # Item 46: Always record the signed-in user's name and email server-side; ignore req.addedBy
    added_by = (current_user.name or "").strip() or (current_user.email or "Signed-in User")
    user_id = current_user.id
    user_email = current_user.email or ""

    # Item 41: Respect scope choice ("company" vs "personal")
    req_scope = (req.scope or "personal").strip().lower()
    user_org = safe_user_org_id(current_user)
    alias_org_id = user_org if (req_scope == "company" and user_org) else None
    effective_scope = "company" if alias_org_id else "personal"

    now = datetime.now(timezone.utc)
    alias_kwargs: Dict[str, Any] = dict(
        id=f"alias_{int(now.timestamp() * 1000)}_{uuid.uuid4().hex[:6]}",
        alias=clean_alias,
        standardMnemonic=clean_curve,
        addedBy=added_by,
        addedAt=now,
        userId=user_id,
        userEmail=user_email,
    )
    if is_org_schema_ready():
        alias_kwargs["organizationId"] = alias_org_id
    if req.suggestGlobal:
        alias_kwargs["suggestGlobal"] = True

    new_entry = CustomAlias(**alias_kwargs)
    db.add(new_entry)
    try:
        db.commit()
    except Exception:
        db.rollback()
        logger.error("Failed to persist custom alias %s -> %s", clean_alias, clean_curve, exc_info=True)
        # Item 50: Never report success when DB commit fails
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Couldn't save the alias. Please try again.",
        )

    # Item 38: Optionally re-check selected existing wells
    recheck_results: List[Dict[str, Any]] = []
    if req.applyToWells:
        for wid in req.applyToWells[:50]:
            w = db.query(Well).filter(Well.id == wid).first()
            if not w or not can_access_well(current_user, w):
                continue
            try:
                recheck_results.append(recheck_well(db, w, current_user))
            except Exception:
                logger.error("Failed to re-check well %s after alias creation", wid, exc_info=True)

    entry_dict = {
        "id": new_entry.id,
        "alias": clean_alias,
        "standardMnemonic": clean_curve,
        "addedBy": added_by,
        "addedAt": now.isoformat(),
        "userId": user_id,
        "userEmail": user_email,
        "organizationId": alias_org_id,
        "scope": effective_scope,
        "canModify": True,
        "suggestGlobal": bool(req.suggestGlobal),
    }

    updated_aliases = _get_user_aliases(db, current_user, include_well_counts=True)

    return {
        "message": f"Alias {clean_alias} successfully mapped to {clean_curve}.",
        "entry": entry_dict,
        "aliases": [a.model_dump() for a in updated_aliases],
        "recheckResults": recheck_results,
    }


@router.put(
    "/aliases",
    dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="alias_write"))],
)
def update_alias(
    req: AliasUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    clean_curve = req.standardMnemonic.strip().upper() if req.standardMnemonic else ""
    clean_old = req.oldAlias.strip() if req.oldAlias else ""
    clean_new = req.newAlias.strip() if req.newAlias else ""

    if not clean_curve or not clean_old or not clean_new:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Type the curve name used in your LAS file.",
        )

    user_aliases = _get_user_aliases(db, current_user)
    existing = next(
        (
            e
            for e in user_aliases
            if e.standardMnemonic.upper() == clean_curve
            and e.alias.strip().upper() == clean_old.upper()
        ),
        None,
    )

    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Alias "{req.oldAlias}" was not found under {clean_curve}.',
        )

    db_record = db.query(CustomAlias).filter(CustomAlias.id == existing.id).first()
    if not db_record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Alias "{req.oldAlias}" was not found under {clean_curve}.',
        )

    # Items 41 & 49: Unified owner / workspace-admin / platform-admin permission check
    if not _can_modify_alias(current_user, db_record):
        owner_name = db_record.addedBy or "the creator"
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Only {owner_name} or a workspace admin can change this alias.",
        )

    if clean_old.upper() != clean_new.upper():
        validation = validate_alias_for_curve(
            clean_new,
            clean_curve,
            editing_alias=clean_old,
            custom_aliases_list=user_aliases,
            current_user_id=current_user.id,
        )
        if not validation.valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=validation.error,
            )

    now = datetime.now(timezone.utc)
    db_record.alias = clean_new
    db_record.updatedAt = now
    try:
        db.commit()
    except Exception:
        db.rollback()
        logger.error("Failed to rename custom alias %s -> %s", clean_old, clean_new, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Couldn't update the alias. Please try again.",
        )

    # Item 49: Read record back and verify rename persisted
    refreshed = db.query(CustomAlias).filter(CustomAlias.id == db_record.id).first()
    if not refreshed or refreshed.alias != clean_new:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Couldn't update the alias. Please try again.",
        )

    updated_aliases = _get_user_aliases(db, current_user, include_well_counts=True)

    return {
        "message": f"Alias updated successfully to {clean_new}.",
        "entry": {
            "id": refreshed.id,
            "alias": refreshed.alias,
            "standardMnemonic": clean_curve,
            "addedBy": refreshed.addedBy,
            "addedAt": refreshed.addedAt.isoformat() if refreshed.addedAt else existing.addedAt,
            "userId": refreshed.userId,
            "userEmail": refreshed.userEmail,
            "scope": "company" if _safe_record_org_id(refreshed) else "personal",
            "canModify": True,
        },
        "aliases": [a.model_dump() for a in updated_aliases],
    }


@router.delete(
    "/aliases",
    dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="alias_write"))],
)
async def delete_alias(
    request: Request,
    standardMnemonic: Optional[str] = Query(None),
    alias: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    body_data: Dict[str, Any] = {}
    try:
        raw_body = await request.body()
        if raw_body:
            body_data = await request.json()
    except Exception:
        body_data = {}

    clean_curve = (standardMnemonic or body_data.get("standardMnemonic") or "").strip().upper()
    clean_alias = (alias or body_data.get("alias") or "").strip()
    apply_to_wells = body_data.get("applyToWells") if isinstance(body_data, dict) else None

    if not clean_curve or not clean_alias:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="standardMnemonic and alias are required to delete an alias.",
        )

    user_aliases = _get_user_aliases(db, current_user)
    existing = next(
        (
            e
            for e in user_aliases
            if e.standardMnemonic.upper() == clean_curve
            and e.alias.strip().upper() == clean_alias.upper()
        ),
        None,
    )
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Alias "{clean_alias}" was not found under {clean_curve}.',
        )

    db_record = db.query(CustomAlias).filter(CustomAlias.id == existing.id).first()
    if not db_record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Alias "{clean_alias}" was not found under {clean_curve}.',
        )

    # Items 41 & 49: Unified owner / workspace-admin / platform-admin permission check
    if not _can_modify_alias(current_user, db_record):
        owner_name = db_record.addedBy or "the creator"
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Only {owner_name} or a workspace admin can change this alias.",
        )

    try:
        db.delete(db_record)
        db.commit()
    except Exception:
        db.rollback()
        logger.error("Failed to delete custom alias %s", clean_alias, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Couldn't remove the alias. Please try again.",
        )

    # Item 38: Optionally re-check wells that used this alias
    recheck_results: List[Dict[str, Any]] = []
    if isinstance(apply_to_wells, list) and apply_to_wells:
        for wid in apply_to_wells[:50]:
            w = db.query(Well).filter(Well.id == str(wid)).first()
            if not w or not can_access_well(current_user, w):
                continue
            try:
                recheck_results.append(recheck_well(db, w, current_user))
            except Exception:
                logger.error("Failed to re-check well %s after alias deletion", wid, exc_info=True)

    updated_aliases = _get_user_aliases(db, current_user, include_well_counts=True)

    return {
        "message": f"Alias {clean_alias} removed from {clean_curve}.",
        "aliases": [a.model_dump() for a in updated_aliases],
        "recheckResults": recheck_results,
    }
