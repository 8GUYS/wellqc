"""
Least-Privilege Capability Scope Enforcement (Pillar 2).

Eliminates ambient full-user authority for programmatic / AI agent callers:
  - Interactive human sessions (HttpOnly cookie without a restricted `scopes` claim)
    retain normal interactive capabilities.
  - Scoped / AI agent tokens carry an explicit `scopes` claim and `actorType="agent"`.
  - Automated agents default to read-only + dry-run (`wells:read`, `las:analyze`).
  - Irreversible actions (`allow_agent=False`) are unconditionally blocked for
    `actorType="agent"` tokens even if the agent is fully prompt-injected.
"""

from __future__ import annotations

import logging
from typing import Iterable, Optional, Set

from fastapi import Depends, HTTPException, Request, status

from backend.app.core.dependencies import get_current_user
from backend.app.core.security import create_session_token
from backend.app.models.models import User

logger = logging.getLogger("uvicorn.error")

# Canonical capability scopes
SCOPE_WELLS_READ = "wells:read"
SCOPE_LAS_ANALYZE = "las:analyze"
SCOPE_WELLS_WRITE = "wells:write"
SCOPE_WELLS_DELETE = "wells:delete"
SCOPE_ALIASES_WRITE = "aliases:write"
SCOPE_ORG_ADMIN = "org:admin"
SCOPE_WEBHOOKS_WRITE = "webhooks:write"
SCOPE_ACCOUNT_DELETE = "account:delete"
SCOPE_ADMIN_WRITE = "admin:write"

ALL_SCOPES: frozenset[str] = frozenset({
    SCOPE_WELLS_READ,
    SCOPE_LAS_ANALYZE,
    SCOPE_WELLS_WRITE,
    SCOPE_WELLS_DELETE,
    SCOPE_ALIASES_WRITE,
    SCOPE_ORG_ADMIN,
    SCOPE_WEBHOOKS_WRITE,
    SCOPE_ACCOUNT_DELETE,
    SCOPE_ADMIN_WRITE,
})

# Default least-privilege scopes for AI / automated agents (read-only + dry-run)
AGENT_DEFAULT_SCOPES: frozenset[str] = frozenset({
    SCOPE_WELLS_READ,
    SCOPE_LAS_ANALYZE,
})

# Scopes an automated agent is NEVER allowed to hold
AGENT_FORBIDDEN_SCOPES: frozenset[str] = frozenset({
    SCOPE_WELLS_DELETE,
    SCOPE_ORG_ADMIN,
    SCOPE_WEBHOOKS_WRITE,
    SCOPE_ACCOUNT_DELETE,
    SCOPE_ADMIN_WRITE,
})


def create_scoped_token(
    user: User,
    scopes: Optional[Iterable[str]] = None,
    *,
    actor_type: str = "agent",
) -> str:
    """
    Issue a signed least-privilege token with an explicit `scopes` allowlist.
    For `actor_type == "agent"`, forbidden destructive scopes are stripped automatically.
    """
    requested: Set[str] = set(scopes) if scopes is not None else set(AGENT_DEFAULT_SCOPES)
    valid_scopes = requested & ALL_SCOPES
    if actor_type == "agent":
        valid_scopes -= AGENT_FORBIDDEN_SCOPES
        if not valid_scopes:
            valid_scopes = set(AGENT_DEFAULT_SCOPES)

    return create_session_token(
        {
            "id": user.id,
            "email": user.email,
            "name": user.name,
            "role": user.role,
            "tier": user.tier,
            "actorType": actor_type,
            "scopes": sorted(valid_scopes),
        }
    )


def require_scope(scope: str, *, allow_agent: bool = True):
    """
    FastAPI dependency enforcing least-privilege capability scopes.
    - Rejects `actorType == "agent"` on `allow_agent=False` routes unconditionally.
    - Rejects any scoped token that does not explicitly grant `scope`.
    """

    def _checker(
        request: Request,
        current_user: User = Depends(get_current_user),
    ) -> User:
        actor_type = getattr(request.state, "actor_type", "human")
        token_scopes = getattr(request.state, "token_scopes", None)

        if not allow_agent and actor_type == "agent":
            logger.warning(
                "LEAST_PRIVILEGE: Blocked agent token for user %s on restricted scope '%s' (%s %s).",
                current_user.id,
                scope,
                request.method,
                request.url.path,
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Automated agents cannot perform this irreversible action. A human session is required.",
            )

        if token_scopes is not None and scope not in token_scopes:
            logger.warning(
                "LEAST_PRIVILEGE: Denied user %s missing scope '%s' (granted=%s) on %s %s.",
                current_user.id,
                scope,
                sorted(token_scopes),
                request.method,
                request.url.path,
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Insufficient capability scope: '{scope}' is not granted to this token.",
            )

        return current_user

    _checker.__name__ = f"require_scope_{scope.replace(':', '_')}"
    return _checker
