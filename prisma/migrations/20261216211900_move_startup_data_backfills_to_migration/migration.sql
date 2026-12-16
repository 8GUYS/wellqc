-- One-time data repairs previously run on every backend startup.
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

UPDATE "Anomaly"
SET "description" = REPLACE(
    REPLACE("description", 'Physically impossible value ', ''),
    '(expected ', 'is outside physical limits ('
)
WHERE "description" LIKE '%Physically impossible value%';

UPDATE "QualityReport"
SET "aiSummary" = REGEXP_REPLACE(
    REGEXP_REPLACE(
        "aiSummary",
        '(Physically impossible|Outside physical limits) value ([^()\n]+?)\s*\(expected ([^)]+)\)',
        '\2 is outside physical limits (\3)',
        'gi'
    ),
    'physically impossible',
    'outside physical limits',
    'gi'
)
WHERE "aiSummary" ILIKE '%physically impossible%'
   OR "aiSummary" ILIKE '%Outside physical limits value%';

UPDATE "QualityReport"
SET "reportJson" = REGEXP_REPLACE(
    REGEXP_REPLACE(
        "reportJson",
        '(Physically impossible|Outside physical limits) value ([^()"\n]+?)\s*\(expected ([^)"]+)\)',
        '\2 is outside physical limits (\3)',
        'gi'
    ),
    'physically impossible',
    'outside physical limits',
    'gi'
)
WHERE "reportJson" ILIKE '%physically impossible%'
   OR "reportJson" ILIKE '%Outside physical limits value%';
