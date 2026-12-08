from datetime import datetime, timezone
import asyncio
import hashlib
import json
import math
import re
import secrets
import uuid
import threading
from typing import Any, AsyncGenerator, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from backend.app.core.database import SessionLocal, get_db, set_rls_context
from backend.app.core.dependencies import get_current_user, get_current_user_optional
from backend.app.core.limits import MAX_BATCH_FILES, MAX_LAS_FILE_BYTES, MAX_LAS_FILE_MB
from backend.app.core.rate_limit import RateLimitDependency
from backend.app.core.security import normalize_role
from backend.app.models.models import (
    ActivityLog,
    Anomaly,
    Curve,
    Field,
    LASFile,
    Operator,
    QualityReport,
    User,
    Well,
)
from backend.app.schemas.las import (
    AnalyzeLASRequest,
    ApplyFixesRequest,
    CleanRequest,
    CommitLASRequest,
    QARequest,
)
from backend.app.schemas.imputation import (
    BenchmarkRequest,
    DiagnoseRequest,
    DropRowsRequest,
    DropRowsResponse,
    ImputationBenchmarkResult,
    ImputeRequest,
    ImputeResponse,
    MissingValueDiagnostic,
)
from backend.app.services.ai_analyzer import generate_ai_analysis
from backend.app.services.cleaner import clean_las_log_data, CleaningOptions, NullMarkerMissingError
from backend.app.services.diagnostics import diagnose_missing_value_causes
from backend.app.services.imputation import (
    benchmark_imputation_methods,
    drop_missing_rows,
    run_single_strategy,
)
from backend.app.services.parser import parse_las_content, ParsedLAS, LASParseError
from backend.app.services.quality_engine import analyze_well_log_quality
from backend.app.services.standardiser import (
    CustomAliasEntry,
    get_custom_aliases,
    standardise_mnemonic,
)
from backend.app.api.standardisation import _get_user_aliases
from backend.app.services.ingestion_service import commit_las_file_transaction
from backend.app.services import job_store
from backend.app.services.outbound_webhook import fire_event as _fire_event

router = APIRouter(prefix="/api/las", tags=["las"])


def _parse_or_400(content: str, aliases: Optional[List[CustomAliasEntry]] = None) -> ParsedLAS:
    try:
        return parse_las_content(content, custom_aliases=aliases)
    except LASParseError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


@router.post("/check")
def check_limit(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tier = (current_user.tier or "FREE").upper()
    role = normalize_role(current_user.role)
    is_licensed = tier in ("PRO", "TEAM", "ENTERPRISE") or role == "ADMIN"
    return {
        "allowed": is_licensed,
        "tier": tier,
        "freeChecksUsed": 0,
        "maxFreeChecks": 0,
        "remainingChecks": None if is_licensed else 0,
        "limitReached": not is_licensed,
        "licenseRequired": not is_licensed,
    }


@router.get("/check")
def get_check_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tier = (current_user.tier or "FREE").upper()
    role = normalize_role(current_user.role)
    is_licensed = tier in ("PRO", "TEAM", "ENTERPRISE") or role == "ADMIN"
    return {
        "tier": tier,
        "freeChecksUsed": 0,
        "maxFreeChecks": 0,
        "remainingChecks": None if is_licensed else 0,
        "limitReached": not is_licensed,
        "licenseRequired": not is_licensed,
    }


def _enforce_las_file_size(content: str, file_name: str) -> None:
    if len(content.encode("utf-8")) > MAX_LAS_FILE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File '{file_name}' exceeds the {MAX_LAS_FILE_MB}MB per-file size limit.",
        )


@router.post(
    "/analyze",
    dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="las_compute"))],
)
def analyze_las_endpoint(
    req: AnalyzeLASRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    content = (req.content or req.lasText or "").strip()
    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LAS file content is required.",
        )
    _enforce_las_file_size(content, getattr(req, "fileName", None) or "uploaded-well-log.las")

    server_aliases = _get_user_aliases(db, current_user)
    parsed = _parse_or_400(content, server_aliases)
    qa = analyze_well_log_quality(parsed, server_aliases)
    ai = generate_ai_analysis(parsed, qa)

    return {
        "parsed": parsed.model_dump(),
        "qa": qa.model_dump(),
        "ai": ai.model_dump(),
        "warnings": parsed.warnings,
    }


@router.post(
    "/qa",
    dependencies=[Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="las_compute"))],
)
def rerun_qa_endpoint(
    req: QARequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    server_aliases = _get_user_aliases(db, current_user)
    qa = analyze_well_log_quality(req.parsed, server_aliases)
    return qa.model_dump()

MAX_RUNNING = 2    # uploads worked on at the same time
MAX_IN_LINE = 15   # running plus waiting; more than this get "busy"

_running = threading.BoundedSemaphore(MAX_RUNNING)
_count_lock = threading.Lock()
_in_line = 0


def upload_gate():
    global _in_line
    with _count_lock:
        if _in_line >= MAX_IN_LINE:
            raise HTTPException(
                status_code=503,
                detail="Server busy, try again in 30 seconds",
                headers={"Retry-After": "30"},
            )
        _in_line += 1
    try:
        _running.acquire()
        try:
            yield
        finally:
            _running.release()
    finally:
        with _count_lock:
            _in_line -= 1
@router.post(
    "",
    dependencies=[
        Depends(upload_gate),
        Depends(RateLimitDependency(max_requests=30, window_seconds=60, action="las_upload")),
    ],
)
def handle_las(
    req: CommitLASRequest,
    action: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    content = (req.content or req.lasText or "").strip()
    file_name = (req.fileName or "").strip() or "uploaded-well-log.las"

    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LAS file content is required.",
        )
    _enforce_las_file_size(content, file_name)

    server_aliases = _get_user_aliases(db, current_user)
    parsed = _parse_or_400(content, server_aliases)
    qa = analyze_well_log_quality(parsed, server_aliases)
    ai = generate_ai_analysis(parsed, qa)

    # ── Pre-check mode: return in-memory QA & AI analysis without DB write ──
    if action == "precheck":
        curve_mappings = []
        for c in parsed.curves:
            std = standardise_mnemonic(c.mnemonic, c.unit, server_aliases)
            curve_mappings.append({
                "rawMnemonic": c.mnemonic,
                "standardMnemonic": std.standardMnemonic,
                "confidence": std.confidence,
                "unit": c.unit,
                "unitMismatch": std.unitMismatch,
            })

        anomalies_list = [
            {
                "curveMnemonic": a.curveMnemonic,
                "depthStart": a.depthStart,
                "depthEnd": a.depthEnd,
                "anomalyType": a.anomalyType,
                "severity": a.severity,
                "description": a.description,
                "suggestedCorrection": a.suggestedCorrection,
            }
            for a in qa.anomalies
        ]

        return {
            "wellName": parsed.wellInfo.wellName,
            "company": parsed.wellInfo.company,
            "field": parsed.wellInfo.field,
            "apiUwi": parsed.wellInfo.apiUwi,
            "startDepth": parsed.wellInfo.startDepth,
            "stopDepth": parsed.wellInfo.stopDepth,
            "step": parsed.wellInfo.step,
            "depthUnit": parsed.wellInfo.depthUnit,
            "totalPoints": parsed.totalPoints,
            "curveCount": len(parsed.curves) + (1 if parsed.depthCurve else 0),
            "warnings": parsed.warnings,
            "overallScore": qa.overallScore,
            "qualityGrade": qa.qualityGrade,
            "completenessScore": qa.completenessScore,
            "consistencyScore": qa.consistencyScore,
            "anomalyCount": qa.anomalyCount,
            "criticalCount": qa.criticalCount,
            "warningCount": qa.warningCount,
            "curveMappings": curve_mappings,
            "anomalies": anomalies_list,
            "aiSummary": ai.summary,
            "recommendations": ai.recommendations,
            "curveSummaries": [c.model_dump() for c in qa.curveSummaries],
        }

    user = current_user
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication is required to upload LAS files to the database.",
        )

    tier = (user.tier or "FREE").upper()
    role = normalize_role(user.role)
    if tier not in ("PRO", "TEAM", "ENTERPRISE") and role != "ADMIN":
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail="An active WellQC+ Professional, Team Workspace, or Enterprise license is required to ingest LAS files. Visit /pricing to activate your license.",
        )

    return commit_las_file_transaction(
        db=db,
        user=user,
        parsed=parsed,
        qa=qa,
        ai=ai,
        raw_file_name=file_name,
        content=content,
        server_aliases=server_aliases,
        merge_mode=req.mergeMode,
    )


@router.post(
    "/clean",
    dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="las_clean"))],
)
def clean_las(
    req: CleanRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    content = (req.content or "").strip()
    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LAS file content is required for cleaning.",
        )

    server_aliases = _get_user_aliases(db, current_user)
    parsed = _parse_or_400(content, server_aliases)
    initial_qa = analyze_well_log_quality(parsed, custom_aliases=server_aliases)
    try:
        result = clean_las_log_data(
            parsed,
            initial_qa,
            req.options or CleaningOptions(),
            custom_aliases=server_aliases,
        )
    except NullMarkerMissingError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    return {
        "success": True,
        "cleanedLas": result.cleanedLas.model_dump(),
        "cleanedQa": result.cleanedQa.model_dump(),
        "verificationReport": result.verificationReport.model_dump(),
        "cleanedLasText": result.cleanedLasText,
        "cleanedCsvText": result.cleanedCsvText,
    }


@router.post("/apply-fixes")
def apply_fixes(
    req: ApplyFixesRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not req.wellId:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Target wellId is required.",
        )
    if not req.approvedFixes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No approved fixes were provided.",
        )

    server_aliases = _get_user_aliases(db, current_user)
    target_las: Optional[ParsedLAS] = None
    if req.rawLas:
        target_las = req.rawLas
    elif req.rawLasContent:
        target_las = _parse_or_400(req.rawLasContent, server_aliases)
    elif req.wellId not in ("upload-session", "benchmark-01"):
        db_well = db.query(Well).filter(Well.id == req.wellId).first()
        if db_well:
            is_admin = (normalize_role(current_user.role) == "ADMIN")
            is_owner = (db_well.ownerId == current_user.id)
            if not is_admin and not is_owner:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Access to apply fixes to this well is restricted to its owner or system administrators.",
                )
            if db_well.lasFiles:
                latest_file = db_well.lasFiles[0]
                if latest_file.rawHeader:
                    target_las = _parse_or_400(latest_file.rawHeader, server_aliases)
        else:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Well with ID '{req.wellId}' not found.",
            )

    if not target_las:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Could not find or reconstruct target LAS data for applying fixes.",
        )

    opt_duplicateDepthPruning = False
    opt_depthGapInterpolation = False
    opt_despiking = False
    opt_outlierClipping = False
    opt_flatlineHandling = False
    opt_unitStandardization = False
    imputation_strategy = "NONE"

    for f in req.approvedFixes:
        op = f.optionId
        anom_type = (f.anomalyType or "").upper()

        if op in ("DEDUPLICATE_KEEP_FIRST", "AVERAGE_DUPLICATES", "DEDUPLICATE_PRIMARY_CHANNEL"):
            opt_duplicateDepthPruning = True
        elif op in ("UNIFORM_STEP_RESAMPLE", "CUBIC_SPLINE_INTERPOLATION"):
            opt_depthGapInterpolation = True
        elif op in ("MEDIAN_DESPIKING", "GRADIENT_THRESHOLD_CLIP", "NULLIFY_FOR_IMPUTATION"):
            opt_despiking = True
        elif op in ("PHYSICAL_LIMIT_CLIP", "SIGMA_CLIP", "CLIP_TO_PHYSICAL_RANGE"):
            opt_outlierClipping = True
        elif op in ("NULLIFY_STUCK_INTERVAL", "INTERPOLATE_STUCK_INTERVAL"):
            opt_flatlineHandling = True
        elif op in ("AUTO_CONVERT_STANDARDIZE",):
            opt_unitStandardization = True
        elif op in ("KNN_IMPUTATION", "NULLIFY_AND_KNN_IMPUTE"):
            imputation_strategy = "KNN"
        elif op in ("LINEAR_INTERPOLATION", "NULLIFY_FOR_IMPUTATION", "INTERPOLATE_STUCK_INTERVAL", "MEDIAN_IMPUTATION"):
            if imputation_strategy == "NONE":
                imputation_strategy = "LINEAR"
        elif op == "AUTO_RECOMMENDED_FIX":
            if anom_type == "DUPLICATE_DEPTH":
                opt_duplicateDepthPruning = True
            elif anom_type == "DEPTH_GAP":
                opt_depthGapInterpolation = True
            elif anom_type == "EXTREME_SPIKE":
                opt_despiking = True
            elif anom_type in ("IMPOSSIBLE_VALUE", "OUTLIER_VALUE"):
                opt_outlierClipping = True
            elif anom_type == "FLATLINE":
                opt_flatlineHandling = True
            elif anom_type in ("UNIT_MISMATCH", "UNIT_INFERRED"):
                opt_unitStandardization = True
            elif anom_type == "NULL_CLUSTER":
                imputation_strategy = "KNN"

    if opt_depthGapInterpolation and imputation_strategy == "NONE":
        imputation_strategy = "LINEAR"

    cleaning_options = CleaningOptions(
        despiking=opt_despiking,
        outlierClipping=opt_outlierClipping,
        unitStandardization=opt_unitStandardization,
        duplicateDepthPruning=opt_duplicateDepthPruning,
        flatlineHandling=opt_flatlineHandling,
        depthGapInterpolation=opt_depthGapInterpolation,
        imputationStrategy=imputation_strategy,
    )

    try:
        clean_result = clean_las_log_data(
            target_las,
            options=cleaning_options,
            custom_aliases=server_aliases,
        )
    except NullMarkerMissingError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    # Activity log
    log = ActivityLog(
        userName=current_user.name,
        userRole=normalize_role(current_user.role),
        userId=current_user.id,
        action="RUN_QA",
        targetType="WELL",
        targetId=req.wellId,
        details=f"Applied {len(req.approvedFixes)} verified QC fixes to well {req.wellId}. Score improved to {clean_result.cleanedQa.overallScore}/100.",
    )
    db.add(log)
    db.commit()

    return {
        "success": True,
        "message": f"Successfully applied {len(req.approvedFixes)} anomaly fixes.",
        "cleanedLas": clean_result.cleanedLas.model_dump(),
        "cleanedQa": clean_result.cleanedQa.model_dump(),
        "verificationReport": clean_result.verificationReport.model_dump(),
        "cleanedLasText": clean_result.cleanedLasText,
        "cleanedCsvText": clean_result.cleanedCsvText,
    }


# ── Heavy numerical operations unified from python_parser ──

@router.post(
    "/diagnose",
    response_model=List[MissingValueDiagnostic],
    dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="las_ml"))],
)
def diagnose(
    req: DiagnoseRequest,
    current_user: User = Depends(get_current_user),
):
    return diagnose_missing_value_causes(
        depth=req.las.depth,
        curves=req.las.curves,
        curve_meta=req.las.curveMeta,
        well_info=req.las.wellInfo,
    )


@router.post(
    "/impute",
    response_model=ImputeResponse,
    dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="las_ml"))],
)
def impute(
    req: ImputeRequest,
    current_user: User = Depends(get_current_user),
):
    if req.targetMnemonic not in req.las.curves:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unknown curve mnemonic: {req.targetMnemonic}",
        )

    values = run_single_strategy(
        curves=req.las.curves,
        target_mnemonic=req.targetMnemonic,
        strategy=req.strategy,
        null_value=req.las.wellInfo.nullValue,
        k=req.k,
    )
    return ImputeResponse(
        curveMnemonic=req.targetMnemonic, strategy=req.strategy, values=values
    )


@router.post(
    "/benchmark",
    response_model=ImputationBenchmarkResult,
    dependencies=[Depends(RateLimitDependency(max_requests=15, window_seconds=60, action="las_ml"))],
)
def benchmark(
    req: BenchmarkRequest,
    current_user: User = Depends(get_current_user),
):
    if req.targetMnemonic not in req.las.curves:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unknown curve mnemonic: {req.targetMnemonic}",
        )

    return benchmark_imputation_methods(
        depth=req.las.depth,
        curves=req.las.curves,
        target_mnemonic=req.targetMnemonic,
        null_value=req.las.wellInfo.nullValue,
    )


@router.post(
    "/drop-rows",
    response_model=DropRowsResponse,
    dependencies=[Depends(RateLimitDependency(max_requests=20, window_seconds=60, action="las_ml"))],
)
def drop_rows(
    req: DropRowsRequest,
    current_user: User = Depends(get_current_user),
):
    result = drop_missing_rows(
        depth=req.las.depth,
        curves=req.las.curves,
        null_value=req.las.wellInfo.nullValue,
        target_mnemonic=req.targetMnemonic,
    )
    return DropRowsResponse(**result)

@router.get("/{las_file_id}/download-url")
def get_las_download_url(
    las_file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns a presigned Cloudflare R2 URL to download the original LAS file (valid 1 hour).
    Falls back to returning the raw content inline if the file predates R2 migration.
    """
    from backend.app.services import r2_storage
    las = db.query(LASFile).filter(
        LASFile.id == las_file_id,
        LASFile.ownerId == current_user.id
    ).first()
    if not las:
        raise HTTPException(status_code=404, detail="LAS file not found.")
    if las.r2Key:
        url = r2_storage.generate_presigned_download_url(las.r2Key)
        if url:
            return {"url": url, "source": "r2"}
    if las.rawContent:
        return {"content": las.rawContent, "source": "db"}
    raise HTTPException(status_code=404, detail="File content not available.")


# ── Async SSE Batch Ingestion (CE1-31 · Sprint 9) ─────────────────────────

from pydantic import BaseModel as _BaseModel  # noqa: E402


class BatchItem(_BaseModel):
    content:  str
    fileName: str
    clientId: Optional[str] = None


class BatchRequest(_BaseModel):
    files: List[BatchItem]


@router.post("/batch", status_code=202)
async def submit_batch(
    req: BatchRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Enqueue a batch of LAS files for async background ingestion.
    Returns a job_id the client streams via GET /api/las/job/{job_id}/stream.
    """
    files = req.files
    if not files:
        raise HTTPException(status_code=400, detail="No files provided.")
    if len(files) > MAX_BATCH_FILES:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_FILES} files per batch.")

    for item in files:
        fname = (item.fileName or "").strip() or "uploaded-well-log.las"
        _enforce_las_file_size(item.content or "", fname)

    job_id = await job_store.create_job(total=len(files), user_id=current_user.id)
    db_provider = request.app.dependency_overrides.get(get_db, get_db)

    # Fire-and-forget background coroutine — opens its own fresh DB session via
    # db_provider so it never reuses the closing request session while still
    # honoring FastAPI test overrides.
    asyncio.ensure_future(
        _run_batch(
            job_id=job_id,
            files=files,
            user_id=current_user.id,
            db_provider=db_provider,
        )
    )

    return {"jobId": job_id, "total": len(files)}


async def _run_batch(
    job_id: str,
    files: List[BatchItem],
    user_id: str,
    db_provider=None,
) -> None:
    """
    Background coroutine: processes each file sequentially, pushing numbered SSE
    events into the replayable job log, then marks the job finished.
    """
    db_gen = (db_provider or get_db)()
    db = next(db_gen)
    try:
        user = db.query(User).filter(User.id == user_id).first()
        if not user:
            await job_store.push_event(job_id, {
                "type": "file_error",
                "index": 1,
                "total": len(files),
                "fileName": "",
                "error": "Authenticated user not found.",
                "limitHit": False,
            })
            await job_store.close_job(job_id)
            return
        set_rls_context(db, user)
        await _run_batch_with_session(job_id=job_id, files=files, user=user, db=db)
    finally:
        try:
            next(db_gen, None)
        except Exception:
            pass
        db_gen.close()


async def _run_batch_with_session(
    job_id: str,
    files: List[BatchItem],
    user: User,
    db: Session,
) -> None:
    total = len(files)
    server_aliases = _get_user_aliases(db, user)

    for index, item in enumerate(files):
        file_index = index + 1
        content   = (item.content or "").strip()
        file_name = (item.fileName or "").strip() or "uploaded-well-log.las"
        client_id = (item.clientId or "").strip() or f"{file_name}#{file_index}"

        # ── 1. Active License Check ────────────────────────────────────────
        tier = (user.tier or "FREE").upper()
        role = normalize_role(user.role)
        if tier not in ("PRO", "TEAM", "ENTERPRISE") and role != "ADMIN":
            await job_store.push_event(job_id, {
                "type":      "file_error",
                "index":     file_index,
                "total":     total,
                "clientId":  client_id,
                "fileName":  file_name,
                "error":     "Active WellQC+ license required. Visit /pricing to activate your workstation.",
                "limitHit":  True,
            })
            continue

        # ── 2. Notify: starting ───────────────────────────────────────────
        await job_store.push_event(job_id, {
            "type":     "file_start",
            "index":    file_index,
            "total":    total,
            "clientId": client_id,
            "fileName": file_name,
        })

        # ── 3. Parse + QA + AI (CPU-bound → run in threadpool) ────────────
        try:
            loop = asyncio.get_event_loop()
            result = await loop.run_in_executor(
                None,
                _ingest_one,
                content, file_name, user, db, server_aliases,
            )
        except Exception as exc:
            err_msg = getattr(exc, "detail", None) or str(exc)
            await job_store.push_event(job_id, {
                "type":     "file_error",
                "index":    file_index,
                "total":    total,
                "clientId": client_id,
                "fileName": file_name,
                "error":    str(err_msg),
                "limitHit": False,
            })
            continue

        saved_well_id = result.get("wellId") or (result.get("well") or {}).get("id")

        # ── 4. Notify: done ───────────────────────────────────────────────
        await job_store.push_event(job_id, {
            "type":         "file_done",
            "index":        file_index,
            "total":        total,
            "clientId":     client_id,
            "fileName":     file_name,
            "wellId":       saved_well_id,
            "wellName":     result.get("wellName"),
            "operator":     result.get("operator"),
            "curveCount":   result.get("curveCount"),
            "overallScore": result.get("overallScore"),
            "qualityGrade": result.get("qualityGrade"),
        })

        # CE2-34: fire las.committed outbound webhook (non-blocking, self-contained session)
        asyncio.ensure_future(_fire_event(
            "las.committed",
            {
                "jobId":        job_id,
                "fileName":     file_name,
                "wellId":       saved_well_id,
                "wellName":     result.get("wellName"),
                "overallScore": result.get("overallScore"),
                "qualityGrade": result.get("qualityGrade"),
            },
            user_id=user.id,
            is_admin=normalize_role(user.role) == "ADMIN",
        ))

    # ── 5. All files processed — mark stream finished (retain for replay) ─
    await job_store.push_event(job_id, {
        "type":  "batch_complete",
        "total": total,
    })
    await job_store.close_job(job_id)

    # CE2-34: fire las.batch_complete outbound webhook (non-blocking, self-contained session)
    asyncio.ensure_future(_fire_event(
        "las.batch_complete",
        {"jobId": job_id, "total": total},
        user_id=user.id,
        is_admin=normalize_role(user.role) == "ADMIN",
    ))


def _ingest_one(
    content: str,
    file_name: str,
    user: User,
    db: Session,
    server_aliases: list,
) -> dict:
    """
    Synchronous ingestion for one file — runs inside a threadpool executor
    so it never blocks the event loop during CPU-heavy parse/QA/AI steps.
    """
    from backend.app.services.ai_analyzer import generate_ai_analysis
    from backend.app.services.quality_engine import analyze_well_log_quality

    if not content:
        raise ValueError("LAS file content is empty.")

    parsed = _parse_or_400(content, server_aliases)
    qa     = analyze_well_log_quality(parsed, server_aliases)
    ai     = generate_ai_analysis(parsed, qa)

    return commit_las_file_transaction(
        db=db,
        user=user,
        parsed=parsed,
        qa=qa,
        ai=ai,
        raw_file_name=file_name,
        content=content,
        server_aliases=server_aliases,
        merge_mode="add",
    )


@router.get("/job/{job_id}/stream")
async def stream_job(
    job_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Server-Sent Events stream for a batch ingestion job with full replay & Last-Event-ID support.
    Enforces job ownership (returns 404 to any user other than the creator).
    """
    job = job_store.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found or expired.")
    job_owner = job.owner_id or job.user_id
    if job_owner and job_owner != current_user.id and normalize_role(current_user.role) != "ADMIN":
        raise HTTPException(status_code=404, detail="Job not found or expired.")

    last_event_header = request.headers.get("last-event-id", "").strip()
    try:
        last_sent_seq = int(last_event_header) if last_event_header else 0
    except ValueError:
        last_sent_seq = 0

    async def event_generator() -> AsyncGenerator[str, None]:
        nonlocal last_sent_seq
        yield ": keep-alive\n\n"

        while True:
            async with job.condition:
                pending = [(seq, ev) for seq, ev in job.events if seq > last_sent_seq]
                is_done = job.finished

                if not pending and not is_done:
                    try:
                        await asyncio.wait_for(job.condition.wait(), timeout=25.0)
                    except asyncio.TimeoutError:
                        yield ": heartbeat\n\n"
                        continue
                    pending = [(seq, ev) for seq, ev in job.events if seq > last_sent_seq]
                    is_done = job.finished

            for seq, ev in pending:
                last_sent_seq = seq
                yield f"id: {seq}\ndata: {json.dumps(ev)}\n\n"

            if is_done:
                yield "event: done\ndata: {}\n\n"
                break

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control":     "no-cache",
            "X-Accel-Buffering": "no",   # disables Nginx/Render buffering
            "Connection":        "keep-alive",
        },
    )

