SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER TABLE biz_material_upload ADD COLUMN original_name varchar(255);

-- Shared migration 119 also installs this dispatcher on a fresh database.
CREATE FUNCTION stage_enable_attachment_names() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $migration$
DECLARE
  src text:=pg_get_functiondef('senche.stage_material_v1(text,text,text,text,jsonb,text,text)'::regprocedure);
  cols text:='INSERT INTO biz_material_upload(id,actor_id,object_key,staging_key,mime,bytes,status,sample_id)';
  vals text:=$anchor$(body->>'bytes')::int,'pending',body->>'sample_id'$anchor$;
  metadata text:=$anchor$'mime',upload.mime,'bytes',upload.bytes)$anchor$;
BEGIN
  IF position('upload.original_name' in src)>0 THEN RETURN; END IF;
  IF position(cols in src)=0 OR position(vals in src)=0 OR position(metadata in src)=0 THEN
    RAISE EXCEPTION 'Unexpected attachment dispatcher';
  END IF;
  src:=replace(src,cols,left(cols,-1)||',original_name)');
  src:=replace(src,vals,vals||$body$,body->>'original_name'$body$);
  EXECUTE replace(src,metadata,metadata||$body$||jsonb_strip_nulls(jsonb_build_object('original_name',
    coalesce(upload.original_name, (SELECT a.metadata->>'name' FROM biz_sample_attachment a
      WHERE a.sample_id=upload.sample_id AND a.file_id=upload.object_key
        AND a.deleted_at IS NULL AND a.metadata->>'kind'='document'
      ORDER BY a.sort_order LIMIT 1))))$body$);
END $migration$;

REVOKE ALL ON FUNCTION stage_enable_attachment_names() FROM PUBLIC,anon,authenticated;
SELECT stage_enable_attachment_names();
