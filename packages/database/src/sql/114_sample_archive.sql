SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Project only the current visible values. Historical attachments are not part of a download.
CREATE FUNCTION dossier_export_row(uid text,roles text[],s biz_sample,d dossier_record,cfg dossier_template)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE v jsonb:=dossier_view(uid,roles,s,d,cfg,true); vals jsonb; files jsonb;
BEGIN
 SELECT coalesce(jsonb_object_agg(f->>'key',CASE WHEN f->>'type'='select'
    THEN coalesce(f#>ARRAY['options',v#>>ARRAY['values',f->>'key']],f->'previousLabel')
    ELSE v#>ARRAY['values',f->>'key'] END),'{}'),
    coalesce(jsonb_object_agg(f->>'key',m) FILTER(WHERE m IS NOT NULL),'{}')
 INTO vals,files
 FROM jsonb_array_elements(v->'fields') f
 LEFT JOIN LATERAL (SELECT v#>ARRAY['files',v#>>ARRAY['values',f->>'key']] AS m) a
   ON f->>'type' IN ('image','file','excel')
 WHERE v->'values' ? (f->>'key');
 RETURN jsonb_build_object('id',s.id,'code',s.code,'productCode',s.product_code,'name',s.name,
   'category',(SELECT name FROM biz_category WHERE id=s.category_id),'family',v->'family',
   'owner',v->'owner','missing',jsonb_array_length(v->'missing'),'received',v->'received','stock',v->'stock',
   'shelf',(SELECT string_agg(DISTINCT coalesce(sh.name,'未分配货位'),'、' ORDER BY coalesce(sh.name,'未分配货位'))
     FROM biz_sample_unit u LEFT JOIN biz_shelf sh ON sh.id=u.shelf_id
     WHERE u.sample_id=s.id AND u.status='stored' AND u.deleted_at IS NULL),
   'decisions',CASE WHEN v->>'admin'='true' THEN v->'decisions' END,
   'values',vals,'files',files);
END $$;
REVOKE ALL ON FUNCTION dossier_export_row(text,text[],biz_sample,dossier_record,dossier_template) FROM PUBLIC,anon,authenticated,service_role;

-- Reuse the live list predicates and ordering. Keep the ordinary 30-row page intact.
DO $migration$
DECLARE src text:=pg_get_functiondef('dossier_run(text,text[],text,jsonb,text)'::regprocedure);
 a text:=$q$IF op='list' THEN
    WITH records AS MATERIALIZED ($q$;
 b text:=$q$WHERE CASE WHEN p->>'archived'='true' THEN$q$;
 c text:=$q$LIMIT 30 OFFSET greatest(0,coalesce((p->>'page')::int,1)-1)*30) page),'[]')) INTO result;$q$;
BEGIN
 IF strpos(src,a)=0 OR strpos(src,b)=0 OR strpos(src,c)=0 THEN RAISE EXCEPTION 'Unexpected dossier list'; END IF;
 src:=replace(src,a,$q$IF op='list' THEN
    IF p->>'view'='export' AND (current_setting('senche.client_scope',true) IS DISTINCT FROM 'web'
       OR p->>'archived'='true' OR stage_sample_blind(uid)
       OR NOT EXISTS(SELECT FROM sys_user u WHERE u.id=uid AND u.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
       OR NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:export:xlsx'))) THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    WITH records AS MATERIALIZED ($q$);
 src:=replace(src,b,$q$WHERE (p->>'view' IS DISTINCT FROM 'export' OR
      (NOT stage_sample_blind(uid,x.id) AND stage_sample_visible(uid,x,'sample:export:xlsx')
       AND (NOT p?'sampleIds' OR (p->'sampleIds')?x.id)))
      AND CASE WHEN p->>'archived'='true' THEN$q$);
 EXECUTE replace(src,c,$q$LIMIT CASE WHEN p->>'view'='export' THEN 5000 ELSE 30 END
        OFFSET greatest(0,coalesce((p->>'page')::int,1)-1)*30) page),'[]')) INTO result;
    IF p->>'view'='export' THEN
      IF p?'sampleIds' AND jsonb_array_length(p->'sampleIds')<>(result->>'total')::int THEN
        RAISE EXCEPTION 'FORBIDDEN';
      END IF;
      IF (result->>'total')::int>5000 THEN RETURN jsonb_build_object('total',result->'total','rows','[]'::jsonb); END IF;
      RETURN jsonb_build_object('total',result->'total','rows',coalesce((
        SELECT jsonb_agg(dossier_export_row(uid,roles,x,r,cfg) ORDER BY n)
        FROM jsonb_array_elements(result->'rows') WITH ORDINALITY t(j,n)
        JOIN biz_sample x ON x.id=j->>'id' LEFT JOIN dossier_record r ON r.sid=x.id
      ),'[]'::jsonb));
    END IF;$q$);
END $migration$;
