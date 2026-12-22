SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Stable workbook columns retain their positions. Additional columns use immutable field IDs.
CREATE FUNCTION dossier_column(k text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE k WHEN 'endorsement' THEN 'factory_endorsement' WHEN 'capacity' THEN 'factory_capacity'
   WHEN 'memo' THEN 'remarks' WHEN 'tracking_number' THEN 'courier_info'
   WHEN 'name' THEN 'name' WHEN 'product_parameters' THEN k WHEN 'buyer_quoted_price' THEN k
   ELSE 'attr_'||k END
$$;

ALTER FUNCTION stage_excel_template_context_v1(text,jsonb) RENAME TO dossier_legacy_excel_context;
CREATE FUNCTION stage_excel_template_context_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE
 old_data jsonb:=dossier_legacy_excel_context(uid,input);
 cfg dossier_template; roles text[]; row_data jsonb; s biz_sample; d dossier_record;
 v jsonb; f jsonb; k text; x jsonb; vals jsonb; visible text[]; editable text[];
 rows_out jsonb:='[]'; included text[]:='{}'; cols jsonb;
BEGIN
 IF NOT (SELECT enabled FROM dossier_state) THEN RETURN old_data; END IF;
 SELECT * INTO cfg FROM dossier_template WHERE author IS NULL ORDER BY revision DESC LIMIT 1;
 SELECT array_agg(role_id) INTO roles FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL;
 FOR row_data IN SELECT value FROM jsonb_array_elements(old_data->'rows') LOOP
   SELECT * INTO s FROM biz_sample WHERE id=row_data->>'sampleId';
   SELECT * INTO d FROM dossier_record WHERE sid=s.id;
   v:=dossier_view(uid,roles,s,d,cfg,true);
   visible:=ARRAY['sample_code','category_id']; editable:='{}';
   vals:=jsonb_build_object('category_id',s.category_id);
   IF (v#>>'{rights,basic}')::int>0 THEN
     visible:=visible||ARRAY['owner_name','sample_quantity','stage_code'];
     vals:=vals||jsonb_build_object('stage_code',CASE WHEN jsonb_array_length(v->'missing')>0 THEN '资料待补充' ELSE '资料已完善' END);
     vals:=vals||jsonb_build_object('owner_name',v->'owner','sample_quantity',s.extra_data->'sample_quantity');
   END IF;
   IF (v#>>'{rights,qualification}')::int>0 THEN
     visible:=array_append(visible,'supplier_id');
     vals:=vals||jsonb_build_object('supplier_id',s.supplier_id);
   END IF;
   FOR f IN SELECT value FROM jsonb_array_elements(v->'fields') LOOP
     IF NOT (v->'values')?(f->>'key') THEN CONTINUE; END IF;
     IF f->>'type' IN ('excel','file','image') THEN
       IF f->>'key' IN ('picture','license') THEN
         k:=CASE f->>'key' WHEN 'picture' THEN 'product_images' ELSE 'factory_credentials' END;
         visible:=array_append(visible,k);
         vals:=vals||jsonb_build_object(k,v->'files'->(v#>>ARRAY['values',f->>'key'])->>'name');
       END IF;
       CONTINUE;
     END IF;
     k:=dossier_column(f->>'key'); x:=v#>ARRAY['values',f->>'key'];
     IF f->>'type'='select' THEN x:=coalesce(f#>ARRAY['options',x#>>'{}'],f->'previousLabel',x); END IF;
     IF f->>'type'='number' AND x#>>'{}' ~ '^[0-9]+([.][0-9]+)?$' THEN x:=to_jsonb((x#>>'{}')::numeric); END IF;
     vals:=vals||jsonb_build_object(k,x);
     visible:=array_append(visible,k);
     IF v#>>ARRAY['rights',f->>'group']='2' THEN editable:=array_append(editable,k); END IF;
     IF NOT k=ANY(included) THEN included:=array_append(included,k); END IF;
   END LOOP;
   rows_out:=rows_out||jsonb_build_object('sampleId',s.id,'sampleCode',row_data->'sampleCode','expectedVersion',s.version,
     'values',vals,'visibleKeys',visible,'editableKeys',editable);
 END LOOP;
 SELECT coalesce(jsonb_agg(a.f ORDER BY n),'[]') INTO cols FROM jsonb_array_elements(cfg.fields) WITH ORDINALITY a(f,n)
 WHERE dossier_column(a.f->>'key')=ANY(included) AND left(dossier_column(a.f->>'key'),5)='attr_';
 RETURN jsonb_build_object('rows',rows_out,'revision',cfg.revision,'additional',cols,
   'choices',jsonb_build_object('category_id',old_data#>'{choices,category_id}','supplier_id','[]'::jsonb));
END $$;

CREATE FUNCTION dossier_excel_save(uid text,sid text,payload jsonb,rev text,job text) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE cfg dossier_template; roles text[]; item record; f jsonb; patch jsonb:='{}'; part record; s biz_sample; d dossier_record;
BEGIN
 SELECT * INTO cfg FROM dossier_template WHERE author IS NULL ORDER BY revision DESC LIMIT 1;
 IF rev IS DISTINCT FROM cfg.revision::text THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
 SELECT array_agg(role_id) INTO roles FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL;
 IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
 FOR item IN SELECT * FROM jsonb_each(payload) LOOP
   SELECT value INTO f FROM jsonb_array_elements(cfg.fields) WHERE dossier_column(value->>'key')=item.key;
   IF NOT FOUND OR f->>'type' IN ('file','image','excel') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
   patch:=jsonb_set(patch,ARRAY[f->>'group'],coalesce(patch->(f->>'group'),'{}')||jsonb_build_object(f->>'key',item.value));
 END LOOP;
 FOR part IN SELECT * FROM jsonb_each(patch) LOOP
   SELECT * INTO s FROM biz_sample WHERE id=sid;
   SELECT * INTO d FROM dossier_record WHERE dossier_record.sid=s.id;
   PERFORM dossier_run(uid,roles,s.id,jsonb_build_object('op','save','template',cfg.revision,'revision',coalesce(d.revision,0),
     'version',s.version,'group',part.key,'changes',part.value),'excel-'||job||'-'||md5(s.id)||'-'||part.key);
 END LOOP;
END $$;

-- Preserve existing row locks, scoped grants, partial savepoints, receipts and idempotency.
DO $$
DECLARE src text:=pg_get_functiondef('stage_excel_commit_v1(text,jsonb)'::regprocedure);
 first_pos int:=strpos(src,'      IF jsonb_typeof(payload)');
 last_pos int:=strpos(src,'      INSERT INTO sys_audit_log');
BEGIN
 IF first_pos=0 OR last_pos<=first_pos THEN RAISE EXCEPTION 'Unexpected legacy Excel writer'; END IF;
 EXECUTE left(src,first_pos-1)||
   '      IF (SELECT enabled FROM dossier_state) THEN
        PERFORM dossier_excel_save(uid,s.id,payload,row_data->>''dossierRevision'',job.id);
      ELSE
 '||substr(src,first_pos,last_pos-first_pos)||'      END IF;
 '||substr(src,last_pos);
END $$;
REVOKE ALL ON FUNCTION dossier_column(text),dossier_legacy_excel_context(text,jsonb),stage_excel_template_context_v1(text,jsonb),
 dossier_excel_save(text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated,service_role;
