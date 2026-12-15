"""
Two-Step Cryptographic Human-in-the-Loop (HITL) Approval Gate (Pillar 3).

Design (Assume-Breach):
  High-impact or irreversible mutations (bulk well deletion, workspace disband,
  bulk user deletion, account erasure) are protected by a two-step preview -> confirm flow:
    1. Preview endpoint calculates exact blast radius and calls `issue_approval_token()`
       bound via HMAC-SHA256 to (user_id, action, canonical SHA-256 hash of target payload).
    2. Execute endpoint calls `verify_and_consume_approval_token()` before mutating DB/R2.
       - Single-use nonce (`jti`) prevents replay.
       - Target hash prevents bait-and-switch (approving 1 well then deleting 20).
       - Short TTL (5 minutes) limits stale-approval window.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import threading
import time
from typing import Any, Dict

from fastapi import HTTPException, status

from backend.app.core.config import settings

logger = logging.getLogger("uvicorn.error")

DEFAULT_APPROVAL_TTL_SECONDS = 300  # 5 minutes

# Single-use consumed nonces: jti -> expiry timestamp
_CONSUMED_LOCK = threading.Lock()
_CONSUMED_JTIS: Dict[str, float] = {}


def _canonical_target_hash(target_payload: Any) -> str:
    canonical = json.dumps(target_payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _sign(payload_b64: str) -> str:
    key = (settings.AUTH_SECRET or "wellqc-local-development-secret").encode("utf-8")
    return hmac.new(key, payload_b64.encode("utf-8"), hashlib.sha256).hexdigest()


def _prune_expired_nonces(now: float) -> None:
    expired = [k for k, exp in _CONSUMED_JTIS.items() if exp <= now]
    for k in expired:
        _CONSUMED_JTIS.pop(k, None)


def issue_approval_token(
    user_id: str,
    action: str,
    target_payload: Any,
    ttl_seconds: int = DEFAULT_APPROVAL_TTL_SECONDS,
) -> Dict[str, Any]:
    """
    Issue a short-lived, single-use, HMAC-signed approval token bound to
    `(user_id, action, target_payload)`.
    """
    now = time.time()
    exp = now + max(30, min(ttl_seconds, 900))
    jti = secrets.token_urlsafe(16)
    target_hash = _canonical_target_hash(target_payload)

    body = {
        "jti": jti,
        "uid": str(user_id),
        "act": str(action),
        "th": target_hash,
        "exp": int(exp),
    }
    payload_b64 = base64.urlsafe_b64encode(
        json.dumps(body, separators=(",", ":")).encode("utf-8")
    ).decode("ascii")
    sig = _sign(payload_b64)
    token = f"{payload_b64}.{sig}"

    return {
        "approvalToken": token,
        "action": action,
        "targetHash": target_hash,
        "expiresInSeconds": int(exp - now),
    }


def verify_and_consume_approval_token(
    token: str | None,
    user_id: str,
    action: str,
    target_payload: Any,
) -> Dict[str, Any]:
    """
    Verify HMAC signature, expiry, user binding, action binding, exact target hash,
    and single-use nonce. Raises HTTP 428 if missing, or HTTP 403 if invalid/replayed/mismatched.
    """
    if not token or not isinstance(token, str) or not token.strip():
        raise HTTPException(
            status_code=status.HTTP_428_PRECONDITION_REQUIRED,
            detail="Human approval required. Request a preview first and submit the signed approval token.",
        )

    parts = token.strip().split(".")
    if len(parts) != 2:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid human approval token format.",
        )

    payload_b64, provided_sig = parts
    expected_sig = _sign(payload_b64)
    if not hmac.compare_digest(expected_sig, provided_sig):
        logger.warning("HITL: Tampered approval token rejected for user %s action %s.", user_id, action)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token signature is invalid.",
        )

    try:
        raw = base64.urlsafe_b64decode(payload_b64.encode("ascii"))
        claims = json.loads(raw.decode("utf-8"))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token payload could not be decoded.",
        )

    now = time.time()
    if int(claims.get("exp", 0)) < now:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token has expired. Please review the action again.",
        )

    if str(claims.get("uid")) != str(user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token belongs to a different user.",
        )

    if str(claims.get("act")) != str(action):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token is not valid for this action.",
        )

    expected_hash = _canonical_target_hash(target_payload)
    if not hmac.compare_digest(str(claims.get("th", "")), expected_hash):
        logger.warning(
            "HITL: Target mismatch rejected for user %s action %s (possible bait-and-switch).",
            user_id,
            action,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token does not match the exact targets being modified.",
        )

    jti = str(claims.get("jti", ""))
    if not jti:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Approval token is missing a nonce.",
        )

    with _CONSUMED_LOCK:
        _prune_expired_nonces(now)
        if jti in _CONSUMED_JTIS:
            logger.warning("HITL: Replayed approval token rejected for user %s action %s.", user_id, action)
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Approval token has already been used.",
            )
        _CONSUMED_JTIS[jti] = float(claims["exp"])

    return claims
