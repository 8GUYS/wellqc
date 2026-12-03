"""
Automated Backend Architecture & Security Guardrails.

These tests enforce the non-negotiable rules in `.agents/rules/rules.md`:
1. Every `/api/*` FastAPI route MUST explicitly depend on an auth dependency
   (`get_current_user`, `require_admin`, or `require_paid_subscription`),
   unless it is explicitly allowlisted in `ALLOWED_PUBLIC_ROUTES`.
2. No API module under `backend/app/api/` may leak raw exceptions (`str(e)` /
   `str(exc)`) inside `HTTPException(detail=...)`.
"""

import ast
import os
import sys
from typing import Set
from fastapi.routing import APIRoute

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from backend.app.main import app

AUTH_DEPENDENCIES = {
    "get_current_user",
    "require_admin",
    "require_paid_subscription",
    "require_verified_user",
}

# Explicit allowlist of intentionally public endpoints.
# Any new public endpoint MUST be consciously added here and reviewed.
ALLOWED_PUBLIC_ROUTES = {
    ("GET", "/api/health"),
    ("GET", "/api/standardisation/curves"),
    # Auth lifecycle endpoints (public by design)
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/register"),
    ("POST", "/api/auth/logout"),
    ("GET", "/api/auth/verify-email"),
    ("POST", "/api/auth/resend-verification"),
    ("POST", "/api/auth/forgot-password"),
    ("POST", "/api/auth/reset-password"),
    ("GET", "/api/auth/invite/{token}"),
    # Public pricing catalog & Paystack HMAC-verified webhook
    ("GET", "/api/payments/plans"),
    ("POST", "/api/payments/webhook"),
    # Public lead capture & marketing forms
    ("POST", "/api/leads/demo"),
    ("POST", "/api/leads/contact"),
}


def _collect_dependency_names(dependant) -> Set[str]:
    names: Set[str] = set()
    if dependant is None:
        return names
    for dep in getattr(dependant, "dependencies", []) or []:
        call = getattr(dep, "call", None)
        if call is not None:
            name = getattr(call, "__name__", type(call).__name__)
            names.add(name)
        names.update(_collect_dependency_names(dep))
    return names


def test_all_api_routes_enforce_authentication_or_are_allowlisted():
    unprotected = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        if not route.path.startswith("/api/"):
            continue
        dep_names = _collect_dependency_names(route.dependant)
        has_auth = bool(dep_names & AUTH_DEPENDENCIES)
        for method in sorted(route.methods or []):
            if method in ("HEAD", "OPTIONS"):
                continue
            if not has_auth and (method, route.path) not in ALLOWED_PUBLIC_ROUTES:
                unprotected.append(f"{method} {route.path} (deps={sorted(dep_names)})")

    assert not unprotected, (
        "Unauthenticated API routes detected! Add Depends(get_current_user) / "
        "require_admin / require_paid_subscription, or explicitly allowlist in "
        "ALLOWED_PUBLIC_ROUTES:\n  - " + "\n  - ".join(unprotected)
    )


def test_no_raw_exception_leaks_in_api_http_exceptions():
    """
    Ensures catch-all `except Exception as e:` handlers in `backend/app/api/*.py`
    never pass raw exception text (`e` / `str(e)`) into `HTTPException(detail=...)`.
    Domain-specific `except LASParseError` / `except ValueError` 400 handlers are allowed.
    """
    api_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "../app/api"))
    violations = []

    for fname in sorted(os.listdir(api_dir)):
        if not fname.endswith(".py"):
            continue
        fpath = os.path.join(api_dir, fname)
        with open(fpath, "r", encoding="utf-8") as fh:
            tree = ast.parse(fh.read(), filename=fpath)

        for node in ast.walk(tree):
            if not isinstance(node, ast.ExceptHandler):
                continue
            # Only flag broad catch-all `except Exception as <var>:` handlers
            is_broad = (
                node.type is None
                or (isinstance(node.type, ast.Name) and node.type.id in ("Exception", "BaseException"))
            )
            if not is_broad or not node.name:
                continue
            exc_var = node.name
            for sub in ast.walk(node):
                if isinstance(sub, ast.Call) and isinstance(sub.func, ast.Name) and sub.func.id == "HTTPException":
                    for kw in sub.keywords:
                        if kw.arg != "detail":
                            continue
                        uses_exc = any(
                            isinstance(n, ast.Name) and n.id == exc_var
                            for n in ast.walk(kw.value)
                        )
                        if uses_exc:
                            violations.append(
                                f"backend/app/api/{fname}:{sub.lineno}: broad except leaks `{exc_var}` in HTTPException(detail=...)"
                            )

    assert not violations, (
        "Raw exception string leaked in catch-all HTTPException(detail=...)! "
        "Log with logger.error(..., exc_info=True) and return a safe message:\n  - "
        + "\n  - ".join(violations)
    )
