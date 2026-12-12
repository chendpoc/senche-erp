INSERT INTO biz_excel_template(id,name,fields,template_code,target_node_key,mode,columns_json,source_sheet)
VALUES('buyer_basics_v1','买手&小心基础台账','{}','buyer_basics_v1','BASIC','batch_update','[]','买手&小心')
ON CONFLICT(id) DO NOTHING;

CREATE OR REPLACE FUNCTION stage_excel_ledger_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  cap integer:=coalesce((input->>'limit')::integer,5000);
  blind boolean:=stage_sample_blind(uid);
  rows_found jsonb;
  has_more boolean;
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['sampleIds','categoryId','supplierId','ownerId','limit']<>'{}'
    OR cap NOT BETWEEN 1 AND 5000 OR (input ? 'sampleIds' AND (jsonb_typeof(input->'sampleIds')<>'array'
      OR jsonb_array_length(input->'sampleIds')>2000 OR EXISTS(SELECT FROM jsonb_array_elements(input->'sampleIds') v WHERE jsonb_typeof(v)<>'string')))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:export:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF blind AND input ?| ARRAY['ownerId','supplierId'] THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  WITH found AS (
    SELECT s.* FROM biz_sample s WHERE s.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:export:xlsx')
      AND (input->>'categoryId' IS NULL OR s.category_id=input->>'categoryId')
      AND (input->>'supplierId' IS NULL OR s.supplier_id=input->>'supplierId')
      AND (input->>'ownerId' IS NULL OR s.owner_id=input->>'ownerId')
      AND (input->'sampleIds' IS NULL OR s.id IN (SELECT jsonb_array_elements_text(input->'sampleIds')))
    ORDER BY s.created_at DESC,s.id LIMIT cap+1
  ), numbered AS (SELECT *,row_number() OVER(ORDER BY created_at DESC,id) n FROM found)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'sampleId',s.id,'productCode',coalesce(s.product_code,s.code),'name',s.name,
    'supplier',CASE WHEN blind THEN '' ELSE coalesce((SELECT sup.name FROM biz_supplier sup WHERE sup.id=s.supplier_id),s.supplier,'') END,
    'category',coalesce((SELECT c.name FROM biz_category c WHERE c.id=s.category_id),''),'deliveryMode',coalesce(s.delivery_mode,''),'status',s.status,
    'productImages',coalesce(s.extra_data->'product_images','[]'::jsonb),'parameters',coalesce(s.extra_data->'product_parameters','""'::jsonb),
    'quantity',coalesce(s.extra_data->'sample_quantity','0'::jsonb),
    'referencePrice',CASE WHEN blind THEN NULL ELSE s.extra_data->'buyer_quoted_price' END,
    'factoryEndorsement',coalesce(s.extra_data->'factory_endorsement','""'::jsonb),'qualifications',coalesce(s.extra_data->'factory_credentials','[]'::jsonb),
    'capacity',coalesce(s.extra_data->'factory_capacity','""'::jsonb),'notes',coalesce(s.extra_data->'remarks','""'::jsonb),
    'shelf',coalesce((SELECT sh.name FROM biz_shelf sh WHERE sh.id=s.shelf_id),''),'tags',s.tags,
    'verified',s.verified_at IS NOT NULL,'verifiedBy',coalesce((SELECT u.name FROM sys_user u WHERE u.id=s.verified_by),''),'verifiedAt',s.verified_at,
    'originalSubmitter',CASE WHEN blind THEN '' ELSE coalesce((SELECT u.name FROM sys_user u WHERE u.id=s.extra_data->>'submitterId'),'') END,
    'currentOwner',CASE WHEN blind THEN '' ELSE coalesce((SELECT u.name FROM sys_user u WHERE u.id=s.owner_id),'') END,
    'inboundOperator',coalesce((SELECT string_agg(DISTINCT actor.name,'、') FROM biz_receipt_batch b JOIN sys_user actor ON actor.id=b.confirmed_by
      WHERE b.sample_id=s.id AND b.state='confirmed' AND b.confirmed_at IS NOT NULL AND b.original_shelf_id IS NOT NULL),''),
    'verificationTag',CASE WHEN s.verified_at IS NULL THEN '未核实' ELSE '已核实' END) ORDER BY n) FILTER(WHERE n<=cap),'[]'),
    bool_or(n>cap) INTO rows_found,has_more FROM numbered s;
  RETURN jsonb_build_object('rows',rows_found,'hasMore',coalesce(has_more,false));
END $$;

CREATE OR REPLACE FUNCTION stage_excel_template_context_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  rows_found jsonb;
  blind boolean:=stage_sample_blind(uid);
  editable text[]:=ARRAY['name','supplier_id','category_id','product_images','product_parameters','sample_quantity',
    'buyer_quoted_price','factory_endorsement','factory_credentials','factory_capacity','remarks','courier_info'];
  visible text[]:=editable||ARRAY['sample_code','owner_name','stage_code'];
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['sampleIds']<>'{}'
    OR jsonb_typeof(input->'sampleIds') IS DISTINCT FROM 'array' OR jsonb_array_length(input->'sampleIds') NOT BETWEEN 1 AND 2000
    OR EXISTS(SELECT FROM jsonb_array_elements(input->'sampleIds') v WHERE jsonb_typeof(v)<>'string' OR length(v#>>'{}')>160)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('sampleId',s.id,'sampleCode',coalesce(s.product_code,s.code),'expectedVersion',s.version,
    'values',jsonb_build_object('name',s.name,'supplier_id',CASE WHEN blind THEN NULL ELSE s.supplier_id END,'category_id',s.category_id,
      'product_images',coalesce(s.extra_data->'product_images','[]'::jsonb),'product_parameters',s.extra_data->'product_parameters',
      'sample_quantity',s.extra_data->'sample_quantity','buyer_quoted_price',CASE WHEN blind THEN NULL ELSE s.extra_data->'buyer_quoted_price' END,
      'factory_endorsement',s.extra_data->'factory_endorsement','factory_credentials',coalesce(s.extra_data->'factory_credentials','[]'::jsonb),
      'factory_capacity',s.extra_data->'factory_capacity','owner_name',u.name,'remarks',s.extra_data->'remarks',
      'stage_code',s.status,'courier_info',s.extra_data->'courier_info'),
    'editableKeys',CASE WHEN blind THEN array_remove(array_remove(editable,'supplier_id'),'buyer_quoted_price') ELSE editable END,
    'visibleKeys',CASE WHEN blind THEN array_remove(array_remove(array_remove(visible,'owner_name'),'supplier_id'),'buyer_quoted_price') ELSE visible END)
    ORDER BY s.id),'[]') INTO rows_found
  FROM biz_sample s LEFT JOIN sys_user u ON u.id=s.owner_id
  WHERE s.deleted_at IS NULL AND s.archived_at IS NULL AND s.id IN (SELECT jsonb_array_elements_text(input->'sampleIds'))
    AND stage_sample_visible(uid,s,'sample:import:xlsx') AND stage_sample_visible(uid,s,'sample:record:update');
  RETURN jsonb_build_object('rows',rows_found,'choices',jsonb_build_object(
    'supplier_id',CASE WHEN blind THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(id ORDER BY name,id) FROM biz_supplier WHERE deleted_at IS NULL AND risk_status<>'blacklisted'),'[]') END,
    'category_id',coalesce((SELECT jsonb_agg(id ORDER BY name,id) FROM biz_category WHERE deleted_at IS NULL),'[]')));
END $$;

CREATE OR REPLACE FUNCTION stage_excel_preview_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  rows_input jsonb:=input->'rows';
  total integer;
  passed integer;
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['jobId','fileHash','receiptFileId','rows']<>'{}'
    OR coalesce(input->>'jobId','') !~ '^[a-f0-9-]{36}$' OR coalesce(input->>'fileHash','') !~ '^[a-f0-9]{64}$'
    OR coalesce(length(input->>'receiptFileId'),0) NOT BETWEEN 1 AND 512 OR jsonb_typeof(rows_input) IS DISTINCT FROM 'array'
    OR jsonb_array_length(rows_input) NOT BETWEEN 1 AND 2000 OR EXISTS(SELECT FROM jsonb_array_elements(rows_input) r
      WHERE jsonb_typeof(r.value)<>'object' OR coalesce(r.value->>'sampleId','')='' OR coalesce(r.value->>'rowNumber','') !~ '^[1-9][0-9]{0,3}$'
        OR jsonb_typeof(r.value->'payload') IS DISTINCT FROM 'object' OR jsonb_typeof(r.value->'errors') IS DISTINCT FROM 'array')
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  INSERT INTO biz_excel_import_job(id,template_id,actor_id,file_id,status,template_version,node_key,receipt_file_id,summary,template_snapshot)
  VALUES(input->>'jobId','buyer_basics_v1',uid,input->>'fileHash','previewed',1,'BASIC',input->>'receiptFileId',
    jsonb_build_object('total',jsonb_array_length(rows_input),'passed',(SELECT count(*) FROM jsonb_array_elements(rows_input) r WHERE r.value->'errors'='[]'),
      'failed',(SELECT count(*) FROM jsonb_array_elements(rows_input) r WHERE r.value->'errors'<>'[]')),'{}')
  ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT FROM biz_excel_import_job WHERE id=input->>'jobId' AND actor_id=uid AND file_id=input->>'fileHash'
    AND receipt_file_id=input->>'receiptFileId') THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
  INSERT INTO biz_excel_import_row_log(id,job_id,row_number,status,detail)
  SELECT input->>'jobId'||'/'||(r.value->>'rowNumber'),input->>'jobId',(r.value->>'rowNumber')::integer,
    CASE WHEN r.value->'errors'='[]' THEN 'valid' ELSE 'invalid' END,r.value FROM jsonb_array_elements(rows_input) r
  ON CONFLICT(id) DO NOTHING;
  SELECT count(*),count(*) FILTER(WHERE detail->'errors'='[]') INTO total,passed FROM biz_excel_import_row_log WHERE job_id=input->>'jobId';
  RETURN jsonb_build_object('id',input->>'jobId','jobId',input->>'jobId','status',
    (SELECT status FROM biz_excel_import_job WHERE id=input->>'jobId'),'total',total,'passed',passed,'failed',total-passed);
END $$;

CREATE OR REPLACE FUNCTION stage_excel_commit_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  job biz_excel_import_job;
  log biz_excel_import_row_log;
  row_data jsonb;
  payload jsonb;
  field record;
  s biz_sample;
  supplier_name text;
  committed integer:=0;
  total integer;
  failed integer;
  mode text:=input->>'commitMode';
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['jobId','commitMode']<>'{}' OR mode NOT IN ('atomic','partial')
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT * INTO job FROM biz_excel_import_job WHERE id=input->>'jobId' AND actor_id=uid AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF job.status='committed' THEN RETURN jsonb_build_object('id',job.id,'jobId',job.id,'status',job.status)||job.summary; END IF;
  IF job.status<>'previewed' OR job.template_id<>'buyer_basics_v1' OR job.template_version<>1 THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  IF mode='atomic' AND EXISTS(SELECT FROM biz_excel_import_row_log WHERE job_id=job.id AND biz_excel_import_row_log.detail->'errors'<>'[]')
    THEN RAISE EXCEPTION 'INVALID_ROWS'; END IF;
  FOR log IN SELECT * FROM biz_excel_import_row_log WHERE job_id=job.id ORDER BY row_number FOR UPDATE LOOP
    row_data:=log.detail;
    IF row_data->'errors'<>'[]' OR row_data->>'status'='committed' THEN CONTINUE; END IF;
    BEGIN
      SELECT * INTO s FROM biz_sample WHERE id=row_data->>'sampleId' AND deleted_at IS NULL AND archived_at IS NULL FOR UPDATE;
      IF NOT FOUND OR NOT stage_sample_visible(uid,s,'sample:import:xlsx') OR NOT stage_sample_visible(uid,s,'sample:record:update')
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF s.version<>(row_data->>'expectedVersion')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      payload:=row_data->'payload';
      IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR payload-ARRAY['name','supplier_id','category_id','product_images',
        'product_parameters','sample_quantity','buyer_quoted_price','factory_endorsement','factory_credentials','factory_capacity',
        'remarks','courier_info']<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      FOR field IN SELECT key,value FROM jsonb_each(payload) LOOP
        IF field.key IN ('name','supplier_id','category_id','product_parameters','factory_endorsement','factory_capacity','remarks','courier_info')
          AND jsonb_typeof(field.value)<>'string' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key='name' AND length(btrim(field.value#>>'{}')) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key IN ('product_parameters','factory_endorsement','remarks') AND length(field.value#>>'{}')>4000 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key IN ('factory_capacity','courier_info') AND length(field.value#>>'{}')>500 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key='sample_quantity' AND (jsonb_typeof(field.value)<>'number' OR (field.value#>>'{}')::numeric<>floor((field.value#>>'{}')::numeric)
          OR (field.value#>>'{}')::numeric NOT BETWEEN 1 AND 100000) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key='buyer_quoted_price' AND (jsonb_typeof(field.value)<>'number' OR (field.value#>>'{}')::numeric<0
          OR (field.value#>>'{}')::numeric>1000000000) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key IN ('product_images','factory_credentials') THEN
          IF jsonb_typeof(field.value)<>'array' OR jsonb_array_length(field.value)>20 OR EXISTS(
            SELECT FROM jsonb_array_elements_text(field.value) f(key) LEFT JOIN biz_material_upload up ON up.object_key=key AND up.actor_id=uid
            WHERE up.id IS NULL AND f.key NOT IN (SELECT jsonb_array_elements_text(coalesce(s.extra_data->'product_images','[]')||coalesce(s.extra_data->'factory_credentials','[]'))))
            THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
          IF field.key='product_images' AND EXISTS(SELECT FROM jsonb_array_elements_text(field.value) f(key)
            JOIN biz_material_upload up ON up.object_key=key AND up.status='ready' WHERE up.mime NOT LIKE 'image/%') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        END IF;
      END LOOP;
      IF payload ? 'category_id' AND NOT EXISTS(SELECT FROM biz_category WHERE id=payload->>'category_id' AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      supplier_name:=NULL;
      IF payload ? 'supplier_id' THEN
        SELECT name INTO supplier_name FROM biz_supplier WHERE id=payload->>'supplier_id' AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      END IF;
      UPDATE biz_sample SET name=coalesce(payload->>'name',name),category_id=coalesce(payload->>'category_id',category_id),
        supplier_id=coalesce(payload->>'supplier_id',supplier_id),supplier=coalesce(supplier_name,supplier),
        extra_data=extra_data||(payload-ARRAY['name','supplier_id','category_id']),version=version+1,updated_at=now()
        WHERE id=s.id RETURNING * INTO s;
      IF payload ? 'product_images' THEN
        UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now() WHERE sample_id=s.id AND metadata->>'kind'='product' AND deleted_at IS NULL;
        INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
        SELECT gen_random_uuid()::text,s.id,f.key,jsonb_build_object('kind','product'),f.ord
          FROM jsonb_array_elements_text(payload->'product_images') WITH ORDINALITY f(key,ord);
      END IF;
      IF payload ? 'factory_credentials' THEN
        UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now() WHERE sample_id=s.id AND metadata->>'kind'='qualification' AND deleted_at IS NULL;
        INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
        SELECT gen_random_uuid()::text,s.id,f.key,jsonb_build_object('kind','qualification'),f.ord
          FROM jsonb_array_elements_text(payload->'factory_credentials') WITH ORDINALITY f(key,ord);
      END IF;
      INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
        VALUES(gen_random_uuid()::text,uid,'samples.update',s.id,jsonb_build_object('source','excel_import','jobId',job.id,
          'rowNumber',log.row_number,'fields',(SELECT coalesce(jsonb_agg(audit_field.key ORDER BY audit_field.key),'[]') FROM jsonb_object_keys(payload) audit_field(key))));
      row_data:=jsonb_set(row_data,'{status}','"committed"'); committed:=committed+1;
    EXCEPTION WHEN OTHERS THEN
      IF mode='atomic' OR SQLSTATE NOT IN ('P0001','23514','23503','22P02','22007','22008') THEN RAISE; END IF;
      row_data:=jsonb_set(row_data,'{status}','"invalid"');
      row_data:=jsonb_set(row_data,'{errors}',coalesce(row_data->'errors','[]')||to_jsonb(SQLERRM));
    END;
    UPDATE biz_excel_import_row_log SET status=row_data->>'status',detail=row_data,version=version+1,updated_at=now() WHERE id=log.id;
  END LOOP;
  SELECT count(*),count(*) FILTER(WHERE biz_excel_import_row_log.detail->'errors'<>'[]') INTO total,failed FROM biz_excel_import_row_log WHERE job_id=job.id;
  UPDATE biz_excel_import_job SET status='committed',summary=jsonb_build_object('total',total,'passed',total-failed,'failed',failed,'committed',committed),
    version=version+1,updated_at=now() WHERE id=job.id;
  RETURN jsonb_build_object('id',job.id,'jobId',job.id,'status','committed','total',total,'passed',total-failed,'failed',failed,'committed',committed,
    'audit',jsonb_build_object('total',total,'passed',total-failed,'failed',failed,'committed',committed));
END $$;

CREATE OR REPLACE FUNCTION stage_excel_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  CASE operation
    WHEN 'excel.ledger' THEN RETURN stage_excel_ledger_v1(uid,input);
    WHEN 'excel.templateContext' THEN RETURN stage_excel_template_context_v1(uid,input);
    WHEN 'excel.previewImport' THEN RETURN stage_excel_preview_v1(uid,input);
    WHEN 'excel.commitImport' THEN RETURN stage_excel_commit_v1(uid,input);
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
END $$;

CREATE OR REPLACE FUNCTION stage_material_v1(ws text,uid text,client text,op text,body jsonb,k text,fp text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE answer jsonb; prior sys_idempotency_key%ROWTYPE; writing boolean;
BEGIN
  IF client NOT IN ('web','miniprogram') OR jsonb_typeof(body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  PERFORM set_config('senche.client_scope',client,true);
  PERFORM pg_advisory_xact_lock_shared(78401103);
  writing:=split_part(op,'.',array_length(string_to_array(op,'.'),1)) NOT IN
    ('list','get','detail','quick','pool','options','tree','lookup','unclaimed','batches','reconcile',
     'resolve','export','ledger','templateContext');
  IF writing THEN
    IF coalesce(k,'') !~ '^[A-Za-z0-9._:-]{1,128}$' OR coalesce(fp,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY'; END IF;
    SELECT encode(sha256(convert_to(concat_ws('/',fp,client,u.token_version,u.dept_id,
      (SELECT jsonb_agg(jsonb_build_array(r.id,r.version,r.data_scope,m.id,m.version) ORDER BY r.id,m.id)
       FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
       JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
       JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both',client)
       WHERE ur.user_id=uid AND ur.deleted_at IS NULL)),'UTF8')),'hex') INTO fp FROM sys_user u WHERE u.id=uid;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('/',ws,uid,op,k),0));
    SELECT * INTO prior FROM sys_idempotency_key WHERE workspace_id=ws AND actor_id=uid AND operation=op AND request_key=k FOR UPDATE;
    IF FOUND AND prior.expires_at>clock_timestamp() THEN
      IF prior.payload_digest<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF split_part(op,'.',1) IN ('samples','inbound') AND EXISTS(
        SELECT FROM jsonb_array_elements_text(CASE WHEN op='samples.reassign' THEN prior.response->'ids'
          WHEN op LIKE 'samples.%' THEN jsonb_build_array(prior.response->>'id')
          ELSE coalesce((SELECT jsonb_build_array(b.sample_id) FROM biz_receipt_batch b WHERE b.id=prior.response->>'id' AND b.sample_id IS NOT NULL),'[]') END) ref(sid)
        WHERE NOT EXISTS(SELECT FROM biz_sample s WHERE s.id=ref.sid AND stage_sample_visible(uid,s,'sample:list:view'))
      ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      RETURN prior.response;
    END IF;
  ELSIF k IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  CASE split_part(op,'.',1)
    WHEN 'uploads' THEN
      IF op<>'uploads.allocate' OR NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
        JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
        WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND m.id IN ('sample:record:create','inbound:receive','warehouse:supplier:manage') AND m.client_scope IN ('both',client))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF coalesce(body->>'mime','') NOT IN ('image/jpeg','image/png','image/webp','application/pdf') OR coalesce(body->>'bytes','') !~ '^[1-9][0-9]{0,7}$'
        OR (body->>'bytes')::int>10485760 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      INSERT INTO biz_material_upload(id,actor_id,object_key,mime,bytes) VALUES(gen_random_uuid()::text,uid,
        'material/'||ws||'/'||gen_random_uuid()::text,body->>'mime',(body->>'bytes')::int)
        RETURNING jsonb_build_object('id',id,'object_key',object_key) INTO answer;
    WHEN 'master' THEN answer:=stage_master_v1(uid,op,body);
    WHEN 'samples' THEN
      IF op='samples.update' THEN answer:=stage_sample_update_v1(uid,body); ELSE answer:=stage_samples_v1(uid,op,body); END IF;
    WHEN 'inbound' THEN answer:=stage_inbound_v1(uid,op,body);
    WHEN 'qrcode' THEN IF op='qrcode.resolve' THEN answer:=stage_qrcode_v1(uid,body); ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WHEN 'audit' THEN answer:=stage_audit_v1(uid,op,body);
    WHEN 'excel' THEN answer:=stage_excel_v1(uid,op,body);
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
  IF writing THEN
    INSERT INTO sys_idempotency_key VALUES(ws,uid,op,k,fp,answer,clock_timestamp()+interval '24 hours')
      ON CONFLICT(workspace_id,actor_id,operation,request_key) DO UPDATE SET response=excluded.response,payload_digest=excluded.payload_digest,expires_at=excluded.expires_at;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid()::text,uid,op,
      coalesce(answer->>'id',body->>'id'),coalesce(answer->'audit','{}'));
  END IF;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION stage_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION stage_excel_v1(text,text,jsonb),stage_excel_ledger_v1(text,jsonb),
  stage_excel_template_context_v1(text,jsonb),stage_excel_preview_v1(text,jsonb),stage_excel_commit_v1(text,jsonb) FROM PUBLIC;
