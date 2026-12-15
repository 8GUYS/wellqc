import numpy as np
from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional, Tuple
from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session, selectinload, defer
from sqlalchemy import desc, asc, or_
from backend.app.core.ai_containment import MAX_BULK_DELETE_WELLS
from backend.app.core.capabilities import SCOPE_WELLS_DELETE, require_scope
from backend.app.core.database import get_db
from backend.app.core.hitl import issue_approval_token, verify_and_consume_approval_token
from backend.app.core.dependencies import get_current_user
from backend.app.core.security import compute_nuprc_seal, normalize_role
from backend.app.core.tenancy import (
    can_access_well,
    is_org_schema_ready,
    safe_user_org_id,
    safe_user_org_role,
    well_access_filter,
)
from backend.app.core.rate_limit import RateLimitDependency
from backend.app.models.models import (
    ActivityLog,
    Anomaly,
    Curve,
    Field,
    FormationMarker,
    LASFile,
    Operator,
    QualityReport,
    User,
    Well,
)
from backend.app.schemas.well import (
    CreateWellRequest,
    WellDetailResponse,
    WellListItem,
    BulkDeleteWellsRequest,
    BulkDeleteWellsResponse,
    CompareWellsRequest,
    FormationMarkerItem,
    SaveFormationMarkersRequest,
)
from backend.app.services.comparison import compare_two_wells, WellComparisonResult
import threading as _threading
import asyncio as _asyncio
from backend.app.services.outbound_webhook import fire_event as _fire_event
from backend.app.services.standardiser import STANDARD_CURVES, standardise_mnemonic

logger = logging.getLogger("uvicorn.error")

router = APIRouter(prefix="/api/wells", tags=["wells"])

_wells_cache: Dict[str, Tuple[float, Any]] = {}
CACHE_TTL_SECONDS = 30.0

def invalidate_wells_cache():
    _wells_cache.clear()

def _extract_curve_summaries(
    latest_report: Optional[QualityReport],
    latest_las_file: Optional[LASFile],
    curve_descriptions: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    if not latest_las_file:
        return []

    desc_map = curve_descriptions or {}

    # Build anomaly lookup per curve mnemonic from the stored QualityReport (Item 23)
    anoms_by_curve: Dict[str, List[Dict[str, Any]]] = {}
    if latest_report and hasattr(latest_report, "anomalies") and latest_report.anomalies:
        for anom in latest_report.anomalies:
            mnem = (getattr(anom, "curveMnemonic", None) or "").strip().upper()
            if not mnem:
                continue
            anoms_by_curve.setdefault(mnem, []).append({
                "curveMnemonic": anom.curveMnemonic,
                "depthStart": anom.depthStart,
                "depthEnd": anom.depthEnd,
                "anomalyType": anom.anomalyType,
                "severity": anom.severity,
                "description": anom.description,
                "suggestedCorrection": anom.suggestedCorrection,
            })

    # Item 24: Prefer stored quality engine scores from reportJson.curveSummaries so well page & upload match 100%
    if latest_report and getattr(latest_report, "reportJson", None):
        try:
            rj = json.loads(latest_report.reportJson)
            stored_summaries = rj.get("curveSummaries") if isinstance(rj, dict) else None
            if isinstance(stored_summaries, list) and stored_summaries:
                enriched: List[Dict[str, Any]] = []
                for cs in stored_summaries:
                    if not isinstance(cs, dict):
                        continue
                    mnem = str(cs.get("mnemonic") or "")
                    mnem_up = mnem.strip().upper()
                    raw_std = str(cs.get("standardMnemonic") or "").strip().upper()
                    std_mnem = raw_std if raw_std in STANDARD_CURVES else "UNKNOWN"
                    cs_anoms = cs.get("anomalies") or anoms_by_curve.get(mnem_up) or []
                    enriched.append({
                        "mnemonic": mnem,
                        "standardMnemonic": std_mnem,
                        "unit": str(cs.get("unit") or ""),
                        "description": desc_map.get(mnem_up, ""),
                        "nullCount": int(cs.get("nullCount") or 0),
                        "totalPoints": int(cs.get("totalPoints") or 0),
                        "nullPercentage": float(cs.get("nullPercentage") or 0.0),
                        "minVal": cs.get("minVal"),
                        "maxVal": cs.get("maxVal"),
                        "meanVal": cs.get("meanVal"),
                        "healthScore": int(cs.get("healthScore") if cs.get("healthScore") is not None else 100),
                        "status": str(cs.get("status") or "EXCELLENT"),
                        "anomalies": cs_anoms,
                    })
                if enriched:
                    return enriched
        except Exception:
            pass

    curves = getattr(latest_las_file, "curves", None)
    if not curves:
        return []

    summaries = []
    for curve in curves:
        mnem_up = (curve.originalMnemonic or "").strip().upper()
        curve_anoms = anoms_by_curve.get(mnem_up, [])
        crit_cnt = sum(1 for a in curve_anoms if str(a.get("severity", "")).upper() == "CRITICAL")
        warn_cnt = sum(1 for a in curve_anoms if str(a.get("severity", "")).upper() in ("WARNING", "MODERATE"))
        null_pct = float(curve.nullPercentage or 0.0)
        health_score = max(
            0,
            min(
                100,
                round(100 - min(30.0, null_pct * 0.5) - min(75.0, crit_cnt * 15.0) - min(40.0, warn_cnt * 8.0)),
            ),
        )
        if health_score >= 90:
            status_str = "EXCELLENT"
        elif health_score >= 75:
            status_str = "GOOD"
        elif health_score >= 50:
            status_str = "POOR"
        else:
            status_str = "CRITICAL"

        summaries.append({
            "mnemonic": curve.originalMnemonic,
            "standardMnemonic": curve.standardMnemonic or "UNKNOWN",
            "unit": curve.unit or "",
            "description": desc_map.get(mnem_up, ""),
            "nullCount": curve.nullCount or 0,
            "totalPoints": curve.totalPoints or 0,
            "nullPercentage": null_pct,
            "minVal": curve.minVal,
            "maxVal": curve.maxVal,
            "meanVal": curve.meanVal,
            "healthScore": health_score,
            "status": status_str,
            "anomalies": curve_anoms,
        })
    return summaries

def _to_well_list_item(
    well: Well,
    current_user: Optional[User] = None,
    include_curve_summaries: bool = True,
) -> Dict[str, Any]:
    latest_las_file = None
    if well.lasFiles:
        sorted_las = sorted(
            well.lasFiles,
            key=lambda lf: lf.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_las_file = sorted_las[0]

    latest_report = None
    if latest_las_file and latest_las_file.reports:
        sorted_reports = sorted(
            latest_las_file.reports,
            key=lambda r: r.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_report = sorted_reports[0]
    elif well.reports:
        sorted_reports = sorted(
            well.reports,
            key=lambda r: r.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_report = sorted_reports[0]

    curve_summaries = (
        _extract_curve_summaries(latest_report, latest_las_file)
        if include_curve_summaries
        else []
    )

    anomaly_cnt = 0
    if latest_report:
        anomaly_cnt = latest_report.anomalyCount if latest_report.anomalyCount is not None else 0

    # Last uploader comes from the latest LAS file first, then well owner
    latest_uploader_name = None
    latest_uploader_email = None
    if latest_las_file and latest_las_file.uploadedBy:
        latest_uploader_name = latest_las_file.uploadedBy.name
        latest_uploader_email = latest_las_file.uploadedBy.email
    elif well.owner:
        latest_uploader_name = well.owner.name
        latest_uploader_email = well.owner.email
    elif well.lasFiles:
        for lf in well.lasFiles:
            if lf.uploadedBy:
                latest_uploader_name = lf.uploadedBy.name
                latest_uploader_email = lf.uploadedBy.email
                break

    latest_uploaded_at = (
        latest_las_file.createdAt.isoformat()
        if latest_las_file and latest_las_file.createdAt
        else (well.createdAt.isoformat() if well.createdAt else None)
    )

    item: Dict[str, Any] = {
        "id": well.id,
        "apiNo": well.apiNo,
        "name": well.name,
        "operatorName": well.operatorName,
        "fieldName": well.fieldName,
        "basin": well.basin,
        "country": well.country,
        "latitude": well.latitude,
        "longitude": well.longitude,
        "elevFt": well.elevFt,
        "tdFt": well.tdFt,
        "startDepth": latest_las_file.startDepth if latest_las_file else None,
        "stopDepth": latest_las_file.stopDepth if latest_las_file else None,
        "depthUnit": (latest_las_file.depthUnit if latest_las_file and latest_las_file.depthUnit else well.depthUnit),
        "status": well.status,
        "qualityScore": well.qualityScore,
        "qualityGrade": well.qualityGrade,
        "latestLasFileName": latest_las_file.originalName if latest_las_file else None,
        "latestLasFileId": latest_las_file.id if latest_las_file else None,
        "latestLasFileCreatedAt": latest_las_file.createdAt.isoformat() if latest_las_file and latest_las_file.createdAt else None,
        "latestReportId": latest_report.id if latest_report else None,
        "fileCount": len(well.lasFiles or []),
        "curveCount": latest_las_file.curveCount if latest_las_file else 0,
        "pointCount": latest_las_file.pointCount if latest_las_file else 0,
        "anomalyCount": anomaly_cnt,
        "ownerId": well.ownerId,
        "uploaderName": latest_uploader_name,
        "uploaderEmail": latest_uploader_email,
        "latestUploaderName": latest_uploader_name,
        "latestUploadedAt": latest_uploaded_at,
        "canDelete": _can_delete_well(current_user, well) if current_user is not None else False,
        "createdAt": well.createdAt.isoformat() if well.createdAt else "",
        "updatedAt": well.updatedAt.isoformat() if well.updatedAt else "",
    }
    if include_curve_summaries:
        item["curveSummaries"] = curve_summaries
        item["signature"] = compute_nuprc_seal(
            well_name=well.name,
            quality_score=well.qualityScore,
            api_no=well.apiNo,
            well_id=well.id,
            timestamp=well.updatedAt.isoformat() if well.updatedAt else None,
        )
    return item


@router.get("")
def list_wells(
    view: Optional[str] = None,
    grade: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = 25,
    offset: int = 0,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    is_table_view = (view or "").strip().lower() == "table"
    norm_grade = (grade or "").strip().upper()
    norm_q = (q or "").strip().lower()
    safe_limit = max(1, min(limit, 100))
    safe_offset = max(0, offset)

    cache_key = (
        f"{current_user.id}:{safe_user_org_id(current_user) or 'solo'}:"
        f"{normalize_role(current_user.role)}:{'table' if is_table_view else 'full'}:"
        f"{norm_grade}:{norm_q}:{safe_limit}:{safe_offset}"
    )
    now = datetime.now(timezone.utc).timestamp()
    if cache_key in _wells_cache:
        cached_ts, cached_data = _wells_cache[cache_key]
        if now - cached_ts < CACHE_TTL_SECONDS:
            return cached_data

    try:
        if is_table_view:
            query = db.query(Well).options(
                selectinload(Well.owner),
                selectinload(Well.lasFiles).options(
                    defer(LASFile.rawContent),
                    defer(LASFile.rawHeader),
                ).selectinload(LASFile.uploadedBy),
                selectinload(Well.lasFiles).selectinload(LASFile.reports).options(
                    defer(QualityReport.reportJson),
                    defer(QualityReport.aiSummary),
                    defer(QualityReport.recommendations),
                ),
                selectinload(Well.reports).options(
                    defer(QualityReport.reportJson),
                    defer(QualityReport.aiSummary),
                    defer(QualityReport.recommendations),
                ),
            )
        else:
            query = db.query(Well).options(
                selectinload(Well.owner),
                selectinload(Well.lasFiles).options(
                    defer(LASFile.rawContent),
                    defer(LASFile.rawHeader),
                ).selectinload(LASFile.curves).options(
                    defer(Curve.dataJson),
                ),
                selectinload(Well.lasFiles).selectinload(LASFile.uploadedBy),
                selectinload(Well.lasFiles).selectinload(LASFile.reports).options(
                    defer(QualityReport.reportJson),
                    defer(QualityReport.aiSummary),
                    defer(QualityReport.recommendations),
                ),
                selectinload(Well.reports).options(
                    defer(QualityReport.reportJson),
                    defer(QualityReport.aiSummary),
                    defer(QualityReport.recommendations),
                ),
            )

        access_expr = well_access_filter(current_user)
        if access_expr is not None:
            query = query.filter(access_expr)
        wells = query.order_by(desc(Well.updatedAt)).all()

        if is_table_view:
            all_items = [_to_well_list_item(w, current_user=current_user, include_curve_summaries=False) for w in wells]

            # Summary counts over ALL user wells by stored grade
            total_wells = len(all_items)
            ready_wells = 0
            needs_repair_wells = 0
            total_curves = 0
            scored_values: List[float] = []

            for item in all_items:
                g = (item.get("qualityGrade") or "").strip().upper()
                if g in ("EXCELLENT", "GOOD"):
                    ready_wells += 1
                elif g in ("POOR", "CRITICAL"):
                    needs_repair_wells += 1
                total_curves += int(item.get("curveCount") or 0)
                if isinstance(item.get("qualityScore"), (int, float)):
                    scored_values.append(float(item["qualityScore"]))

            avg_score = round(sum(scored_values) / len(scored_values)) if scored_values else 0

            # Filter by stored grade
            filtered = all_items
            if norm_grade and norm_grade != "ALL":
                if norm_grade == "NOT_GRADED":
                    filtered = [
                        it for it in filtered
                        if (it.get("qualityGrade") or "").strip().upper()
                        not in ("EXCELLENT", "GOOD", "POOR", "CRITICAL")
                    ]
                else:
                    filtered = [
                        it for it in filtered
                        if (it.get("qualityGrade") or "").strip().upper() == norm_grade
                    ]

            # Server-side search
            if norm_q:
                filtered = [
                    it for it in filtered
                    if norm_q in (it.get("name") or "").lower()
                    or norm_q in (it.get("apiNo") or "").lower()
                    or norm_q in (it.get("operatorName") or "").lower()
                    or norm_q in (it.get("fieldName") or "").lower()
                    or norm_q in (it.get("latestLasFileName") or "").lower()
                ]

            filtered_total = len(filtered)
            page_items = filtered[safe_offset : safe_offset + safe_limit]

            result = {
                "wells": page_items,
                "total": filtered_total,
                "limit": safe_limit,
                "offset": safe_offset,
                "summary": {
                    "totalWells": total_wells,
                    "readyWells": ready_wells,
                    "needsRepairWells": needs_repair_wells,
                    "totalCurves": total_curves,
                    "avgScore": avg_score,
                },
            }
            _wells_cache[cache_key] = (now, result)
            return result

        result = {
            "wells": [
                _to_well_list_item(w, current_user=current_user, include_curve_summaries=True)
                for w in wells
            ]
        }
        _wells_cache[cache_key] = (now, result)
        return result
    except Exception as e:
        logger.error(f"Error listing wells: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Couldn't load your wells. Please try again.",
        )


@router.post("", dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="create_well"))])
def create_well(
    req: CreateWellRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    name = (req.name or "").strip()
    api_no = (req.apiNo or "").strip()

    if not name or not api_no:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Well name and API/UWI are required.",
        )

    operator_name = (req.operatorName or "").strip() or "Unknown Operator"
    field_name = (req.fieldName or "").strip() or "Unassigned Field"
    basin = (req.basin or "").strip() or "Uploaded Wells"
    country = (req.country or "").strip() or "Unknown"

    # Upsert Operator
    op = db.query(Operator).filter(Operator.name == operator_name).first()
    if not op:
        op = Operator(name=operator_name)
        db.add(op)
        db.flush()

    # Upsert Field
    fld = db.query(Field).filter(Field.name == field_name).first()
    if not fld:
        fld = Field(name=field_name, basin=basin, country=country)
        db.add(fld)
        db.flush()
    else:
        fld.basin = basin
        fld.country = country

    # Upsert Well
    well = db.query(Well).filter(Well.apiNo == api_no).first()
    now = datetime.now(timezone.utc)
    if well:
        if not can_access_well(current_user, well):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to modify a well asset owned by another user.",
            )
        well.name = name
        well.operatorName = operator_name
        well.fieldName = field_name
        well.basin = basin
        well.country = country
        well.latitude = req.latitude or 0.0
        well.longitude = req.longitude or 0.0
        well.tdFt = req.tdFt or 0.0
        user_org = safe_user_org_id(current_user)
        if user_org and is_org_schema_ready() and not getattr(well, "organizationId", None):
            well.organizationId = user_org
        well.updatedAt = now
    else:
        well_kwargs = dict(
            apiNo=api_no,
            name=name,
            operatorName=operator_name,
            fieldName=field_name,
            basin=basin,
            country=country,
            latitude=req.latitude or 0.0,
            longitude=req.longitude or 0.0,
            tdFt=req.tdFt or 0.0,
            qualityScore=0,
            qualityGrade="UNVALIDATED",
            ownerId=current_user.id,
        )
        if is_org_schema_ready():
            well_kwargs["organizationId"] = safe_user_org_id(current_user)
        well = Well(**well_kwargs)
        db.add(well)
        db.flush()

    # Activity log
    log = ActivityLog(
        userName="Well Management",
        userRole=normalize_role(current_user.role),
        userId=current_user.id,
        action="CREATE_WELL",
        targetType="WELL",
        targetId=well.id,
        details=f"Created or updated well asset {well.name} ({well.apiNo}).",
    )
    db.add(log)
    db.commit()
    db.refresh(well)
    invalidate_wells_cache()

    # CE2-34: fire well.created outbound webhook (non-blocking).
    # create_well runs in a sync threadpool (no event loop) so we spin a
    # daemon thread with its own asyncio.run() rather than ensure_future().
    _webhook_payload = {
        "wellId": well.id,
        "apiNo": well.apiNo,
        "name": well.name,
        "operatorName": well.operatorName,
        "qualityGrade": well.qualityGrade,
    }
    _user_id = current_user.id
    _is_admin = normalize_role(current_user.role) == "ADMIN"
    _threading.Thread(
        target=lambda: _asyncio.run(
            _fire_event(
                "well.created",
                _webhook_payload,
                user_id=_user_id,
                is_admin=_is_admin,
            )
        ),
        daemon=True,
    ).start()

    return {"well": _to_well_list_item(well)}


def _extract_curves_matrix(well: Well) -> Tuple[Dict[str, Any], float, float, str]:
    """Extract depth array and curves dict from the well's latest LAS file."""
    latest_las_file = None
    if well.lasFiles:
        sorted_las = sorted(
            well.lasFiles,
            key=lambda lf: lf.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_las_file = sorted_las[0]

    depth_array: List[float] = []
    curves_dict: Dict[str, List[float]] = {}
    start_depth = latest_las_file.startDepth if latest_las_file and latest_las_file.startDepth is not None else 0.0
    stop_depth = latest_las_file.stopDepth if latest_las_file and latest_las_file.stopDepth is not None else (well.tdFt or 0.0)
    depth_unit = latest_las_file.depthUnit if latest_las_file and latest_las_file.depthUnit else (well.depthUnit or "FT")

    if latest_las_file and latest_las_file.curves:
        for c in latest_las_file.curves:
            try:
                pts = json.loads(c.dataJson) if c.dataJson else []
            except Exception:
                pts = []

            # Extract depth array from first curve with valid points
            if not depth_array and pts:
                depth_array = [float(p.get("depth", 0.0)) for p in pts if isinstance(p, dict) and "depth" in p]

            vals = [float(p.get("value", -999.25)) for p in pts if isinstance(p, dict) and "value" in p]
            orig_upper = c.originalMnemonic.upper()
            curves_dict[orig_upper] = vals
            if c.standardMnemonic and c.standardMnemonic.upper() != orig_upper:
                curves_dict[c.standardMnemonic.upper()] = vals
            else:
                try:
                    std_res = standardise_mnemonic(c.originalMnemonic, c.unit or "")
                    if std_res and std_res.standard_mnemonic and std_res.standard_mnemonic.upper() != orig_upper:
                        curves_dict[std_res.standard_mnemonic.upper()] = vals
                except Exception:
                    pass

    curves_matrix = {
        "depth": depth_array,
        "curves": curves_dict,
        "nullValue": latest_las_file.nullValue if latest_las_file else None,
    }
    return curves_matrix, start_depth, stop_depth, depth_unit


@router.post("/compare")
def compare_wells_endpoint(
    payload: CompareWellsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    primary_id = (payload.primary_well_id or "").strip()
    offset_id = (payload.offset_well_id or "").strip()

    if not primary_id or not offset_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both primary_well_id and offset_well_id are required.",
        )

    # Fetch both wells
    wells = (
        db.query(Well)
        .options(
            selectinload(Well.owner),
            selectinload(Well.formationMarkers),
            selectinload(Well.lasFiles).selectinload(LASFile.curves),
        )
        .filter(
            or_(
                Well.id == primary_id,
                Well.apiNo == primary_id,
                Well.name == primary_id,
                Well.id == offset_id,
                Well.apiNo == offset_id,
                Well.name == offset_id,
            )
        )
        .all()
    )

    well_a = next((w for w in wells if w.id == primary_id or w.apiNo == primary_id or w.name == primary_id), None)
    well_b = next((w for w in wells if w.id == offset_id or w.apiNo == offset_id or w.name == offset_id), None)

    if not well_a:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Primary well '{primary_id}' not found.",
        )
    if not well_b:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Offset comparison well '{offset_id}' not found.",
        )

    # RBAC check: ADMIN, owner, or same Company Workspace
    if not can_access_well(current_user, well_a):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied: You do not have access to primary well '{well_a.name}'.",
        )
    if not can_access_well(current_user, well_b):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied: You do not have access to offset well '{well_b.name}'.",
        )

    matrix_a, _, _, unit_a = _extract_curves_matrix(well_a)
    matrix_b, _, _, unit_b = _extract_curves_matrix(well_b)

    markers_a_list = [
        {"formationName": m.formationName, "topDepth": m.topDepth, "source": m.source}
        for m in (well_a.formationMarkers or [])
    ]
    markers_b_list = [
        {"formationName": m.formationName, "topDepth": m.topDepth, "source": m.source}
        for m in (well_b.formationMarkers or [])
    ]

    num_pts = min(1000, max(50, payload.num_resample_points or 400))
    result = compare_two_wells(
        well_a_id=well_a.id,
        well_a_name=well_a.name,
        curves_data_a=matrix_a,
        well_b_id=well_b.id,
        well_b_name=well_b.name,
        curves_data_b=matrix_b,
        depth_unit=unit_a or unit_b or "FT",
        num_resample_points=num_pts,
        db_markers_a=markers_a_list,
        db_markers_b=markers_b_list,
    )

    return result.model_dump()


@router.get("/{id}/markers")
def get_well_formation_markers(
    id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    clean_id = (id or "").strip()
    well = (
        db.query(Well)
        .options(
            selectinload(Well.formationMarkers),
            selectinload(Well.lasFiles).selectinload(LASFile.curves),
        )
        .filter(or_(Well.id == clean_id, Well.apiNo == clean_id, Well.name == clean_id))
        .first()
    )
    if not well:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Well '{clean_id}' not found.",
        )

    # Permission check: ADMIN, owner, or same Company Workspace
    if not can_access_well(current_user, well):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to well owner, workspace teammates, or administrators.",
        )

    if well.formationMarkers:
        return {
            "markers": [
                {
                    "id": m.id,
                    "wellId": m.wellId,
                    "formationName": m.formationName,
                    "topDepth": m.topDepth,
                    "bottomDepth": m.bottomDepth,
                    "source": m.source,
                    "pickedBy": m.pickedBy,
                    "notes": m.notes,
                }
                for m in well.formationMarkers
            ]
        }

    # Algorithmic estimation fallback
    matrix, _, _, _ = _extract_curves_matrix(well)
    from backend.app.services.comparison import _estimate_formations
    depths = np.array(matrix.get("depth", []))
    if len(depths) == 0:
        td = float(well.tdFt or 10000.0)
        elev = float(well.elevFt or 0.0)
        depths = np.linspace(elev, td, 100)
    curves = {k: np.array(v) for k, v in matrix.get("curves", {}).items()}
    estimated = _estimate_formations(depths, curves)

    return {
        "markers": [
            {
                "id": None,
                "wellId": well.id,
                "formationName": f"{fname} Formation",
                "topDepth": top_depth,
                "bottomDepth": None,
                "source": "ESTIMATED",
                "pickedBy": "Algorithmic Niger Delta Model",
                "notes": "Estimated from log depth span and Gamma Ray baseline.",
            }
            for fname, top_depth in estimated.items()
            if top_depth is not None
        ]
    }


@router.post("/{id}/markers")
def save_well_formation_markers(
    id: str,
    payload: SaveFormationMarkersRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    clean_id = (id or "").strip()
    well = (
        db.query(Well)
        .options(selectinload(Well.formationMarkers))
        .filter(or_(Well.id == clean_id, Well.apiNo == clean_id, Well.name == clean_id))
        .first()
    )
    if not well:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Well '{clean_id}' not found.",
        )

    # Permission check: ADMIN, owner, or same Company Workspace
    if not can_access_well(current_user, well):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to well owner, workspace teammates, or administrators.",
        )

    # Replace existing markers with updated picks
    db.query(FormationMarker).filter(FormationMarker.wellId == well.id).delete()
    db.flush()

    saved_items = []
    for m in payload.markers:
        new_marker = FormationMarker(
            wellId=well.id,
            formationName=m.formationName,
            topDepth=m.topDepth,
            bottomDepth=m.bottomDepth,
            source=m.source or "VERIFIED",
            pickedBy=m.pickedBy or current_user.name or current_user.email,
            notes=m.notes,
            ownerId=current_user.id,
        )
        db.add(new_marker)
        saved_items.append(new_marker)

    # Audit activity log
    log = ActivityLog(
        userName=current_user.name or "Petrophysicist",
        userRole=normalize_role(current_user.role),
        userId=current_user.id,
        action="UPDATE_FORMATION_MARKERS",
        targetType="WELL",
        targetId=well.id,
        details=f"Updated {len(saved_items)} formation marker tops for well {well.name}.",
    )
    db.add(log)
    db.commit()

    return {
        "success": True,
        "count": len(saved_items),
        "message": f"Successfully saved {len(saved_items)} formation markers for well {well.name}.",
    }


@router.get("/{id}")
def get_well_detail(
    id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    clean_id = (id or "").strip()
    if not clean_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid well ID, API number, or Name is required.",
        )

    # Allow query by internal UUID, API/UWI number, or well name
    well = (
        db.query(Well)
        .options(
            selectinload(Well.owner),
            selectinload(Well.lasFiles).options(
                defer(LASFile.rawContent),
            ).selectinload(LASFile.uploadedBy),
            selectinload(Well.lasFiles).selectinload(LASFile.reports),
            selectinload(Well.lasFiles).selectinload(LASFile.curves),
            selectinload(Well.reports),
        )
        .filter(
            or_(
                Well.id == clean_id,
                Well.apiNo == clean_id,
                Well.name == clean_id,
            )
        )
        .first()
    )
    if not well:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Well with ID, API number, or Name '{clean_id}' not found.",
        )

    # Permission check: ADMIN, owner, or same Company Workspace
    if not can_access_well(current_user, well):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access to this well is restricted to its owner, company workspace, or system administrators.",
        )

    # Sort LAS files by createdAt descending to always resolve the latest upload
    latest_las_file = None
    if well.lasFiles:
        sorted_las = sorted(
            well.lasFiles,
            key=lambda lf: lf.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_las_file = sorted_las[0]

    # Resolve latest quality report from LAS file or direct well report
    latest_report = None
    if latest_las_file and latest_las_file.reports:
        sorted_reports = sorted(
            latest_las_file.reports,
            key=lambda r: r.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_report = sorted_reports[0]
    elif well.reports:
        sorted_reports = sorted(
            well.reports,
            key=lambda r: r.createdAt or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        latest_report = sorted_reports[0]

    # Build parsed ~WELL and ~CURVE header sections (Items 19, 25, 31, 32)
    from backend.app.services.las_header import parse_header_sections
    from backend.app.services.parser import parse_las_content
    from backend.app.services import r2_storage

    raw_header = latest_las_file.rawHeader if latest_las_file and latest_las_file.rawHeader else ""
    header_sections = parse_header_sections(raw_header)
    curve_desc_map: Dict[str, str] = {
        line["mnemonic"].strip().upper(): line.get("description", "")
        for line in header_sections.get("curveLines", [])
        if line.get("mnemonic")
    }

    curve_summaries = _extract_curve_summaries(latest_report, latest_las_file, curve_descriptions=curve_desc_map)

    # Item 18, 20, 22, 40: Load FULL original LAS data (never thinned to 3,000 points), preserve file order,
    # never duplicate curves under standardMnemonic, emit None for missing readings, and compute nullIntervals.
    depth_array: List[float] = []
    curves_dict: Dict[str, List[Optional[float]]] = {}
    curve_info: List[Dict[str, str]] = []
    null_intervals: Dict[str, List[Dict[str, Any]]] = {}

    start_depth = latest_las_file.startDepth if latest_las_file and latest_las_file.startDepth is not None else 0.0
    stop_depth = latest_las_file.stopDepth if latest_las_file and latest_las_file.stopDepth is not None else (well.tdFt or 0.0)
    step_depth = latest_las_file.stepDepth if latest_las_file and latest_las_file.stepDepth is not None else None
    depth_unit = latest_las_file.depthUnit if latest_las_file and latest_las_file.depthUnit else (well.depthUnit or "FT")
    null_value = latest_las_file.nullValue if latest_las_file else None

    full_loaded = False
    if latest_las_file:
        full_text: Optional[str] = None
        r2_key = getattr(latest_las_file, "r2Key", None)
        if r2_key:
            full_text = r2_storage.download_las(r2_key)
        if not full_text:
            # Fetch rawContent only if R2 is not populated (deferred on initial query)
            raw_row = db.query(LASFile.rawContent).filter(LASFile.id == latest_las_file.id).first()
            if raw_row and raw_row[0]:
                full_text = raw_row[0]

        if full_text:
            try:
                parsed_full = parse_las_content(full_text)
                depth_array = [float(d) for d in (parsed_full.data.depth or [])]
                if parsed_full.wellInfo.nullValue is not None and null_value is None:
                    null_value = parsed_full.wellInfo.nullValue

                # Map DB standardMnemonic lookup by originalMnemonic
                db_std_map: Dict[str, str] = {}
                for dbc in (latest_las_file.curves or []):
                    db_std_map[(dbc.originalMnemonic or "").strip().upper()] = dbc.standardMnemonic or "UNKNOWN"

                for c_meta in parsed_full.curves:
                    mnem = c_meta.mnemonic.strip()
                    mnem_up = mnem.upper()
                    std_m = db_std_map.get(mnem_up)
                    if not std_m:
                        std_res = standardise_mnemonic(mnem, c_meta.unit)
                        std_m = std_res.standardMnemonic if std_res.isAutoMatched else "UNKNOWN"
                    raw_vals = parsed_full.data.curves.get(c_meta.mnemonic, [])
                    clean_vals: List[Optional[float]] = []
                    intervals: List[Dict[str, Any]] = []
                    in_gap = False
                    gap_start_idx = 0

                    for idx, v in enumerate(raw_vals):
                        is_missing = (
                            v is None
                            or (isinstance(v, float) and np.isnan(v))
                            or (null_value is not None and isinstance(v, (int, float)) and abs(float(v) - float(null_value)) < 1e-6)
                        )
                        if is_missing:
                            clean_vals.append(None)
                            if not in_gap:
                                in_gap = True
                                gap_start_idx = idx
                        else:
                            clean_vals.append(float(v))
                            if in_gap:
                                if gap_start_idx < len(depth_array) and (idx - 1) < len(depth_array):
                                    intervals.append({
                                        "depthStart": depth_array[gap_start_idx],
                                        "depthEnd": depth_array[idx - 1],
                                        "count": idx - gap_start_idx,
                                    })
                                in_gap = False
                    if in_gap and gap_start_idx < len(depth_array) and len(raw_vals) - 1 < len(depth_array):
                        intervals.append({
                            "depthStart": depth_array[gap_start_idx],
                            "depthEnd": depth_array[len(raw_vals) - 1],
                            "count": len(raw_vals) - gap_start_idx,
                        })

                    curves_dict[mnem] = clean_vals
                    null_intervals[mnem] = intervals
                    desc_txt = c_meta.description or curve_desc_map.get(mnem_up, "")
                    label = f"{mnem} ({std_m})" if std_m and std_m != "UNKNOWN" and std_m.upper() != mnem_up else mnem
                    curve_info.append({
                        "mnemonic": mnem,
                        "standardMnemonic": std_m,
                        "unit": c_meta.unit or "",
                        "description": desc_txt,
                        "label": label,
                    })
                full_loaded = True
            except Exception as parse_err:
                logger.warning("Full raw LAS load fell back to DB curves for well %s: %s", well.id, parse_err)

    if not full_loaded and latest_las_file and latest_las_file.curves:
        # Order DB curves by header ~CURVE order when available
        header_order = {
            line["mnemonic"].strip().upper(): idx
            for idx, line in enumerate(header_sections.get("curveLines", []))
            if line.get("mnemonic")
        }
        ordered_curves = sorted(
            latest_las_file.curves,
            key=lambda c: header_order.get((c.originalMnemonic or "").strip().upper(), 9999),
        )
        for c in ordered_curves:
            try:
                pts = json.loads(c.dataJson) if c.dataJson else []
            except Exception:
                pts = []
            if not depth_array and pts:
                depth_array = [float(p.get("depth", 0.0)) for p in pts if isinstance(p, dict) and "depth" in p]

            mnem = c.originalMnemonic.strip()
            mnem_up = mnem.upper()
            vals: List[Optional[float]] = []
            for p in pts:
                if not isinstance(p, dict):
                    continue
                v = p.get("value")
                is_missing = (
                    v is None
                    or (isinstance(v, float) and np.isnan(v))
                    or (null_value is not None and isinstance(v, (int, float)) and abs(float(v) - float(null_value)) < 1e-6)
                )
                vals.append(None if is_missing else float(v))

            # Item 18: Store curve ONCE under its own file mnemonic (never duplicate under standardMnemonic)
            curves_dict[mnem] = vals
            std_m = c.standardMnemonic or "UNKNOWN"
            desc_txt = curve_desc_map.get(mnem_up, "")
            label = f"{mnem} ({std_m})" if std_m != "UNKNOWN" and std_m.upper() != mnem_up else mnem
            curve_info.append({
                "mnemonic": mnem,
                "standardMnemonic": std_m,
                "unit": c.unit or "",
                "description": desc_txt,
                "label": label,
            })

    # Item 34: Extract missingStandardCurves from reportJson (7 core curves: GR, RHOB, NPHI, DT, RT, CALI, SP)
    core_7 = ["GR", "RHOB", "NPHI", "DT", "RT", "CALI", "SP"]
    missing_std_curves: Optional[List[str]] = None
    if latest_report and getattr(latest_report, "reportJson", None):
        try:
            rj = json.loads(latest_report.reportJson)
            if isinstance(rj, dict) and isinstance(rj.get("missingStandardCurves"), list):
                missing_std_curves = [str(m) for m in rj["missingStandardCurves"]]
        except Exception:
            pass
    if missing_std_curves is None:
        present_std = {
            (ci.get("standardMnemonic") or "").upper()
            for ci in curve_info
            if ci.get("standardMnemonic") and ci.get("standardMnemonic") != "UNKNOWN"
        }
        missing_std_curves = [c for c in core_7 if c not in present_std]

    # Recommendations parsing
    recs: List[str] = []
    if latest_report and latest_report.recommendations:
        try:
            parsed_recs = json.loads(latest_report.recommendations)
            if isinstance(parsed_recs, list):
                recs = [str(r) for r in parsed_recs]
            elif isinstance(parsed_recs, str):
                recs = [parsed_recs]
        except Exception:
            recs = [r.strip() for r in latest_report.recommendations.split("\n") if r.strip()]

    # Anomalies
    anomalies_list = []
    if latest_report and latest_report.anomalies:
        for a in latest_report.anomalies:
            anomalies_list.append({
                "curveMnemonic": a.curveMnemonic,
                "depthStart": a.depthStart,
                "depthEnd": a.depthEnd,
                "anomalyType": a.anomalyType,
                "severity": a.severity,
                "description": a.description,
                "suggestedCorrection": a.suggestedCorrection,
            })

    curves_matrix = {
        "depth": depth_array,
        "curves": curves_dict,
    }

    return {
        "well": _to_well_list_item(well, current_user=current_user),
        "aiSummary": latest_report.aiSummary if latest_report and latest_report.aiSummary else "Upload a LAS file to generate a petrophysical summary.",
        "recommendations": recs,
        "curvesData": curves_matrix,
        "curvesMatrix": curves_matrix,
        "curveInfo": curve_info,
        "nullValue": null_value,
        "nullIntervals": null_intervals,
        "sampleCount": len(depth_array),
        "startDepth": start_depth,
        "stopDepth": stop_depth,
        "stepDepth": step_depth,
        "depthUnit": depth_unit,
        "headerSections": header_sections,
        "missingStandardCurves": missing_std_curves,
        "curveSummaries": curve_summaries,
        "anomalies": anomalies_list,
        "rawHeader": raw_header,
    }


def _can_delete_well(user: User, well: Well) -> bool:
    """
    NUPRC / PIA 2021 Right-to-Purge authorization:
    - Platform ADMIN may purge any well.
    - The uploading owner may permanently purge their own well logs at any time.
    - An ORG_ADMIN may purge wells belonging to their own Company Workspace.
    """
    if normalize_role(user.role) == "ADMIN":
        return True
    if well.ownerId == user.id:
        return True
    user_org = safe_user_org_id(user)
    if user_org and safe_user_org_role(user) == "ORG_ADMIN":
        well_org = getattr(well, "organizationId", None)
        if well_org and well_org == user_org:
            return True
    return False


def _purge_well_r2_objects(well: Well) -> int:
    """
    Hard-purge all raw LAS blobs associated with `well` from Cloudflare R2 object storage
    so zero copies persist outside NUPRC-approved repositories.
    """
    from backend.app.services import r2_storage

    purged = 0
    for lf in getattr(well, "lasFiles", None) or []:
        r2_key = getattr(lf, "r2Key", None)
        if r2_key:
            if r2_storage.delete_las(r2_key):
                purged += 1
    return purged


@router.post(
    "/bulk-delete/preview",
    dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="bulk_delete_preview"))],
    summary="Preview Bulk Delete Wells (HITL Approval Step 1)",
)
def preview_bulk_delete_wells(
    payload: BulkDeleteWellsRequest,
    current_user: User = Depends(require_scope(SCOPE_WELLS_DELETE, allow_agent=False)),
    db: Session = Depends(get_db),
):
    """Pillar 3 (HITL): Compute exact blast radius and issue a single-use signed approval token."""
    clean_ids = [w_id.strip() for w_id in (payload.wellIds or []) if w_id and w_id.strip()]
    if not clean_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No well IDs provided for bulk deletion preview.",
        )
    if len(clean_ids) > MAX_BULK_DELETE_WELLS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Bulk delete is capped at {MAX_BULK_DELETE_WELLS} wells per request to limit blast radius.",
        )

    wells = (
        db.query(Well)
        .options(selectinload(Well.lasFiles))
        .filter(
            or_(
                Well.id.in_(clean_ids),
                Well.apiNo.in_(clean_ids),
                Well.name.in_(clean_ids),
            )
        )
        .all()
    )
    unauthorized = [w for w in wells if not _can_delete_well(current_user, w)]
    if unauthorized:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only delete wells you uploaded.",
        )

    resolved_ids = sorted(w.id for w in wells)
    r2_blob_count = sum(1 for w in wells for lf in (w.lasFiles or []) if getattr(lf, "r2Key", None))
    approval = issue_approval_token(
        user_id=current_user.id,
        action="BULK_DELETE_WELLS",
        target_payload={"wellIds": resolved_ids},
    )

    return {
        "wellCount": len(wells),
        "r2BlobCount": r2_blob_count,
        "wells": [{"id": w.id, "name": w.name} for w in wells],
        "summary": (
            f"Will permanently delete {len(wells)} well(s) and purge {r2_blob_count} stored LAS blob(s)."
        ),
        **approval,
    }


@router.post("/bulk-delete", response_model=BulkDeleteWellsResponse, summary="Bulk Delete Wells")
@router.delete("/bulk-delete", response_model=BulkDeleteWellsResponse, include_in_schema=False)
def bulk_delete_wells(
    payload: Optional[BulkDeleteWellsRequest] = None,
    ids: Optional[str] = None,
    x_approval_token: Optional[str] = Header(None, alias="X-Approval-Token"),
    x_require_approval: Optional[str] = Header(None, alias="X-Require-Approval"),
    current_user: User = Depends(require_scope(SCOPE_WELLS_DELETE, allow_agent=False)),
    db: Session = Depends(get_db),
):
    target_ids = []
    if payload and payload.wellIds:
        target_ids.extend(payload.wellIds)
    if ids:
        target_ids.extend([i.strip() for i in ids.split(",") if i.strip()])

    if not target_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No well IDs provided for bulk deletion.",
        )

    clean_ids = [w_id.strip() for w_id in target_ids if w_id and w_id.strip()]
    if not clean_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No valid well IDs provided for bulk deletion.",
        )
    if len(clean_ids) > MAX_BULK_DELETE_WELLS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Bulk delete is capped at {MAX_BULK_DELETE_WELLS} wells per request to limit blast radius.",
        )

    wells = (
        db.query(Well)
        .options(selectinload(Well.lasFiles))
        .filter(
            or_(
                Well.id.in_(clean_ids),
                Well.apiNo.in_(clean_ids),
                Well.name.in_(clean_ids),
            )
        )
        .all()
    )

    if not wells:
        return {
            "success": True,
            "deletedCount": 0,
            "deletedIds": [],
            "message": "No matching wells found to delete.",
        }

    # Enforce per-well owner / ORG_ADMIN / ADMIN authorization
    unauthorized = [w for w in wells if not _can_delete_well(current_user, w)]
    if unauthorized:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only delete wells you uploaded.",
        )

    # Pillar 3 (HITL): Verify signed single-use approval token whenever supplied or explicitly required
    if x_approval_token is not None or (x_require_approval or "").strip() == "1":
        verify_and_consume_approval_token(
            token=x_approval_token,
            user_id=current_user.id,
            action="BULK_DELETE_WELLS",
            target_payload={"wellIds": sorted(w.id for w in wells)},
        )

    deleted_ids = []
    deleted_names = []
    r2_purged_total = 0

    for well in wells:
        r2_purged_total += _purge_well_r2_objects(well)
        deleted_ids.append(well.id)
        deleted_names.append(well.name)
        db.delete(well)

    if deleted_ids:
        log = ActivityLog(
            userName=current_user.name or "Well Management",
            userRole=normalize_role(current_user.role),
            userId=current_user.id,
            action="BULK_DELETE_WELLS",
            targetType="WELL",
            targetId=",".join(deleted_ids[:10]),
            details=f"NUPRC purge: permanently deleted {len(deleted_ids)} well asset(s) ({r2_purged_total} R2 blob(s) purged): {', '.join(deleted_names[:5])}{'...' if len(deleted_names) > 5 else ''}",
        )
        db.add(log)
        db.commit()

    invalidate_wells_cache()

    return {
        "success": True,
        "deletedCount": len(deleted_ids),
        "deletedIds": deleted_ids,
        "message": f"Permanently purged {len(deleted_ids)} well asset(s) from database and object storage.",
    }


@router.delete("/{id}")
def delete_well(
    id: str,
    current_user: User = Depends(require_scope(SCOPE_WELLS_DELETE, allow_agent=False)),
    db: Session = Depends(get_db),
):
    clean_id = (id or "").strip()
    well = (
        db.query(Well)
        .options(selectinload(Well.lasFiles))
        .filter(
            or_(
                Well.id == clean_id,
                Well.apiNo == clean_id,
                Well.name == clean_id,
            )
        )
        .first()
    )
    if not well:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Well with ID, API number, or Name '{clean_id}' not found.",
        )

    if not _can_delete_well(current_user, well):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only delete wells you uploaded.",
        )

    well_name = well.name
    r2_purged = _purge_well_r2_objects(well)
    db.delete(well)

    # Metadata-only deletion audit log (zero proprietary curve data retained)
    log = ActivityLog(
        userName=current_user.name or "Well Management",
        userRole=normalize_role(current_user.role),
        userId=current_user.id,
        action="DELETE_WELL",
        targetType="WELL",
        targetId=well.id,
        details=f"NUPRC purge: permanently deleted well asset {well_name} ({r2_purged} R2 blob(s) purged).",
    )
    db.add(log)
    db.commit()

    invalidate_wells_cache()

    return {
        "success": True,
        "r2Purged": r2_purged,
        "message": f"Well {well_name} and all associated LAS logs permanently purged from active storage.",
    }


@router.post("/{id}/files/{file_id}/split", summary="Admin: Split a wrongly merged LAS file into its own well")
def split_las_file_into_new_well(
    id: str,
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Item 17: Admin endpoint to move a wrongly merged LASFile into its own Well
    and restore the original Well's metadata from its remaining latest LASFile.
    """
    import os
    import uuid as _uuid
    from backend.app.services.parser import parse_las_content
    from backend.app.services.petro_utils import convert_depth_to_feet

    if normalize_role(current_user.role) != "ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only platform administrators can split merged LAS files.",
        )

    well = (
        db.query(Well)
        .options(selectinload(Well.lasFiles).selectinload(LASFile.reports))
        .filter(Well.id == id)
        .first()
    )
    if not well:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Well not found.")

    target_file = next((lf for lf in (well.lasFiles or []) if lf.id == file_id), None)
    if not target_file:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="LAS file not found on this well.")

    if len(well.lasFiles or []) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Well only has one LAS file; nothing to split.",
        )

    file_stem = os.path.splitext(target_file.originalName or "SPLIT-WELL")[0].strip() or "SPLIT-WELL"
    new_well_kwargs: Dict[str, Any] = dict(
        apiNo=f"{well.apiNo}-SPLIT-{_uuid.uuid4().hex[:6].upper()}",
        name=file_stem,
        operatorName=well.operatorName,
        fieldName=well.fieldName,
        basin=well.basin,
        country=well.country,
        latitude=well.latitude,
        longitude=well.longitude,
        tdFt=convert_depth_to_feet(target_file.stopDepth, target_file.depthUnit or "FT")
        if target_file.stopDepth is not None
        else well.tdFt,
        depthUnit=target_file.depthUnit or well.depthUnit or "FT",
        qualityScore=well.qualityScore,
        qualityGrade=well.qualityGrade,
        status="ACTIVE",
        ownerId=target_file.ownerId or well.ownerId,
    )
    if is_org_schema_ready():
        new_well_kwargs["organizationId"] = getattr(well, "organizationId", None)

    # Extract original metadata from the target file's header if available
    if target_file.rawHeader:
        try:
            parsed_target = parse_las_content(target_file.rawHeader + "\n~ASCII\n0 0\n")
            if parsed_target.wellInfo.company:
                new_well_kwargs["operatorName"] = parsed_target.wellInfo.company
            if parsed_target.wellInfo.field:
                new_well_kwargs["fieldName"] = parsed_target.wellInfo.field
        except Exception:
            pass

    new_well = Well(**new_well_kwargs)
    db.add(new_well)
    db.flush()

    target_file.wellId = new_well.id
    for rpt in target_file.reports or []:
        rpt.wellId = new_well.id
        new_well.qualityScore = rpt.overallScore
        new_well.qualityGrade = rpt.qualityGrade

    # Restore original well metadata from its remaining latest LASFile
    remaining = sorted(
        [lf for lf in (well.lasFiles or []) if lf.id != file_id],
        key=lambda x: x.createdAt or datetime.min.replace(tzinfo=timezone.utc),
        reverse=True,
    )
    if remaining:
        orig_latest = remaining[0]
        if orig_latest.stopDepth is not None:
            well.tdFt = convert_depth_to_feet(orig_latest.stopDepth, orig_latest.depthUnit or "FT")
            well.depthUnit = orig_latest.depthUnit or well.depthUnit
        if orig_latest.rawHeader:
            try:
                parsed_orig = parse_las_content(orig_latest.rawHeader + "\n~ASCII\n0 0\n")
                if parsed_orig.wellInfo.company:
                    well.operatorName = parsed_orig.wellInfo.company
                if parsed_orig.wellInfo.field:
                    well.fieldName = parsed_orig.wellInfo.field
            except Exception:
                pass
        if orig_latest.reports:
            orig_rpt = sorted(
                orig_latest.reports,
                key=lambda r: r.createdAt or datetime.min.replace(tzinfo=timezone.utc),
                reverse=True,
            )[0]
            well.qualityScore = orig_rpt.overallScore
            well.qualityGrade = orig_rpt.qualityGrade

    well.updatedAt = datetime.now(timezone.utc)
    db.commit()
    invalidate_wells_cache()

    return {
        "success": True,
        "originalWellId": well.id,
        "newWellId": new_well.id,
        "newWellName": new_well.name,
        "message": f"Split {target_file.originalName} into new well {new_well.name}.",
    }


@router.post(
    "/{well_id}/recheck",
    dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="well_recheck"))],
)
def recheck_single_well(
    well_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Item 38: Re-check a well from its stored LAS file using current custom aliases."""
    well = db.query(Well).filter(Well.id == well_id).first()
    if not well:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Well not found.")
    if not can_access_well(current_user, well):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to re-check this well.",
        )

    from backend.app.services.alias_service import recheck_well

    try:
        result = recheck_well(db, well, current_user)
    except ValueError:
        logger.warning("Re-check unavailable for well %s", well_id, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Original LAS file is not available for re-checking this well.",
        )
    except Exception:
        logger.error("Failed to re-check well %s", well_id, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Couldn't re-check this well. Please try again.",
        )

    return {
        "success": True,
        **result,
    }