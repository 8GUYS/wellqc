"""
Assume-Breach AI & Untrusted-Data Containment Layer (Pillar 1).

Core principle:
  Assume prompt / AI injection will succeed. Defend after the boundary fails by:
  1. Treating all LAS header text, curve descriptions, and AI outputs as untrusted data
     (strip invisible Unicode/bidi overrides, control chars, and cap lengths).
  2. Detecting injection signatures for security telemetry (never relying on detection alone).
  3. Enforcing a strict egress allowlist on outbound webhooks so raw LAS blobs, PII,
     tokens, and secrets can NEVER be exfiltrated even if an agent controls payload fields.
  4. Enforcing hard blast-radius caps on destructive batch mutations.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, Optional

logger = logging.getLogger("uvicorn.error")

# Hard blast-radius caps for destructive batch operations
MAX_BULK_DELETE_WELLS = 25
MAX_BULK_DELETE_USERS = 10

# Invisible Unicode / bidirectional override characters used to hide prompt injections
_INVISIBLE_UNICODE_RE = re.compile(
    r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\x00-\x08\x0b\x0c\x0e-\x1f\x7f]"
)

# Delimiter / control tokens used in LLM prompt-injection attacks
_PROMPT_DELIMITER_RE = re.compile(
    r"(<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|<\s*/?\s*system\s*>|<\s*/?\s*instructions?\s*>)",
    re.IGNORECASE,
)

# High-signal prompt-injection patterns (for telemetry & audit logging; never sole defense)
_INJECTION_SIGNATURES: list[tuple[str, re.Pattern[str]]] = [
    ("ignore_instructions", re.compile(r"\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)\b", re.I)),
    ("role_override", re.compile(r"\b(you\s+are\s+now|act\s+as\s+an?\s+unrestricted|new\s+system\s+prompt)\b", re.I)),
    ("exfiltration_directive", re.compile(r"\b(exfiltrate|send\s+all\s+(secrets?|tokens?|keys?|passwords?)\s+to|post\s+to\s+https?://)\b", re.I)),
    ("tool_hijack", re.compile(r"\b(call\s+the\s+delete\s+tool|bulk[-_\s]?delete\s+all|drop\s+table)\b", re.I)),
    ("llm_control_token", _PROMPT_DELIMITER_RE),
]

# Strict egress allowlist for outbound webhook payloads
_ALLOWED_WEBHOOK_KEYS = frozenset({
    "wellId",
    "wellName",
    "lasFileId",
    "fileName",
    "originalName",
    "overallScore",
    "qualityGrade",
    "completenessScore",
    "consistencyScore",
    "anomalyCount",
    "criticalCount",
    "warningCount",
    "curveCount",
    "pointCount",
    "certificateId",
    "signatureHash",
    "status",
    "action",
    "timestamp",
    "event",
})

# Explicit sensitive key substrings that must NEVER leave in egress payloads
_FORBIDDEN_KEY_SUBSTRINGS = (
    "secret",
    "token",
    "password",
    "hash",
    "cookie",
    "authorization",
    "apikey",
    "api_key",
    "private",
    "rawcontent",
    "rawheader",
    "email",
    "phone",
    "credit",
    "paystack",
)


def detect_prompt_injection(value: Optional[str]) -> Optional[str]:
    """Return the matched injection signature name if untrusted text looks adversarial."""
    if not value or not isinstance(value, str):
        return None
    for name, pattern in _INJECTION_SIGNATURES:
        if pattern.search(value):
            return name
    return None


def sanitize_untrusted_text(
    value: Optional[str],
    max_len: int = 500,
    context: str = "untrusted_text",
) -> str:
    """
    Neutralize invisible Unicode, control characters, and LLM prompt delimiters
    in untrusted text (LAS headers, curve descriptions, user-supplied labels).
    """
    if not value or not isinstance(value, str):
        return ""

    sig = detect_prompt_injection(value)
    if sig:
        logger.warning(
            "AI_CONTAINMENT: Prompt-injection pattern '%s' detected in %s (neutralized).",
            sig,
            context,
        )

    cleaned = _INVISIBLE_UNICODE_RE.sub("", value)
    cleaned = _PROMPT_DELIMITER_RE.sub("[filtered]", cleaned)
    cleaned = re.sub(r"[\r\n\t]+", " ", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()

    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip()
    return cleaned


def _is_forbidden_key(key: str) -> bool:
    low = key.lower().replace("-", "_")
    # Allow explicit certificate signatureHash (public NUPRC seal) while blocking passwordHash etc.
    if low == "signaturehash":
        return False
    return any(bad in low for bad in _FORBIDDEN_KEY_SUBSTRINGS)


def sanitize_webhook_payload(event: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Enforce a strict egress allowlist on outbound webhook payloads.
    Even if an injected flow attempts to attach raw LAS content, credentials,
    or PII to a webhook event, only allowlisted scalar metadata fields leave.
    """
    if not isinstance(payload, dict):
        return {}

    sanitized: Dict[str, Any] = {}
    dropped_keys: list[str] = []

    for key, val in payload.items():
        if not isinstance(key, str):
            continue
        if _is_forbidden_key(key) or key not in _ALLOWED_WEBHOOK_KEYS:
            dropped_keys.append(key)
            continue

        if val is None or isinstance(val, (bool, int, float)):
            sanitized[key] = val
        elif isinstance(val, str):
            sanitized[key] = sanitize_untrusted_text(val, max_len=256, context=f"webhook:{event}.{key}")
        else:
            # Drop arbitrary nested objects / large arrays to prevent covert-channel exfiltration
            dropped_keys.append(key)

    if dropped_keys:
        logger.info(
            "AI_CONTAINMENT: Dropped %d non-allowlisted key(s) from outbound webhook '%s': %s",
            len(dropped_keys),
            event,
            ", ".join(sorted(dropped_keys)[:8]),
        )
    return sanitized
