-- Keep shared-parent access for collaboration, but require inserts to be
-- attributed to the acting user unless the session is an administrator.
-- The parent must also remain visible through its own RLS policy.

DROP POLICY IF EXISTS lasfile_insert_actor ON "LASFile";
CREATE POLICY lasfile_insert_actor ON "LASFile"
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    (SELECT app_is_admin())
    OR (
      "ownerId" = (SELECT app_user_id())
      AND EXISTS (
        SELECT 1 FROM "Well" w WHERE w."id" = "LASFile"."wellId"
      )
    )
  );

DROP POLICY IF EXISTS curve_insert_actor ON "Curve";
CREATE POLICY curve_insert_actor ON "Curve"
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    (SELECT app_is_admin())
    OR (
      "ownerId" = (SELECT app_user_id())
      AND EXISTS (
        SELECT 1 FROM "LASFile" l WHERE l."id" = "Curve"."lasFileId"
      )
    )
  );

DROP POLICY IF EXISTS qualityreport_insert_actor ON "QualityReport";
CREATE POLICY qualityreport_insert_actor ON "QualityReport"
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    (SELECT app_is_admin())
    OR (
      "ownerId" = (SELECT app_user_id())
      AND EXISTS (
        SELECT 1 FROM "Well" w WHERE w."id" = "QualityReport"."wellId"
      )
    )
  );

DROP POLICY IF EXISTS anomaly_insert_actor ON "Anomaly";
CREATE POLICY anomaly_insert_actor ON "Anomaly"
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    (SELECT app_is_admin())
    OR (
      "ownerId" = (SELECT app_user_id())
      AND EXISTS (
        SELECT 1 FROM "QualityReport" qr WHERE qr."id" = "Anomaly"."qualityReportId"
      )
    )
  );
