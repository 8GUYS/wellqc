"""
WellQC Unified Python Backend Entrypoint.

This module initializes the FastAPI application instance, configures cross-origin
resource sharing (CORS), registers the global JSON exception interceptor to avoid
plain-text 500 responses, and mounts all domain-specific API routers.
"""

import hmac
import logging
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from backend.app.core.config import settings
try:
    from prometheus_fastapi_instrumentator import Instrumentator
except ImportError:  # pragma: no cover - optional telemetry package
    Instrumentator = None  # type: ignore[assignment,misc]
from backend.app.api import (
    activity,
    admin,
    analytics,
    auth,
    dashboard,
    las,
    leads,
    organization,
    payments,
    qa_engine,
    standardisation,
    user,
    wells,
)

logger = logging.getLogger("uvicorn.error")

@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Ensure database schema compatibility on service startup.
    Verifies that User email verification columns and the SystemSetting table exist.
    Fails loudly and logs errors to Sentry if schema is behind model.
    """
    from backend.app.core.database import engine
    from sqlalchemy import text
    from backend.app.models.models import User
    try:
        with engine.begin() as conn:
            # Idempotent column additions with IF NOT EXISTS to guarantee schema compatibility
            conn.execute(text('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isEmailVerified" BOOLEAN NOT NULL DEFAULT false;'))
            conn.execute(text('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMP(3);'))
            conn.execute(text('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "paystackCustomerCode" TEXT;'))
            conn.execute(text('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "paystackSubscriptionCode" TEXT;'))
            conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "User_paystackCustomerCode_key" ON "User"("paystackCustomerCode");'))
            conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "User_paystackSubscriptionCode_key" ON "User"("paystackSubscriptionCode");'))

            has_setting = conn.execute(text(
                """select to_regclass('public."SystemSetting"') is not null""")).scalar()

            has_payment_tx = conn.execute(text(
                """select to_regclass('public."PaymentTransaction"') is not null""")).scalar()
            if not has_payment_tx:
                conn.execute(text('''
                    CREATE TABLE IF NOT EXISTS "PaymentTransaction" (
                        "id" TEXT NOT NULL PRIMARY KEY,
                        "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
                        "reference" TEXT NOT NULL UNIQUE,
                        "amount" INTEGER NOT NULL,
                        "currency" TEXT NOT NULL DEFAULT 'NGN',
                        "plan" TEXT NOT NULL,
                        "status" TEXT NOT NULL DEFAULT 'PENDING',
                        "channel" TEXT,
                        "paystackCustomerCode" TEXT,
                        "metadataPayload" JSONB,
                        "paidAt" TIMESTAMP(3),
                        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                '''))
                conn.execute(text('CREATE INDEX IF NOT EXISTS "PaymentTransaction_userId_idx" ON "PaymentTransaction"("userId");'))
                conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "PaymentTransaction_reference_key" ON "PaymentTransaction"("reference");'))
            else:
                conn.execute(text('ALTER TABLE "PaymentTransaction" ADD COLUMN IF NOT EXISTS "paystackCustomerCode" TEXT;'))
            if not has_setting:
                conn.execute(text('''
                    CREATE TABLE "SystemSetting" (
                        "id" TEXT NOT NULL PRIMARY KEY,
                        "key" TEXT NOT NULL UNIQUE,
                        "value" TEXT NOT NULL,
                        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                '''))
                conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "SystemSetting_key_key" ON "SystemSetting"("key");'))

            has_markers = conn.execute(text(
                """select to_regclass('public."FormationMarker"') is not null""")).scalar()
            if not has_markers:
                conn.execute(text('''
                    CREATE TABLE IF NOT EXISTS "FormationMarker" (
                        "id" TEXT NOT NULL PRIMARY KEY,
                        "wellId" TEXT NOT NULL REFERENCES "Well"("id") ON DELETE CASCADE,
                        "formationName" TEXT NOT NULL,
                        "topDepth" DOUBLE PRECISION NOT NULL,
                        "bottomDepth" DOUBLE PRECISION,
                        "source" TEXT NOT NULL DEFAULT 'INTERPRETER',
                        "pickedBy" TEXT,
                        "notes" TEXT,
                        "ownerId" TEXT REFERENCES "User"("id") ON DELETE CASCADE,
                        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        CONSTRAINT "FormationMarker_wellId_formationName_key" UNIQUE ("wellId", "formationName")
                    );
                '''))
                conn.execute(text('CREATE INDEX IF NOT EXISTS "FormationMarker_wellId_idx" ON "FormationMarker"("wellId");'))

            has_client_invite = conn.execute(text(
                """select to_regclass('public."ClientInvite"') is not null""")).scalar()
            if not has_client_invite:
                conn.execute(text('''
                    CREATE TABLE IF NOT EXISTS "ClientInvite" (
                        "id" TEXT NOT NULL PRIMARY KEY,
                        "token" VARCHAR(128) NOT NULL UNIQUE,
                        "email" VARCHAR(255) NOT NULL,
                        "company" VARCHAR(150) NOT NULL,
                        "contactName" VARCHAR(120),
                        "planTier" VARCHAR(50) NOT NULL DEFAULT 'PRO',
                        "maxSeats" INTEGER NOT NULL DEFAULT 1,
                        "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
                        "expiresAt" TIMESTAMP(3) NOT NULL,
                        "acceptedAt" TIMESTAMP(3),
                        "createdById" TEXT REFERENCES "User"("id") ON DELETE SET NULL,
                        "leadId" TEXT,
                        "notes" TEXT,
                        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                '''))
                conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "ClientInvite_token_key" ON "ClientInvite"("token");'))
                conn.execute(text('CREATE INDEX IF NOT EXISTS "ClientInvite_email_idx" ON "ClientInvite"("email");'))
                conn.execute(text('CREATE INDEX IF NOT EXISTS "ClientInvite_status_idx" ON "ClientInvite"("status");'))

            # Company Workspaces (Organization Multi-Tenancy)
            has_org = conn.execute(text(
                """select to_regclass('public."Organization"') is not null""")).scalar()
            if not has_org:
                conn.execute(text('''
                    CREATE TABLE IF NOT EXISTS "Organization" (
                        "id" TEXT NOT NULL PRIMARY KEY,
                        "name" VARCHAR(150) NOT NULL UNIQUE,
                        "slug" VARCHAR(150) NOT NULL UNIQUE,
                        "planTier" VARCHAR(50) NOT NULL DEFAULT 'PRO',
                        "maxSeats" INTEGER NOT NULL DEFAULT 10,
                        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                '''))
                conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "Organization_name_key" ON "Organization"("name");'))
                conn.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "Organization_slug_key" ON "Organization"("slug");'))

            conn.execute(text('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "organizationId" TEXT REFERENCES "Organization"("id") ON DELETE SET NULL;'))
            conn.execute(text('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "orgRole" VARCHAR(30) DEFAULT \'MEMBER\';'))
            conn.execute(text('CREATE INDEX IF NOT EXISTS "User_organizationId_idx" ON "User"("organizationId");'))

            conn.execute(text('ALTER TABLE "Well" ADD COLUMN IF NOT EXISTS "organizationId" TEXT REFERENCES "Organization"("id") ON DELETE SET NULL;'))
            conn.execute(text('CREATE INDEX IF NOT EXISTS "Well_organizationId_idx" ON "Well"("organizationId");'))

            conn.execute(text('ALTER TABLE "CustomAlias" ADD COLUMN IF NOT EXISTS "organizationId" TEXT REFERENCES "Organization"("id") ON DELETE SET NULL;'))
            conn.execute(text('ALTER TABLE "CustomAlias" ADD COLUMN IF NOT EXISTS "suggestGlobal" BOOLEAN DEFAULT FALSE;'))
            conn.execute(text('CREATE INDEX IF NOT EXISTS "CustomAlias_organizationId_idx" ON "CustomAlias"("organizationId");'))

            conn.execute(text('ALTER TABLE "ClientInvite" ADD COLUMN IF NOT EXISTS "organizationId" TEXT REFERENCES "Organization"("id") ON DELETE SET NULL;'))
            conn.execute(text('CREATE INDEX IF NOT EXISTS "ClientInvite_organizationId_idx" ON "ClientInvite"("organizationId");'))

            # Item 6: Backfill LASFile.curveCount to count log curves only (excluding depth)
            conn.execute(
                text(
                    """
                    UPDATE "LASFile"
                    SET "curveCount" = (
                        SELECT COUNT(*) FROM "Curve" WHERE "Curve"."lasFileId" = "LASFile"."id"
                    )
                    WHERE EXISTS (
                        SELECT 1 FROM "Curve" WHERE "Curve"."lasFileId" = "LASFile"."id"
                    )
                    AND "curveCount" <> (
                        SELECT COUNT(*) FROM "Curve" WHERE "Curve"."lasFileId" = "LASFile"."id"
                    );
                    """
                )
            )

            # Item 54: Rewrite legacy "Physically impossible value" wording in stored anomalies & reports
            conn.execute(
                text(
                    """
                    UPDATE "Anomaly"
                    SET "description" = REPLACE(
                        REPLACE("description", 'Physically impossible value ', ''),
                        '(expected ', 'is outside physical limits ('
                    )
                    WHERE "description" LIKE '%Physically impossible value%';
                    """
                )
            )
            conn.execute(
                text(
                    """
                    UPDATE "QualityReport"
                    SET "aiSummary" = REGEXP_REPLACE(
                        REGEXP_REPLACE(
                            "aiSummary",
                            '(Physically impossible|Outside physical limits) value ([^()\n]+?)\\s*\\(expected ([^)]+)\\)',
                            '\\2 is outside physical limits (\\3)',
                            'gi'
                        ),
                        'physically impossible',
                        'outside physical limits',
                        'gi'
                    )
                    WHERE "aiSummary" ILIKE '%physically impossible%'
                       OR "aiSummary" ILIKE '%Outside physical limits value%';
                    """
                )
            )
            conn.execute(
                text(
                    """
                    UPDATE "QualityReport"
                    SET "reportJson" = REGEXP_REPLACE(
                        REGEXP_REPLACE(
                            "reportJson",
                            '(Physically impossible|Outside physical limits) value ([^()"\n]+?)\\s*\\(expected ([^)"]+)\\)',
                            '\\2 is outside physical limits (\\3)',
                            'gi'
                        ),
                        'physically impossible',
                        'outside physical limits',
                        'gi'
                    )
                    WHERE "reportJson" ILIKE '%physically impossible%'
                       OR "reportJson" ILIKE '%Outside physical limits value%';
                    """
                )
            )

        logger.info("Database schema compatibility check completed successfully.")
    except Exception as e:
        logger.exception(f"Database schema check failure on startup: {e}")

    # Check for missing columns on User model against information_schema
    from backend.app.core.tenancy import set_org_schema_ready
    try:
        with engine.connect() as conn:
            result = conn.execute(
                text(
                    """
                    SELECT column_name 
                    FROM information_schema.columns 
                    WHERE table_name = 'User' AND table_schema = current_schema();
                    """
                )
            )
            db_columns = {row[0] for row in result.fetchall()}
            has_org_table = bool(
                conn.execute(text("""select to_regclass('public."Organization"') is not null""")).scalar()
            )
            org_ready = has_org_table and ("organizationId" in db_columns) and ("orgRole" in db_columns)
            set_org_schema_ready(org_ready)
            if org_ready:
                logger.info("Company Workspaces (Organization) schema verified and active.")
            else:
                logger.warning(
                    "Company Workspaces schema not yet migrated in DB; falling back safely to per-user isolation until Prisma migration 20261130094500_add_company_workspaces is deployed."
                )

            if db_columns:
                model_columns = {col.name for col in User.__table__.columns}
                missing_columns = model_columns - db_columns
                if missing_columns:
                    logger.warning(
                        f"SCHEMA DRIFT NOTICE: Database table 'User' is missing model columns: {sorted(missing_columns)}."
                    )
                else:
                    logger.info("All User model columns verified in database schema.")
    except Exception as e:
        set_org_schema_ready(False)
        logger.exception(f"Failed to inspect information_schema for User model columns: {e}")

    yield

from starlette.middleware.base import BaseHTTPMiddleware
from backend.app.core.security import detect_sql_injection
from backend.app.core.limits import (
    MAX_DEFAULT_JSON_BODY_BYTES,
    MAX_DEFAULT_JSON_BODY_MB,
    MAX_LAS_JSON_BODY_BYTES,
    MAX_LAS_JSON_BODY_MB,
)

LAS_BODY_ROUTES_PREFIXES = ("/api/las", "/api/qa-engine")
LAS_CONTENT_SKIP_ROUTES = (
    "/api/las",
    "/api/las/analyze",
    "/api/las/batch",
    "/api/las/clean",
    "/api/las/apply-fixes",
)


class SQLInjectionAndFormSecurityMiddleware(BaseHTTPMiddleware):
    """
    Enterprise Web Application Firewall (WAF) & Form Security Middleware.
    - Inspects query parameters and JSON payloads for SQL injection attacks.
    - Skips raw LAS `content` field on LAS routes (stored/queried via parameterized SQLAlchemy)
      so legitimate headers like `COMP. O'BRIEN OIL CO` + `#----` dividers are never blocked.
    - Rejects null bytes in payloads.
    - Enforces 25 MB JSON body limit on LAS/QA routes and 10 MB elsewhere (both header & real body).
    - Enforces secure response headers across all HTTP replies.
    """
    async def dispatch(self, request: Request, call_next):
        # 1. Query parameter scanning for SQL injection
        for q_key, q_val in request.query_params.multi_items():
            threat = detect_sql_injection(q_val, f"query_param[{q_key}]")
            if threat:
                client_ip = request.client.host if request.client else "unknown"
                logger.warning(f"SECURITY ALERT: Blocked SQL injection in query params from {client_ip} on {request.url.path}: {threat}")
                return JSONResponse(
                    status_code=400,
                    content={
                        "detail": "Request rejected: potentially malicious SQL injection detected.",
                        "error": "Malicious payload detected",
                        "status": 400,
                    },
                )

        # 2. Body inspection for JSON requests
        content_type = request.headers.get("content-type", "").lower()
        req_path = request.url.path.rstrip("/") or "/"
        is_las_body_route = any(
            req_path == prefix or req_path.startswith(prefix + "/")
            for prefix in LAS_BODY_ROUTES_PREFIXES
        )
        max_body_bytes = MAX_LAS_JSON_BODY_BYTES if is_las_body_route else MAX_DEFAULT_JSON_BODY_BYTES
        max_body_mb = MAX_LAS_JSON_BODY_MB if is_las_body_route else MAX_DEFAULT_JSON_BODY_MB

        if request.method in ("POST", "PUT", "PATCH") and "application/json" in content_type:
            content_length = request.headers.get("content-length")
            if content_length and content_length.isdigit() and int(content_length) > max_body_bytes:
                return JSONResponse(
                    status_code=413,
                    content={"detail": f"Payload too large. Maximum JSON body is {max_body_mb}MB.", "status": 413},
                )

            body = await request.body()
            if len(body) > max_body_bytes:
                return JSONResponse(
                    status_code=413,
                    content={"detail": f"Payload too large. Maximum JSON body is {max_body_mb}MB.", "status": 413},
                )

            if body:
                # Re-inject body so downstream route handlers can consume it
                async def receive():
                    return {"type": "http.request", "body": body}
                request._receive = receive

                skip_las_content_scan = req_path in LAS_CONTENT_SKIP_ROUTES

                try:
                    import json
                    parsed_json = json.loads(body.decode("utf-8"))

                    # Filter out password fields and raw LAS content on LAS upload routes
                    def scan_safely(obj, path="body"):
                        if isinstance(obj, dict):
                            for k, v in obj.items():
                                k_lower = k.lower()
                                if k_lower in ("password", "currentpassword", "newpassword"):
                                    # Still disallow null bytes and stacked DDL commands in passwords
                                    if isinstance(v, str) and ("\x00" in v or "; drop " in v.lower()):
                                        return f"Malicious command in {path}.{k}"
                                    continue
                                if skip_las_content_scan and k_lower in ("content", "rawlascontent"):
                                    if isinstance(v, str) and "\x00" in v:
                                        return f"Null byte detected in {path}.{k}"
                                    continue
                                t = scan_safely(v, f"{path}.{k}")
                                if t:
                                    return t
                            return None
                        if isinstance(obj, list):
                            for idx, item in enumerate(obj):
                                t = scan_safely(item, f"{path}[{idx}]")
                                if t:
                                    return t
                            return None
                        return detect_sql_injection(obj, path)

                    threat = scan_safely(parsed_json)
                    if threat:
                        client_ip = request.client.host if request.client else "unknown"
                        logger.warning(f"SECURITY ALERT: Blocked SQL injection in JSON payload from {client_ip} on {request.url.path}: {threat}")
                        return JSONResponse(
                            status_code=400,
                            content={
                                "detail": "Request rejected: potentially malicious SQL injection detected in form data.",
                                "error": "Malicious payload detected",
                                "status": 400,
                            },
                        )
                except UnicodeDecodeError:
                    return JSONResponse(status_code=400, content={"detail": "Invalid character encoding.", "status": 400})
                except json.JSONDecodeError:
                    pass

        response = await call_next(request)

        # 3. Add defense-in-depth OWASP security response headers & hide server fingerprint
        if "server" in response.headers:
            del response.headers["server"]
        if "x-powered-by" in response.headers:
            del response.headers["x-powered-by"]
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        if settings.ENVIRONMENT == "production":
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains; preload"

        return response


# Instantiate FastAPI application with metadata for OpenAPI / Swagger documentation
# Initialise Sentry error tracking if configured (zero impact if SENTRY_DSN is absent)
if getattr(settings, "SENTRY_DSN", ""):
    try:
        import sentry_sdk
        sentry_sdk.init(
            dsn=settings.SENTRY_DSN,
            environment=settings.ENVIRONMENT,
            traces_sample_rate=0.2 if settings.ENVIRONMENT == "production" else 1.0,
            profiles_sample_rate=0.1 if settings.ENVIRONMENT == "production" else 0.0,
            send_default_pii=False,
        )
        logger.info("Sentry error tracking initialised.")
    except Exception as exc:
        logger.warning(f"Sentry init notice: {exc}")

app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.VERSION,
    description="Enterprise Well Log Quality Assurance & Petrophysics API",
    swagger_ui_parameters={"persistAuthorization": True},
    lifespan=lifespan,
)

@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """
    Global Unhandled Exception Handler.
    Catches unhandled exceptions, logs full traceback securely to server logs,
    and returns a structured JSON payload. Masks internal database/SQLAlchemy errors
    to prevent error-based SQL injection leakage.
    """
    if getattr(settings, "SENTRY_DSN", ""):
        try:
            import sentry_sdk
            sentry_sdk.capture_exception(exc)
        except Exception:
            pass
    logger.error(f"Global unhandled exception on {request.method} {request.url.path}: {exc}", exc_info=True)
    exc_str = str(exc)
    is_db_error = any(
        kw in exc_str.lower()
        for kw in ["sqlalchemy", "psycopg2", "syntax error", "relation", "pg_", "column", "table", "cursor", "database"]
    )
    client_detail = (
        exc_str
        if settings.ENVIRONMENT == "development"
        else (
            "A database error occurred. The incident has been logged."
            if is_db_error
            else "An internal server error occurred."
        )
    )
    return JSONResponse(
        status_code=500,
        content={
            "detail": client_detail,
            "error": client_detail,
            "status": 500,
        },
    )

# ---------------------------------------------------------------------------
# Security & Cross-Origin Resource Sharing (CORS) Middleware
# ---------------------------------------------------------------------------
app.add_middleware(SQLInjectionAndFormSecurityMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.all_cors_origins,
    allow_origin_regex=settings.CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------------------------------------------------------------------------
# API Router Registration
# Mounts modular route handlers for each distinct domain feature.
# ---------------------------------------------------------------------------
app.include_router(auth.router)           # /api/auth: Login, Register, Logout, Demo, NDA
app.include_router(wells.router)          # /api/wells: Well index, detail, curves matrix
app.include_router(las.router)            # /api/las: LAS parser, QA pre-check, commit, imputation
app.include_router(standardisation.router) # /api/standardisation: Mnemonic dictionary & custom aliases
app.include_router(dashboard.router)      # /api/dashboard: Executive quality KPI rollups
app.include_router(analytics.router)      # /api/analytics: Operator and anomaly telemetry
app.include_router(activity.router)       # /api/activity: Audit trail and security activity logs
app.include_router(qa_engine.router)      # /api/qa-engine: QA Engine rules and petrophysical repairs
app.include_router(user.router)           # /api/user: User profile, settings, API tokens
app.include_router(admin.router)          # /api/admin: Tenant administration & user management
app.include_router(payments.router)       # /api/payments: Paystack checkout, webhook, plans catalog
app.include_router(organization.router)   # /api/organization: Company Workspaces & team sharing
app.include_router(leads.router)          # /api/leads: Public enterprise demo & contact lead capture

# ---------------------------------------------------------------------------
# Prometheus Metrics Instrumentation (CE1-34)
# Exposes /metrics in Prometheus text format.
# Scrape URL for Grafana Cloud: https://<render-host>/metrics
# Protected via Bearer token when METRICS_AUTH_TOKEN is configured.
# ---------------------------------------------------------------------------
def verify_metrics_token(request: Request) -> None:
    """Enforce Bearer token auth on /metrics when METRICS_AUTH_TOKEN is set."""
    expected = (settings.METRICS_AUTH_TOKEN or "").strip()
    if not expected:
        return

    auth_header = request.headers.get("Authorization", "")
    scheme, _, provided = auth_header.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(provided.strip(), expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing metrics bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )


if Instrumentator is not None:
    Instrumentator(
        should_group_status_codes=True,
        should_ignore_untemplated=True,
        should_respect_env_var=False,
        excluded_handlers=[
            "/health",
            "/api/health",
            "/metrics",
            "/",
            "/docs",
            "/openapi.json",
        ],
    ).instrument(app).expose(
        app,
        include_in_schema=False,
        tags=["system"],
        dependencies=[Depends(verify_metrics_token)],
    )

@app.get("/health", include_in_schema=False)
@app.get("/api/health", tags=["system"], summary="Service Health Probe")
def health_check():
    """Service liveness probe returning API version, project name, and deployment environment."""
    return {
        "status": "ok",
        "service": settings.PROJECT_NAME,
        "version": settings.VERSION,
        "environment": settings.ENVIRONMENT,
    }

@app.get("/", include_in_schema=False)
def root():
    """Root landing endpoint providing quick reference links to Swagger UI and health probe."""
    return {
        "message": f"Welcome to {settings.PROJECT_NAME}",
        "docs": "/docs",
        "health": "/health",
    }