SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- List only the current workbook visible in each sample's pricing form.
DO $migration$
DECLARE
 src text:=pg_get_functiondef('dossier_run(text,text[],text,jsonb,text)'::regprocedure);
 anchor text:=$q$IF op='list' AND p->>'view'='library' THEN$q$;
BEGIN
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Unexpected dossier list'; END IF;
 src:=replace(src,$q$IF op='detail' THEN RETURN dossier_view(uid,roles,s,d,cfg,true)$q$,
  $q$IF op='detail' THEN RETURN jsonb_build_object('categoryName',(SELECT c.name FROM biz_category c WHERE c.id=s.category_id))||dossier_view(uid,roles,s,d,cfg,true)$q$);
 IF strpos(src,'''categoryName''')=0 THEN RAISE EXCEPTION 'Unexpected dossier detail'; END IF;
 EXECUTE replace(src,anchor,$q$
 IF op='list' AND p->>'view'='bom' THEN
   WITH files AS MATERIALIZED (
     SELECT x.id,x.name,coalesce(nullif(x.product_code,''),x.code) code,
       m.object_key AS key,m.original_name AS filename,m.created_at AS uploaded
     FROM biz_sample x LEFT JOIN dossier_record r ON r.sid=x.id
     JOIN biz_material_upload m ON m.sample_id=x.id AND m.status='ready'
       AND m.object_key=coalesce(r.vals,dossier_material(x.extra_data))->>
         (CASE WHEN p->>'family'='food' THEN 'buyer_bom_file' ELSE 'other_bom_file' END)
     WHERE x.archived_at IS NULL AND x.deleted_at IS NULL
       AND stage_sample_visible(uid,x,'sample:list:view')
       AND (dossier_rights(uid,roles,x,cfg)->>'pricing')::int>0
       AND dossier_family(x.category_id)=p->>'family'
   )
   SELECT jsonb_build_object('enabled',true,'total',(SELECT count(*) FROM files),
     'rows',coalesce((SELECT jsonb_agg(page ORDER BY uploaded DESC,id) FROM
       (SELECT * FROM files ORDER BY uploaded DESC,id
         LIMIT 30 OFFSET greatest(0,coalesce((p->>'page')::int,1)-1)*30) page),'[]')) INTO result;
   RETURN result;
 END IF;
 $q$||anchor);
END $migration$;
