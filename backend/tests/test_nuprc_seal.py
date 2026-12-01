"""Tests for server-signed HMAC-SHA256 NUPRC regulatory seal generation."""

from backend.app.core.security import compute_nuprc_seal


def test_compute_nuprc_seal_is_keyed_and_authentic(monkeypatch):
    from backend.app.core.config import settings

    monkeypatch.setattr(settings, "REPORT_SIGNING_SECRET", "server-secret-alpha")
    seal_a = compute_nuprc_seal(
        well_name="Oloibiri-01",
        quality_score=92,
        api_no="NUPRC-01",
        well_id="w-1",
        timestamp="2026-12-01T00:00:00Z",
    )
    assert seal_a["isServerSigned"] is True
    assert len(seal_a["hash"]) == 64
    assert seal_a["sealId"].startswith("WQC-NUPRC-OLOIBI-")
    assert "HMAC-SHA256" in seal_a["algorithm"]

    monkeypatch.setattr(settings, "REPORT_SIGNING_SECRET", "server-secret-beta")
    seal_b = compute_nuprc_seal(
        well_name="Oloibiri-01",
        quality_score=92,
        api_no="NUPRC-01",
        well_id="w-1",
        timestamp="2026-12-01T00:00:00Z",
    )
    assert seal_a["hash"] != seal_b["hash"]


def test_compute_nuprc_seal_preserves_zero_score(monkeypatch):
    from backend.app.core.config import settings

    monkeypatch.setattr(settings, "REPORT_SIGNING_SECRET", "secret")
    seal_zero = compute_nuprc_seal(
        well_name="Well-Z",
        quality_score=0,
        api_no="API-Z",
        well_id="w-z",
        timestamp="2026-12-01T00:00:00Z",
    )
    seal_eighty = compute_nuprc_seal(
        well_name="Well-Z",
        quality_score=80,
        api_no="API-Z",
        well_id="w-z",
        timestamp="2026-12-01T00:00:00Z",
    )
    assert seal_zero["hash"] != seal_eighty["hash"]
