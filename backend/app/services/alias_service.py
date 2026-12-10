"""
Alias impact checking and well re-checking service (Items 38 & 41).

Re-reads a well's stored LAS file (from R2 or DB rawContent) with the owner's
current custom aliases, updates stored Curve standardisations, rewrites the
QualityReport and Anomaly rows, updates Well.qualityScore / qualityGrade, and
clears the well-list cache — without requiring a re-upload or consuming a free
upload credit.
"""

from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional

from sqlalchemy import or_
from sqlalchemy.orm import Session, selectinload

from backend.app.core.security import normalize_role
from backend.app.core.tenancy import alias_access_filter, safe_user_org_id
from backend.app.models.models import (
    ActivityLog,
    Anomaly,
    Curve,
    CustomAlias,
    LASFile,
    QualityReport,
    User,
    Well,
)
from backend.app.services import r2_storage
from backend.app.services.ai_analyzer import generate_ai_analysis
from backend.app.services.parser import parse_las_content
from backend.app.services.quality_engine import analyze_well_log_quality
from backend.app.services.standardiser import CustomAliasEntry, standardise_mnemonic

logger = logging.getLogger("uvicorn.error")


def _load_aliases_for_user(db: Session, user: Optional[User]) -> List[CustomAliasEntry]:
    records = db.query(CustomAlias).filter(alias_access_filter(user)).all()
    entries: List[CustomAliasEntry] = []
    seen = set()
    for r in records:
        key = (r.standardMnemonic.upper(), r.alias.strip().upper())
        if key not in seen:
            seen.add(key)
            entries.append(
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
    return entries


def _latest_las_file(well: Well) -> Optional[LASFile]:
    files = list(well.lasFiles or [])
    if not files:
        return None
    files.sort(
        key=lambda f: f.createdAt or datetime.min.replace(tzinfo=timezone.utc),
        reverse=True,
    )
    return files[0]


def _query_wells_for_scope(db: Session, user: User, scope: str) -> List[Well]:
    q = db.query(Well).options(
        selectinload(Well.lasFiles).selectinload(LASFile.curves)
    )
    is_admin = normalize_role(user.role) == "ADMIN"
    org_id = safe_user_org_id(user)
    clean_scope = (scope or "personal").strip().lower()

    if clean_scope == "company" and org_id:
        q = q.filter(or_(Well.organizationId == org_id, Well.ownerId == user.id))
    elif is_admin and clean_scope == "company":
        pass
    else:
        q = q.filter(Well.ownerId == user.id)

    return q.order_by(Well.updatedAt.desc()).all()


def find_affected_wells(
    db: Session,
    user: User,
    alias_name: str,
    scope: str = "personal",
) -> List[Dict[str, Any]]:
    """Return wells in `scope` whose latest LAS file contains a curve named `alias_name`."""
    target = (alias_name or "").strip().upper()
    if not target:
        return []

    wells = _query_wells_for_scope(db, user, scope)
    affected: List[Dict[str, Any]] = []
    for w in wells:
        latest = _latest_las_file(w)
        if not latest or not latest.curves:
            continue
        matched_curve = next(
            (c for c in latest.curves if (c.originalMnemonic or "").strip().upper() == target),
            None,
        )
        if matched_curve:
            affected.append(
                {
                    "id": w.id,
                    "name": w.name,
                    "fileName": latest.originalName or "",
                    "qualityScore": w.qualityScore,
                    "qualityGrade": w.qualityGrade or "NOT_GRADED",
                    "curveMnemonic": matched_curve.originalMnemonic,
                    "currentStandardMnemonic": matched_curve.standardMnemonic or "UNKNOWN",
                }
            )
    return affected


def count_wells_by_alias_map(
    db: Session,
    user: User,
    alias_scopes: List[Dict[str, str]],
) -> Dict[str, int]:
    """
    Efficiently compute how many wells use each alias (by alias ID).
    Avoids N+1 queries when rendering the alias list (Item 41).
    """
    if not alias_scopes:
        return {}

    org_id = safe_user_org_id(user)
    q = db.query(Well).options(
        selectinload(Well.lasFiles).selectinload(LASFile.curves)
    )
    if org_id:
        q = q.filter(or_(Well.organizationId == org_id, Well.ownerId == user.id))
    else:
        q = q.filter(Well.ownerId == user.id)

    wells = q.all()
    well_curves: List[Dict[str, Any]] = []
    for w in wells:
        latest = _latest_las_file(w)
        if not latest or not latest.curves:
            continue
        mnems = {(c.originalMnemonic or "").strip().upper() for c in latest.curves if c.originalMnemonic}
        well_org = None
        try:
            well_org = getattr(w, "organizationId", None)
        except Exception:
            well_org = None
        well_curves.append({"ownerId": w.ownerId, "orgId": well_org, "mnems": mnems})

    counts: Dict[str, int] = {}
    for item in alias_scopes:
        aid = item["id"]
        target = (item["alias"] or "").strip().upper()
        scope = (item.get("scope") or "personal").lower()
        cnt = 0
        for wc in well_curves:
            if target not in wc["mnems"]:
                continue
            if scope == "company" and org_id:
                if wc["orgId"] == org_id or wc["ownerId"] == user.id:
                    cnt += 1
            else:
                if wc["ownerId"] == user.id:
                    cnt += 1
        counts[aid] = cnt
    return counts


def _read_raw_las_content(las_file: LASFile) -> Optional[str]:
    if las_file.r2Key:
        content = r2_storage.download_las(las_file.r2Key)
        if content:
            return content
    if las_file.rawContent:
        return las_file.rawContent
    return None


def recheck_well(
    db: Session,
    well: Well,
    acting_user: User,
) -> Dict[str, Any]:
    """
    Re-check `well` from its stored raw LAS file using current aliases.
    Updates Curve standardisations, QualityReport, Anomaly rows, and Well score/grade.
    """
    latest_file = _latest_las_file(well)
    if not latest_file:
        raise ValueError(f"Well {well.name} has no stored LAS file to re-check.")

    raw_content = _read_raw_las_content(latest_file)
    if not raw_content:
        raise ValueError(f"Original LAS file for {well.name} is not available for re-checking.")

    # Resolve aliases using the well owner's context (or acting user if owner not found)
    owner_user = (
        db.query(User).filter(User.id == well.ownerId).first()
        if well.ownerId
        else acting_user
    ) or acting_user
    aliases = _load_aliases_for_user(db, owner_user)

    # Capture before state
    before_score = well.qualityScore
    before_grade = well.qualityGrade or "NOT_GRADED"
    before_missing: List[str] = []
    latest_report = (
        db.query(QualityReport)
        .filter(QualityReport.lasFileId == latest_file.id)
        .order_by(QualityReport.createdAt.desc())
        .first()
    )
    if latest_report and latest_report.reportJson:
        try:
            rj = json.loads(latest_report.reportJson)
            if isinstance(rj, dict) and isinstance(rj.get("missingStandardCurves"), list):
                before_missing = [str(x).upper() for x in rj["missingStandardCurves"]]
        except Exception:
            pass

    parsed = parse_las_content(raw_content)
    qa = analyze_well_log_quality(parsed, custom_aliases=aliases)
    ai = generate_ai_analysis(parsed, qa)

    # Update Curve records on latest_file
    curves = db.query(Curve).filter(Curve.lasFileId == latest_file.id).all()
    curve_by_mnem: Dict[str, Curve] = {}
    for c in curves:
        curve_by_mnem[(c.originalMnemonic or "").strip().upper()] = c

    for summary in qa.curveSummaries:
        std = standardise_mnemonic(summary.mnemonic, summary.unit, aliases)
        c_rec = curve_by_mnem.get(summary.mnemonic.strip().upper())
        if c_rec:
            c_rec.standardMnemonic = summary.standardMnemonic
            c_rec.confidence = std.confidence
            c_rec.status = (
                "VALID"
                if summary.status == "EXCELLENT"
                else ("STANDARDISED" if summary.status == "GOOD" else "WARNING")
            )

    now = datetime.now(timezone.utc)
    if latest_report:
        latest_report.overallScore = qa.overallScore
        latest_report.qualityGrade = qa.qualityGrade
        latest_report.completenessScore = qa.completenessScore
        latest_report.consistencyScore = qa.consistencyScore
        latest_report.anomalyCount = qa.anomalyCount
        latest_report.aiSummary = ai.summary
        latest_report.recommendations = json.dumps(ai.recommendations)
        latest_report.reportJson = json.dumps(qa.model_dump())
        report_rec = latest_report
        db.query(Anomaly).filter(Anomaly.qualityReportId == report_rec.id).delete(
            synchronize_session=False
        )
    else:
        report_rec = QualityReport(
            wellId=well.id,
            lasFileId=latest_file.id,
            overallScore=qa.overallScore,
            qualityGrade=qa.qualityGrade,
            completenessScore=qa.completenessScore,
            consistencyScore=qa.consistencyScore,
            anomalyCount=qa.anomalyCount,
            aiSummary=ai.summary,
            recommendations=json.dumps(ai.recommendations),
            reportJson=json.dumps(qa.model_dump()),
            ownerId=well.ownerId or acting_user.id,
        )
        db.add(report_rec)
        db.flush()

    for a in qa.anomalies:
        c_rec = curve_by_mnem.get((a.curveMnemonic or "").strip().upper())
        db.add(
            Anomaly(
                qualityReportId=report_rec.id,
                curveId=c_rec.id if c_rec else None,
                curveMnemonic=a.curveMnemonic,
                depthStart=a.depthStart,
                depthEnd=a.depthEnd,
                anomalyType=a.anomalyType,
                severity=a.severity,
                description=a.description,
                suggestedCorrection=a.suggestedCorrection,
                status="OPEN",
                ownerId=well.ownerId or acting_user.id,
            )
        )

    well.qualityScore = qa.overallScore
    well.qualityGrade = qa.qualityGrade
    well.updatedAt = now

    after_missing = [str(x).upper() for x in (qa.missingStandardCurves or [])]
    resolved_missing = [m for m in before_missing if m not in after_missing]
    newly_missing = [m for m in after_missing if m not in before_missing]

    parts: List[str] = []
    if resolved_missing:
        parts.append(f"{', '.join(resolved_missing)} no longer missing")
    if newly_missing:
        parts.append(f"{', '.join(newly_missing)} now missing")
    if before_score is not None and before_score != qa.overallScore:
        parts.append(f"quality score {before_score} to {qa.overallScore}")
    elif before_score is not None:
        parts.append(f"quality score {qa.overallScore}")

    summary_text = (
        f"{well.name} re-checked: {', '.join(parts)}"
        if parts
        else f"{well.name} re-checked (score {qa.overallScore}/100)"
    )

    db.add(
        ActivityLog(
            userId=acting_user.id,
            userName=acting_user.name,
            userRole=normalize_role(acting_user.role),
            action="RECHECK_WELL",
            targetType="WELL",
            targetId=well.id,
            details=summary_text,
        )
    )
    db.commit()

    from backend.app.api.wells import invalidate_wells_cache
    invalidate_wells_cache()

    return {
        "wellId": well.id,
        "wellName": well.name,
        "beforeScore": before_score,
        "afterScore": qa.overallScore,
        "beforeGrade": before_grade,
        "afterGrade": qa.qualityGrade,
        "resolvedMissing": resolved_missing,
        "newlyMissing": newly_missing,
        "summary": summary_text,
    }
