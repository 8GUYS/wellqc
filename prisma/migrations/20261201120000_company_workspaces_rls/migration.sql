-- Update RLS policies for Company Workspaces (Organization multi-tenancy)
-- Adds app.org_id session helper and expands Well, CustomAlias, LASFile, Curve,
-- QualityReport, and Anomaly policies so teammates in the same Organization
-- can access shared workspace assets while solo users remain strictly isolated.

CREATE OR REPLACE FUNCTION public.app_org_id() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id', true), '') $$;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wellqc_api') THEN
    GRANT EXECUTE ON FUNCTION public.app_org_id() TO wellqc_api;
  END IF;
END
$$;

-- Well: owner OR same organizationId OR admin
DROP POLICY IF EXISTS well_isolation ON "Well";
CREATE POLICY well_isolation ON "Well"
  USING (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR ("organizationId" IS NOT NULL AND "organizationId" = (SELECT app_org_id()))
  )
  WITH CHECK (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR ("organizationId" IS NOT NULL AND "organizationId" = (SELECT app_org_id()))
  );

-- CustomAlias: owner OR same organizationId OR admin
DROP POLICY IF EXISTS customalias_isolation ON "CustomAlias";
CREATE POLICY customalias_isolation ON "CustomAlias"
  USING (
    (SELECT app_is_admin())
    OR "userId" = (SELECT app_user_id())
    OR ("organizationId" IS NOT NULL AND "organizationId" = (SELECT app_org_id()))
  )
  WITH CHECK (
    (SELECT app_is_admin())
    OR "userId" = (SELECT app_user_id())
    OR ("organizationId" IS NOT NULL AND "organizationId" = (SELECT app_org_id()))
  );

-- LASFile, Curve, QualityReport, Anomaly: owner OR parent Well is visible via Well's RLS policy OR admin
DROP POLICY IF EXISTS lasfile_isolation ON "LASFile";
CREATE POLICY lasfile_isolation ON "LASFile"
  USING (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "Well" w WHERE w."id" = "LASFile"."wellId")
  )
  WITH CHECK (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "Well" w WHERE w."id" = "LASFile"."wellId")
  );

DROP POLICY IF EXISTS curve_isolation ON "Curve";
CREATE POLICY curve_isolation ON "Curve"
  USING (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "LASFile" l WHERE l."id" = "Curve"."lasFileId")
  )
  WITH CHECK (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "LASFile" l WHERE l."id" = "Curve"."lasFileId")
  );

DROP POLICY IF EXISTS qualityreport_isolation ON "QualityReport";
CREATE POLICY qualityreport_isolation ON "QualityReport"
  USING (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "Well" w WHERE w."id" = "QualityReport"."wellId")
  )
  WITH CHECK (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "Well" w WHERE w."id" = "QualityReport"."wellId")
  );

DROP POLICY IF EXISTS anomaly_isolation ON "Anomaly";
CREATE POLICY anomaly_isolation ON "Anomaly"
  USING (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "QualityReport" qr WHERE qr."id" = "Anomaly"."qualityReportId")
  )
  WITH CHECK (
    (SELECT app_is_admin())
    OR "ownerId" = (SELECT app_user_id())
    OR EXISTS (SELECT 1 FROM "QualityReport" qr WHERE qr."id" = "Anomaly"."qualityReportId")
  );
