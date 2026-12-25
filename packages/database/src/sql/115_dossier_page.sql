SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Only derive the two field summaries used by the library, with the same visibility as dossier_view.
CREATE FUNCTION dossier_card_fields(uid text,roles text[],x biz_sample,cfg dossier_template,stored jsonb)
RETURNS TABLE(missing bigint,expires text) LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE vals jsonb:=coalesce(stored,dossier_material(x.extra_data))||
  jsonb_build_object('name',x.name,'supplier',x.supplier,'tracking_number',x.tracking_number);
BEGIN
  RETURN QUERY SELECT count(*) FILTER (WHERE f->>'required'='true' AND coalesce(btrim(vals->>(f->>'key')),'')=''),
    max(vals->>'expires') FILTER (WHERE f->>'key'='expires')
  FROM jsonb_array_elements(dossier_fields(cfg.fields,dossier_rights(uid,roles,x,cfg),dossier_family(x.category_id),vals)) f;
END $$;
REVOKE ALL ON FUNCTION dossier_card_fields(text,text[],biz_sample,dossier_template,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Active mini library and unfiltered Web list. Web filters and exports stay in dossier_run.
CREATE FUNCTION dossier_page(uid text, roles text[], cfg dossier_template, roster bigint, page_no integer, filters jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  mini boolean:=filters IS NOT NULL;
  keyword text:=lower(coalesce(filters->>'q',''));
  stage text:=coalesce(filters->>'stage','');
  inventory text:=coalesce(filters->>'status','');
  relation integer:=coalesce((filters->>'relation')::integer,0);
  manager boolean:=roles && ARRAY['warehouse_manager','super_admin'];
  admin boolean:=manager AND NOT stage_sample_blind(uid);
  scopes text[]:=ARRAY(SELECT data_scope FROM stage_sample_grants(uid,'sample:list:view'));
  page_size integer:=CASE WHEN mini THEN 12 ELSE 30 END;
  result jsonb;
BEGIN
  IF mini AND (current_setting('senche.client_scope',true) IS DISTINCT FROM 'miniprogram'
    OR cardinality(scopes)=0) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  WITH candidates AS MATERIALIZED (
    SELECT x.id,x.updated_at FROM biz_sample x
    LEFT JOIN sys_user buyer ON keyword<>'' AND buyer.id=x.owner_id
    LEFT JOIN biz_supplier factory ON keyword<>'' AND factory.id=x.supplier_id
    LEFT JOIN dossier_record d ON stage<>'' AND d.sid=x.id
    WHERE x.deleted_at IS NULL AND x.archived_at IS NULL
      -- Same active-row predicates as stage_sample_visible (021). Delegate composite scopes.
      AND CASE WHEN 'ALL'=ANY(scopes) THEN true
        WHEN cardinality(scopes)=0 THEN false
        WHEN scopes <@ ARRAY['SELF'] THEN x.owner_id=uid OR x.extra_data->>'submitterId'=uid
        ELSE stage_sample_visible(uid,x,'sample:list:view') END
      AND (filters->'categories' IS NULL OR (filters->'categories') ? x.category_id)
      AND (relation=0 OR (NOT stage_sample_blind(uid,x.id) AND
        CASE relation WHEN 1 THEN x.extra_data->>'submitterId' WHEN 2 THEN x.owner_id END=uid))
      AND CASE WHEN keyword='' OR position(keyword in lower(concat(x.name,' ',coalesce(nullif(x.product_code,''),x.code))))>0 THEN true
        WHEN position(keyword in lower(concat(x.name,' ',coalesce(nullif(x.product_code,''),x.code),
          '  ',coalesce(nullif(x.supplier,''),factory.name),' ',coalesce(nullif(buyer.name,''),x.owner_id),' ',x.tracking_number)))>0
          THEN NOT stage_sample_blind(uid,x.id) ELSE false END
      AND (inventory='' OR inventory=CASE WHEN x.status='stored'
        OR EXISTS(SELECT FROM biz_receipt_batch WHERE sample_id=x.id AND state='confirmed' AND quantity>0) THEN 'stored'
        WHEN EXISTS(SELECT FROM biz_sample_unit WHERE sample_id=x.id AND deleted_at IS NULL AND receipt_batch_id IS NULL)
          THEN CASE WHEN (stage_inbound_reconciliation(x.id)->>'stockedQuantity')::bigint>0 THEN 'stored' ELSE 'not_stocked' END
        ELSE 'not_stocked' END)
      AND CASE
        WHEN stage='' THEN true
        WHEN stage IN ('已实收','未实收') THEN (stage='已实收')=EXISTS(
          SELECT FROM biz_receipt_batch WHERE sample_id=x.id AND state<>'voided' AND quantity>0)
        WHEN stage IN ('资料待补充','资料已完善') THEN (stage='资料待补充')=(
          SELECT missing>0 FROM dossier_card_fields(uid,roles,x,cfg,d.vals))
        WHEN stage IN ('已过期','30天内到期') THEN (SELECT CASE WHEN expires ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          THEN CASE WHEN expires::date<(filters->>'today')::date THEN '已过期'
            WHEN expires::date<=(filters->>'today')::date+30 THEN '30天内到期' END END
          FROM dossier_card_fields(uid,roles,x,cfg,d.vals))=stage
        WHEN manager AND NOT stage_sample_blind(uid,x.id) THEN stage IN (
          '资质'||coalesce(nullif(d.decisions->>'qa',''),'待审核'),'报价'||coalesce(nullif(d.decisions->>'bid',''),'待审核'),
          d.decisions->>'decision',CASE WHEN d.round_id IS NOT NULL THEN CASE WHEN d.completed THEN '已评审' ELSE '待评审' END END)
        ELSE false END
  ), page AS MATERIALIZED (
    SELECT * FROM candidates ORDER BY updated_at DESC,id LIMIT page_size OFFSET (page_no-1)*page_size
  ), units AS (
    SELECT sample_id,count(*) FILTER (WHERE status='stored') stock,bool_or(receipt_batch_id IS NULL) legacy
    FROM biz_sample_unit JOIN page ON page.id=sample_id WHERE mini AND deleted_at IS NULL GROUP BY sample_id
  ), confirmed AS (
    SELECT DISTINCT sample_id FROM biz_receipt_batch JOIN page ON page.id=sample_id
    WHERE mini AND inventory='' AND state='confirmed' AND quantity>0
  ), cards AS (
    SELECT x.id,x.updated_at,CASE WHEN mini THEN jsonb_strip_nulls(jsonb_build_object(
      'id',x.id,'name',x.name,'code',coalesce(nullif(x.product_code,''),x.code),
      'inventoryStatus',CASE WHEN inventory<>'' THEN inventory WHEN x.status='stored' OR c.sample_id IS NOT NULL THEN 'stored'
        WHEN u.legacy THEN CASE WHEN (stage_inbound_reconciliation(x.id)->>'stockedQuantity')::bigint>0 THEN 'stored' ELSE 'not_stocked' END
        ELSE 'not_stocked' END,
      'missing',(SELECT missing FROM dossier_card_fields(uid,roles,x,cfg,r.vals)),
      'cover',CASE WHEN NOT v.blind THEN x.extra_data#>>'{product_images,0}' END,
      'ownerName',CASE WHEN NOT manager AND NOT v.blind THEN coalesce(nullif(person.name,''),x.owner_id) END,
      'submitterName',CASE WHEN manager AND NOT v.blind THEN coalesce(nullif(person.name,''),x.extra_data->>'submitterId') END,
      'stock',CASE WHEN manager THEN coalesce(u.stock,0) END,
      'decision',CASE WHEN manager AND NOT v.blind THEN r.decisions->>'decision' END,
      'pendingMeeting',CASE WHEN manager AND NOT v.blind THEN r.round_id IS NOT NULL AND NOT coalesce(r.completed,false) END))
    ELSE dossier_view(uid,roles,x,r,cfg,false)||jsonb_build_object(
      'ownerId',CASE WHEN NOT v.blind THEN x.owner_id END,'productCode',x.product_code) END item
    FROM page p JOIN biz_sample x ON x.id=p.id LEFT JOIN dossier_record r ON r.sid=p.id
    LEFT JOIN units u ON u.sample_id=p.id LEFT JOIN confirmed c ON c.sample_id=p.id
    LEFT JOIN sys_user person ON mini AND person.id=CASE WHEN manager THEN x.extra_data->>'submitterId' ELSE x.owner_id END
    CROSS JOIN LATERAL (SELECT stage_sample_blind(uid,x.id) blind OFFSET 0) v
  ), listed AS MATERIALIZED (
    SELECT r.completed FROM dossier_record r JOIN candidates c ON c.id=r.sid
    WHERE manager AND r.round_id IS NOT NULL AND NOT stage_sample_blind(uid,r.sid)
  )
  SELECT jsonb_build_object('enabled',true,'admin',admin,'total',(SELECT count(*) FROM candidates),
    'rows',coalesce((SELECT jsonb_agg(item ORDER BY updated_at DESC,id) FROM cards),'[]'))
    || CASE WHEN mini THEN jsonb_build_object('page',page_no,'pageSize',page_size)
    ELSE jsonb_build_object('revision',roster,'listed',(SELECT count(*) FROM listed),
      'finished',(SELECT count(*) FROM listed WHERE completed),
      'rosterTotal',CASE WHEN admin THEN (SELECT count(*) FROM dossier_record r JOIN biz_sample x ON x.id=r.sid
        WHERE r.round_id IS NOT NULL AND stage_sample_visible(uid,x,'sample:list:view') AND NOT stage_sample_blind(uid,x.id)) END)
    END INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION dossier_page(text,text[],dossier_template,bigint,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;

DO $migration$
DECLARE src text:=pg_get_functiondef('dossier_run(text,text[],text,jsonb,text)'::regprocedure);
 anchor text:=$q$IF op='list' AND p->>'view'='library' THEN$q$;
BEGIN
 IF strpos(src,anchor)=0 THEN RAISE EXCEPTION 'Unexpected dossier list'; END IF;
 EXECUTE replace(src,anchor,$q$IF op='list' AND (p->>'view'='libraryPage' OR (
    coalesce(p->>'view','') IN ('','list') AND p->>'archived' IS DISTINCT FROM 'true'
    AND coalesce(p->>'q','')='' AND coalesce(p->>'categoryId','')='' AND coalesce(p->>'ownerId','')=''
    AND coalesce(p->>'supplierId','')='' AND coalesce(p->>'roster','')='' AND coalesce(p->>'missing','')=''
    AND coalesce(p->>'stock','')='' AND coalesce(p->>'received','')='' AND coalesce(p->>'expiry','')=''
    AND coalesce(p->'decisions','{}') IN ('{}'::jsonb,'{"qa":"","bid":"","decision":""}'::jsonb)
  )) THEN
    RETURN dossier_page(uid,roles,cfg,current_roster,greatest(1,(p->>'page')::integer),CASE WHEN p->>'view'='libraryPage' THEN p END);
  END IF;
  $q$||anchor);
END $migration$;
