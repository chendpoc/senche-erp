SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Reports are named document attachments, including images validated by the upload service.
DO $migration$
DECLARE src text:=pg_get_functiondef('stage_store_documents(text,text,jsonb)'::regprocedure);
BEGIN
  src:=replace(src,$$doc-ARRAY['name','fileId']<>'{}'$$,
    $$doc-ARRAY['name','fileId','kind']<>'{}' OR (doc ? 'kind' AND doc->>'kind' IS DISTINCT FROM '检测报告')$$);
  src:=replace(src,$$WHEN 'application/pdf' THEN 'pdf'$$,
    $$WHEN 'image/jpeg' THEN CASE WHEN lower(doc->>'name') LIKE '%.jpeg' THEN 'jpeg' ELSE 'jpg' END
      WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp' WHEN 'application/pdf' THEN 'pdf'$$);
  src:=replace(src,$$OR lower(doc->>'name') !~ '[.](docx?|xlsx?|pptx?|pdf)$' THEN$$,
    $$OR lower(doc->>'name') !~ '[.](docx?|xlsx?|pptx?|pdf|jpe?g|png|webp)$'
      OR (asset.mime LIKE 'image/%' AND doc->>'kind' IS DISTINCT FROM '检测报告') THEN$$);
  EXECUTE src;
END $migration$;
