SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Never hide a populated BOM during an upgrade. Resolve affected records before retrying.
DO $guard$
BEGIN
 IF EXISTS (
   SELECT FROM dossier_record d JOIN biz_sample s ON s.id=d.sid
   LEFT JOIN biz_category c ON c.id=s.category_id
   WHERE dossier_family(s.category_id)<>CASE WHEN c.is_food THEN 'food' ELSE 'other' END
     AND nullif(d.vals->>(CASE WHEN c.is_food THEN 'other_bom_file' ELSE 'buyer_bom_file' END),'') IS NOT NULL
 ) THEN RAISE EXCEPTION 'BOM_CATEGORY_REVIEW_REQUIRED'; END IF;
END $guard$;

CREATE OR REPLACE FUNCTION dossier_family(cid text) RETURNS text LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
 SELECT CASE WHEN (SELECT is_food FROM biz_category WHERE id=cid) THEN 'food' ELSE 'other' END
$$;

-- Tags are both the quick-query predicate and the card labels. No decisions for blind readers.
CREATE FUNCTION dossier_tags(s biz_sample,uid text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
 SELECT CASE WHEN stage_sample_blind(uid,s.id) OR NOT EXISTS (
   SELECT FROM stage_sample_grants(uid,'sample:list:view') WHERE role_id IN ('warehouse_manager','super_admin')
 ) THEN '[]'::jsonb ELSE to_jsonb(array_remove(ARRAY[
    '资质'||coalesce(d.decisions->>'qa','待审核'),
    '报价'||coalesce(d.decisions->>'bid','待审核'),
    CASE WHEN d.round_id IS NOT NULL THEN CASE WHEN d.completed THEN '已评审' ELSE '待评审' END END,
    d.decisions->>'decision'
 ],NULL)) END
 FROM (VALUES(1)) seed(n) LEFT JOIN dossier_record d ON d.sid=s.id
$$;
REVOKE ALL ON FUNCTION dossier_tags(biz_sample,text) FROM PUBLIC;

-- Retain all existing visibility, stock, paging and legacy-mode rules from 088.
DO $migration$
DECLARE src text:=pg_get_functiondef('stage_sample_list_v1(text,text,jsonb)'::regprocedure);
BEGIN
 src:=replace(src,'  rows_found jsonb;', '  rows_found jsonb; independent boolean:=(SELECT enabled FROM dossier_state);');
 src:=replace(src,'jsonb_agg(stage_sample_projection(q,uid) ORDER BY',
   $q$jsonb_agg(stage_sample_projection(q,uid) || CASE WHEN independent THEN jsonb_build_object('dossierTags',dossier_tags(q,uid)) ELSE '{}'::jsonb END ORDER BY$q$);
 src:=replace(src,$q$input->>'stageLabel' IS NULL OR (SELECT CASE$q$,
   $q$input->>'stageLabel' IS NULL OR CASE WHEN independent THEN dossier_tags(s,uid) ? (
       CASE input->>'stageLabel' WHEN 'meeting:selected' THEN '定品' WHEN 'meeting:keep_sample' THEN '留样'
       WHEN 'meeting:eliminated' THEN '淘汰' ELSE input->>'stageLabel' END)
     ELSE (SELECT CASE$q$);
 src:=replace(src,$q$projected)=input->>'stageLabel')$q$,$q$projected)=input->>'stageLabel' END)$q$);
 IF strpos(src,'dossierTags')=0 OR strpos(src,'dossier_tags(s,uid)')=0 THEN RAISE EXCEPTION 'Unexpected sample list'; END IF;
 EXECUTE src;
END $migration$;

-- 109 owns writes and idempotency. Extend its list only, before pagination.
DO $migration$
DECLARE src text:=pg_get_functiondef('dossier_run(text,text[],text,jsonb,text)'::regprocedure);
BEGIN
 src:=replace(src,$q$THEN RETURN '{"enabled":true}'; END IF;$q$,
   $q$THEN RETURN jsonb_build_object('enabled',true,'admin',admin AND NOT stage_sample_blind(uid)); END IF;$q$);
 src:=replace(src,$q$SELECT dossier_view(uid,roles,x,r,cfg,false) j,x.updated_at$q$,
   $q$SELECT dossier_view(uid,roles,x,r,cfg,false)||jsonb_build_object(
      'ownerId',CASE WHEN NOT stage_sample_blind(uid,x.id) THEN x.owner_id END,
      'productCode',x.product_code) j,x.updated_at$q$);
 src:=replace(src,$q$WHERE x.deleted_at IS NULL AND x.archived_at IS NULL AND stage_sample_visible(uid,x,'sample:list:view')
        AND (coalesce(p->>'q','')=''$q$,
   $q$WHERE CASE WHEN p->>'archived'='true' THEN
        x.archived_at IS NOT NULL AND stage_sample_visible(uid,x,'sample:record:delete') AND NOT stage_sample_blind(uid,x.id)
        ELSE x.deleted_at IS NULL AND x.archived_at IS NULL AND stage_sample_visible(uid,x,'sample:list:view') END
      AND (nullif(p->>'categoryId','') IS NULL OR x.category_id=p->>'categoryId')
      AND (nullif(p->>'ownerId','') IS NULL OR (NOT stage_sample_blind(uid,x.id) AND x.owner_id=p->>'ownerId'))
      AND (nullif(p->>'supplierId','') IS NULL OR (NOT stage_sample_blind(uid,x.id) AND x.supplier_id=p->>'supplierId'))
      AND (coalesce(p->>'q','')=''$q$);
 src:=replace(src,$q$'total',(SELECT count(*) FROM filtered)$q$,
   $q$'rosterTotal',CASE WHEN admin AND NOT stage_sample_blind(uid) THEN
       (SELECT count(*) FROM dossier_record d0 JOIN biz_sample x0 ON x0.id=d0.sid
         WHERE d0.round_id IS NOT NULL AND stage_sample_visible(uid,x0,'sample:list:view') AND NOT stage_sample_blind(uid,x0.id)) END,
     'total',(SELECT count(*) FROM filtered)$q$);
 IF strpos(src,'rosterTotal')=0 OR strpos(src,'x.owner_id=p')=0 OR strpos(src,'productCode')=0 THEN RAISE EXCEPTION 'Unexpected dossier list'; END IF;
 EXECUTE src;
END $migration$;
