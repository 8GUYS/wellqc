"""
Shared upload & payload size limits for WellQC+ backend routes.
Keep in sync with src/lib/las/upload-limits.ts.
"""

MAX_LAS_FILE_MB = 20
MAX_LAS_FILE_BYTES = MAX_LAS_FILE_MB * 1024 * 1024

# Allow JSON framing overhead (escaping + metadata) on LAS and QA Engine routes
MAX_LAS_JSON_BODY_MB = 25
MAX_LAS_JSON_BODY_BYTES = MAX_LAS_JSON_BODY_MB * 1024 * 1024

# Default JSON body limit for non-LAS endpoints
MAX_DEFAULT_JSON_BODY_MB = 10
MAX_DEFAULT_JSON_BODY_BYTES = MAX_DEFAULT_JSON_BODY_MB * 1024 * 1024

MAX_BATCH_FILES = 20
