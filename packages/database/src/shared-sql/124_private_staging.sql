-- The Storage API returns the inserted object. Its INSERT and SELECT checks
-- must both succeed, but the permanent material/ directory stays private.
DO $storage$
BEGIN
  IF pg_catalog.to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY senche_sample_photo_insert ON storage.objects;
    DROP POLICY senche_excel_import_insert ON storage.objects;
    CREATE FUNCTION senche.erp_staging_allowed(path text, uploader text) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $check$
      SELECT CASE WHEN uploader = auth.uid() AND (
        path ~ '^photos/[a-f0-9]{16}/incoming/[A-Za-z0-9_-]{20,128}/(new|sample-[A-Za-z0-9_-]{1,160})/[0-9]{13}-[a-f0-9-]{36}-[a-f0-9]{64}\.upload$'
        OR path ~ '^excel/[a-f0-9]{16}/incoming/[A-Za-z0-9_-]{20,128}/[0-9]{13}-[a-f0-9-]{36}\.xlsx$'
      ) THEN senche.native_staging_allowed(path) ELSE false END
    $check$;
    REVOKE ALL ON FUNCTION senche.erp_staging_allowed(text,text) FROM PUBLIC,anon;
    GRANT EXECUTE ON FUNCTION senche.erp_staging_allowed(text,text) TO authenticated;
    CREATE POLICY senche_staging_insert ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id='senche-erp' AND senche.erp_staging_allowed(name,owner_id));
    CREATE POLICY senche_staging_return ON storage.objects FOR SELECT TO authenticated
      USING (bucket_id='senche-erp' AND senche.erp_staging_allowed(name,owner_id));
  END IF;
END
$storage$;
