from datetime import datetime, timezone
import json
import os
import uuid
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import or_
from sqlalchemy.orm import Session
from backend.app.core.database import get_db
from backend.app.core.dependencies import get_current_user
from backend.app.core.rate_limit import RateLimitDependency
from backend.app.core.tenancy import alias_access_filter, is_org_schema_ready, safe_user_org_id
from backend.app.models.models import CustomAlias, User
from backend.app.schemas.standardisation import (
    AliasCreateRequest,
    AliasDeleteRequest,
    AliasUpdateRequest,
)
from backend.app.services.standardiser import (
    CustomAliasEntry,
    STANDARD_CURVES,
    validate_alias_for_curve,
)

router = APIRouter(prefix="/api/standardisation", tags=["standardisation"])

def _get_user_aliases(db: Session, user: Optional[User]) -> List[CustomAliasEntry]:
    # Scoped strictly to this user + their Company Workspace (if any)
    db_records = (
        db.query(CustomAlias)
        .filter(alias_access_filter(user))
        .all()
    )

    db_entries: List[CustomAliasEntry] = []
    seen = set()
    for r in db_records:
        key = (r.standardMnemonic.upper(), r.alias.upper())
        if key not in seen:
            seen.add(key)
            db_entries.append(
                CustomAliasEntry(
                    id=r.id,
                    alias=r.alias,
                    standardMnemonic=r.standardMnemonic,
                    addedBy=r.addedBy or "You",
                    addedAt=r.addedAt.isoformat() if r.addedAt else datetime.now(timezone.utc).isoformat(),
                    userId=r.userId,
                    userEmail=r.userEmail,
                )
            )

    return db_entries


@router.get("/curves")
def get_standard_curves():
    return {"curves": [c.model_dump() for c in dict.values(STANDARD_CURVES)]}


@router.get("/aliases")
def get_aliases(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    aliases = _get_user_aliases(db, current_user)
    return {"aliases": [a.model_dump() for a in aliases]}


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
            detail="Standard mnemonic is required.",
        )
    if not clean_alias:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Alias is required.",
        )

    user_aliases = _get_user_aliases(db, current_user)
    validation = validate_alias_for_curve(
        clean_alias, clean_curve, custom_aliases_list=user_aliases
    )

    if not validation.valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=validation.error,
        )

    added_by = (
        req.addedBy.strip()
        if req.addedBy and req.addedBy.strip()
        else (current_user.name if current_user else "Lead Petrophysicist")
    )
    user_id = current_user.id if current_user else "anonymous"
    user_email = current_user.email if current_user else ""

    now = datetime.now(timezone.utc)
    alias_kwargs = dict(
        id=f"alias_{int(now.timestamp() * 1000)}_{uuid.uuid4().hex[:6]}",
        alias=clean_alias,
        standardMnemonic=clean_curve,
        addedBy=added_by,
        addedAt=now,
        userId=user_id,
        userEmail=user_email,
    )
    if is_org_schema_ready():
        alias_kwargs["organizationId"] = safe_user_org_id(current_user)
    new_entry = CustomAlias(**alias_kwargs)
    db.add(new_entry)
    try:
        db.commit()
    except Exception:
        db.rollback()

    # Commit to DB
    entry_dict = {
        "id": new_entry.id,
        "alias": clean_alias,
        "standardMnemonic": clean_curve,
        "addedBy": added_by,
        "addedAt": now.isoformat(),
        "userId": user_id,
        "userEmail": user_email,
    }

    updated_aliases = _get_user_aliases(db, current_user)

    return {
        "message": f"Alias {clean_alias} successfully mapped to {clean_curve}.",
        "entry": entry_dict,
        "aliases": [a.model_dump() for a in updated_aliases],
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
            detail="standardMnemonic, oldAlias, and newAlias are required.",
        )

    user_aliases = _get_user_aliases(db, current_user)
    existing = next(
        (e for e in user_aliases if e.standardMnemonic.upper() == clean_curve and e.alias.strip().upper() == clean_old.upper()),
        None,
    )

    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Alias "{req.oldAlias}" not found under curve {clean_curve} in your account.',
        )

    if clean_old != clean_new:
        validation = validate_alias_for_curve(
            clean_new, clean_curve, editing_alias=clean_old, custom_aliases_list=user_aliases
        )
        if not validation.valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=validation.error,
            )

    # Update in DB with user ownership enforcement
    user_id = current_user.id if current_user else "anonymous"
    user_email = current_user.email if current_user else ""
    user_filter = [CustomAlias.userId == user_id]
    if user_email:
        user_filter.append(CustomAlias.userEmail == user_email)

    db_record = (
        db.query(CustomAlias)
        .filter(
            CustomAlias.id == existing.id,
            or_(*user_filter),
        )
        .first()
    )
    now = datetime.now(timezone.utc)
    if db_record:
        db_record.alias = clean_new
        db_record.updatedAt = now
        db.commit()

    updated_aliases = _get_user_aliases(db, current_user)

    return {
        "message": f"Alias updated successfully to {clean_new}.",
        "entry": {
            "id": existing.id,
            "alias": clean_new,
            "standardMnemonic": clean_curve,
            "addedBy": existing.addedBy,
            "addedAt": existing.addedAt,
            "userId": existing.userId,
            "userEmail": existing.userEmail,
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
    body_data = {}
    # Check body if not in query
    if not standardMnemonic or not alias:
        try:
            body_data = await request.json()
        except Exception:
            pass

    clean_curve = (standardMnemonic or body_data.get("standardMnemonic") or "").strip().upper()
    clean_alias = (alias or body_data.get("alias") or "").strip()

    if not clean_curve or not clean_alias:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="standardMnemonic and alias are required to delete an alias.",
        )

    user_aliases = _get_user_aliases(db, current_user)
    existing = next(
        (e for e in user_aliases if e.standardMnemonic.upper() == clean_curve and e.alias.strip().upper() == clean_alias.upper()),
        None,
    )
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Alias "{clean_alias}" was not found under {clean_curve}.',
        )

    # Delete from DB using exact record ID
    db.query(CustomAlias).filter(
        CustomAlias.id == existing.id,
    ).delete(synchronize_session=False)
    db.commit()

    updated_aliases = _get_user_aliases(db, current_user)

    return {
        "message": f"Alias {clean_alias} removed from {clean_curve}.",
        "aliases": [a.model_dump() for a in updated_aliases],
    }
