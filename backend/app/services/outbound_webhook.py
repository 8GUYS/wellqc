"""
CE2-34 — Outbound Webhook Storage Sync Dispatcher.

Dispatches signed HTTP POST payloads to external subscriber endpoints when
internal WellQC events fire (e.g. well.certified, las.committed).

Design:
- Uses the existing Webhook model (url, secret, events, active, userId).
- Signs each delivery with HMAC-SHA256 over the JSON body, identical to
  the inbound Paystack signature pattern so subscribers verify consistently.
- Retries up to 3 times with exponential back-off (1s → 2s → 4s).
- Runs entirely in an asyncio background task — never blocks the HTTP response.
- No new infrastructure: pure asyncio + httpx.

Signature header: X-WellQC-Signature: sha256=<hex>
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
from datetime import datetime, timezone
from typing import Any

from types import SimpleNamespace
import httpx

from backend.app.core.ai_containment import sanitize_webhook_payload
from backend.app.core.ssrf import SSRFValidationError, validate_safe_url

logger = logging.getLogger("uvicorn.error")

_MAX_RETRIES = 3
_RETRY_BASE_SECONDS = 1.0
_DELIVERY_TIMEOUT_SECONDS = 10


def _sign_payload(secret: str, body: bytes) -> str:
    """Return sha256=<hex> HMAC signature over *body* using *secret*."""
    mac = hmac.new(secret.encode("utf-8"), body, hashlib.sha256)
    return f"sha256={mac.hexdigest()}"


async def _deliver_once(url: str, headers: dict, body: bytes) -> int:
    """Re-validate *url* for SSRF and POST *body* with redirects disabled."""
    validate_safe_url(url)
    async with httpx.AsyncClient(
        timeout=_DELIVERY_TIMEOUT_SECONDS,
        follow_redirects=False,
    ) as client:
        response = await client.post(url, content=body, headers=headers)
        return response.status_code


async def _dispatch_to_subscriber(
    webhook_id: str,
    url: str,
    secret: str,
    event: str,
    payload: dict[str, Any],
) -> None:
    """
    Deliver a signed webhook to a single subscriber URL.
    Retries up to _MAX_RETRIES times on non-2xx or connection errors.
    """
    safe_payload = sanitize_webhook_payload(event, payload)
    body = json.dumps(
        {"event": event, "timestamp": datetime.now(timezone.utc).isoformat(), "data": safe_payload},
        default=str,
    ).encode("utf-8")

    signature = _sign_payload(secret, body)
    headers = {
        "Content-Type": "application/json",
        "X-WellQC-Signature": signature,
        "X-WellQC-Event": event,
        "User-Agent": "WellQC-Webhook/1.0",
    }

    for attempt in range(1, _MAX_RETRIES + 1):
        try:
            status = await _deliver_once(url, headers, body)
            if 200 <= status < 300:
                logger.info(
                    "Webhook %s delivered to %s (attempt %d, status %d)",
                    webhook_id, url, attempt, status,
                )
                return
            logger.warning(
                "Webhook %s non-2xx from %s (attempt %d, status %d)",
                webhook_id, url, attempt, status,
            )
        except SSRFValidationError as exc:
            logger.warning(
                "Webhook %s blocked by delivery-time SSRF guard (%s): %s",
                webhook_id, url, exc,
            )
            return
        except Exception as exc:
            logger.warning(
                "Webhook %s delivery error on attempt %d to %s: %s",
                webhook_id, attempt, url, exc,
            )

        if attempt < _MAX_RETRIES:
            await asyncio.sleep(_RETRY_BASE_SECONDS * (2 ** (attempt - 1)))

    logger.error(
        "Webhook %s exhausted %d retries for event '%s' to %s",
        webhook_id, _MAX_RETRIES, event, url,
    )


async def fire_event(
    event: str,
    payload: dict[str, Any],
    db=None,
    user_id: str | None = None,
    is_admin: bool = False,
) -> None:
    """
    Look up all active Webhook subscribers for *event* and dispatch in parallel.

    When *db* is omitted (recommended for detached background tasks/threads),
    opens a dedicated SessionLocal() with RLS context and closes it cleanly.
    """
    from backend.app.core.database import SessionLocal, set_rls_context
    from backend.app.models.models import Webhook

    own_db = None
    session = db
    try:
        if session is None:
            own_db = SessionLocal()
            set_rls_context(
                own_db,
                SimpleNamespace(id=user_id or "", role="ADMIN" if is_admin else "USER")
                if user_id
                else None,
            )
            session = own_db

        webhooks = (
            session.query(Webhook)
            .filter(Webhook.active == True)  # noqa: E712
            .all()
        )
    except Exception as exc:
        logger.error("fire_event: DB query failed for event '%s': %s", event, exc)
        return
    finally:
        if own_db is not None:
            own_db.close()

    # Filter to those subscribed to this event
    targets = [
        w for w in webhooks
        if event in (w.events or "").split(",")
        or "*" in (w.events or "").split(",")
    ]

    if not targets:
        return

    # Fan-out — all deliveries run concurrently
    tasks = [
        _dispatch_to_subscriber(w.id, w.url, w.secret, event, payload)
        for w in targets
    ]
    await asyncio.gather(*tasks, return_exceptions=True)
