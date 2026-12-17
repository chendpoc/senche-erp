-- Workbook bytes stay in private storage. This table never contains signed URLs.
CREATE TABLE biz_excel_file (
  id text PRIMARY KEY, actor_id text NOT NULL REFERENCES sys_user,
  purpose text NOT NULL CHECK (purpose IN ('source','template','ledger','import','receipt')),
  file_id text NOT NULL, template_id text REFERENCES biz_excel_template, template_version int,
  job_id text REFERENCES biz_excel_import_job, snapshot jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX excel_source_version ON biz_excel_file(template_id,template_version) WHERE purpose='source';
CREATE INDEX excel_job_files ON biz_excel_file(job_id);
REVOKE ALL ON biz_excel_file FROM PUBLIC;

CREATE FUNCTION excel_context_v1(uid text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  t biz_excel_template; j biz_excel_import_job; wf record; node_key text;
  roles text[]; ids text[]; samples jsonb; rows_json jsonb; forms jsonb;
  perm text; required text; purpose text:=body->>'purpose'; manager boolean:=purpose='manage';
BEGIN
  perm:=CASE WHEN manager THEN 'workflow:def:manage'
    WHEN purpose='export' THEN CASE WHEN EXISTS(SELECT FROM stage_sample_grants(uid,'excel:template:download'))
      THEN 'excel:template:download' ELSE 'sample:export:xlsx' END ELSE 'sample:import:xlsx' END;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,perm)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT array_agg(r.id ORDER BY r.id) INTO roles FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id
    WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND r.deleted_at IS NULL;
  IF body ? 'jobId' THEN
    SELECT * INTO j FROM biz_excel_import_job WHERE actor_id=uid AND id=body->>'jobId' AND deleted_at IS NULL;
    IF NOT FOUND OR j.template_id='buyer_basics_v1' THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF j.status='committed' AND purpose='commit' THEN RETURN jsonb_build_object('job',to_jsonb(j)); END IF;
    SELECT jsonb_agg(detail ORDER BY row_number),array_agg(detail->>'sampleId') INTO rows_json,ids
      FROM biz_excel_import_row_log WHERE job_id=j.id;
  ELSE ids:=ARRAY(SELECT jsonb_array_elements_text(body->'sampleIds')); END IF;
  SELECT * INTO t FROM biz_excel_template WHERE id=coalesce(j.template_id,body->>'templateId')
    AND workflow_version_id IS NOT NULL AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND OR (NOT t.enabled AND NOT manager AND purpose<>'receipt') THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF purpose='receipt' THEN t:=jsonb_populate_record(t,j.template_snapshot);
  ELSIF j.template_version<>t.version THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  SELECT v.snapshot AS graph,d.active_version_id AS active,d.state,d.id AS definition_id INTO wf
    FROM wf_definition_version v JOIN wf_definition d ON d.id=v.definition_id
    WHERE v.id=coalesce(CASE WHEN manager THEN body->>'workflowVersion' END,t.workflow_version_id)
      AND v.deleted_at IS NULL AND d.deleted_at IS NULL FOR SHARE OF d;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  SELECT jsonb_agg(jsonb_build_object('id',id,'snapshot',snapshot) ORDER BY id) INTO forms
    FROM wf_form_version WHERE id IN (SELECT n->>'form_version_id' FROM jsonb_array_elements(wf.graph->'nodes') n);
  node_key:=coalesce(j.node_key,body->>'nodeKey');
  IF NOT manager AND node_key IS NULL AND t.layout='structured_form' THEN
    SELECT a.node_id INTO node_key FROM wf_task a JOIN wf_instance i ON i.id=a.instance_id
      WHERE i.sample_id=ids[1] AND i.definition_version_id=t.workflow_version_id
      AND (a.node_id=t.target_node_key OR t.fields->'node_keys' ? a.node_id)
      AND a.deleted_at IS NULL AND a.status IN ('active','ready','needs_rework')
      AND (a.assignee_user_id=uid OR a.assignee_role_id=ANY(roles)) ORDER BY a.node_id DESC LIMIT 1;
  END IF;
  node_key:=coalesce(node_key,t.target_node_key);
  required:=CASE WHEN t.mode='batch_create' THEN 'sample:record:create'
    WHEN t.mode='batch_supplement' AND EXISTS(SELECT FROM jsonb_array_elements(wf.graph->'nodes') n
      WHERE n->>'node_key'=node_key AND n->'allowed_actions' ? 'supplement') THEN 'sample:record:supplement'
    ELSE 'sample:record:update' END;
  IF NOT manager AND (NOT EXISTS(SELECT FROM stage_sample_grants(uid,required)) OR
    (t.mode='batch_create' AND NOT EXISTS(SELECT FROM stage_sample_grants(uid,'workflow:node:submit'))))
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF NOT manager AND (t.mode<>'batch_create' OR purpose='receipt') THEN
    SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) INTO samples FROM (
      SELECT s.*,coalesce((SELECT a.node_id FROM wf_task a WHERE a.instance_id=i.id AND a.deleted_at IS NULL
        AND a.status IN ('active','ready','needs_rework') AND (a.assignee_user_id=uid OR a.assignee_role_id=ANY(roles))
        ORDER BY (a.node_id IN ('N6B_PRICING_BOM','N6C_QC_AUDIT')) DESC,a.created_at,a.id LIMIT 1),i.current_node_key) AS projection_node,
        u.name AS owner_name,u.phone_masked AS buyer_phone,d.head_user_id,
        jsonb_build_object('id',i.id,'state',i.state,'current_node_key',i.current_node_key,'status',i.status,'version',i.version) AS instance,
        (SELECT jsonb_agg(a ORDER BY a.id) FROM wf_task a WHERE a.instance_id=i.id AND a.deleted_at IS NULL
          AND a.status IN ('active','ready','needs_rework')) AS tasks,
        (SELECT jsonb_agg(jsonb_build_array(s.id,f.node_key,f.field_key,f.file_id) ORDER BY f.file_id)
          FROM wf_field_attachment f WHERE f.sample_id=s.id) AS attachments
      FROM biz_sample s JOIN wf_instance i ON i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL
        AND i.definition_version_id=t.workflow_version_id AND (purpose='receipt' OR i.status='active')
      LEFT JOIN sys_user u ON u.id=s.owner_id LEFT JOIN sys_dept d ON d.id=u.dept_id AND d.deleted_at IS NULL
      WHERE s.id=ANY(ids) AND stage_sample_visible(uid,s,perm) AND stage_sample_visible(uid,s,required)
        AND EXISTS(SELECT FROM wf_task a WHERE a.instance_id=i.id AND a.node_id=node_key AND a.deleted_at IS NULL
          AND (purpose='receipt' OR a.status IN ('active','ready','needs_rework')) AND (a.assignee_user_id=uid OR a.assignee_role_id=ANY(roles)))
    ) v;
  END IF;
  RETURN jsonb_build_object('t',t,'wf',wf,'forms',forms,'nodeKey',node_key,'roles',roles,'samples',coalesce(samples,'[]'),
    'job',j,'logs',rows_json,'blind',stage_sample_blind(uid),
    'source',(SELECT file_id FROM biz_excel_file WHERE template_id=t.id AND template_version<=t.version AND biz_excel_file.purpose='source' ORDER BY template_version DESC LIMIT 1),
    'head',(SELECT d.head_user_id FROM sys_user u JOIN sys_dept d ON d.id=u.dept_id AND d.deleted_at IS NULL WHERE u.id=uid),
    'staged',coalesce((SELECT jsonb_agg(jsonb_build_array(field_key,file_id) ORDER BY file_id) FROM biz_excel_staged_file
      WHERE actor_id=uid AND biz_excel_staged_file.node_key=coalesce(j.node_key,t.target_node_key) AND expires_at>now()),'[]'),
    'categories',coalesce((WITH RECURSIVE tree AS (SELECT id,ARRAY[name] AS path FROM biz_category WHERE parent_id IS NULL AND deleted_at IS NULL
      UNION ALL SELECT c.id,p.path||c.name FROM biz_category c JOIN tree p ON c.parent_id=p.id WHERE c.deleted_at IS NULL)
      SELECT jsonb_agg(jsonb_build_array(id,path) ORDER BY id) FROM tree),'[]'),
    'shelves',ARRAY(SELECT id FROM biz_shelf WHERE deleted_at IS NULL ORDER BY id),
    'users',ARRAY(SELECT id FROM sys_user WHERE status='active' AND deleted_at IS NULL ORDER BY id));
END $$;
REVOKE ALL ON FUNCTION excel_context_v1(text,jsonb) FROM PUBLIC;

CREATE FUNCTION excel_apply_v1(uid text,t biz_excel_template, nk text, r jsonb, p jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  sid text:=r->>'sampleId'; iid text; tid text; ty text; seq bigint; code_value text; prefix text; counter record;
  vals jsonb:=r->'payload'; cols jsonb:=p->'columns'; cat text:=cols->>'category_id';
  expected int:=(r->>'expectedVersion')::int; token text; f jsonb;
BEGIN
  IF t.mode='batch_create' THEN
    sid:='sample-'||gen_random_uuid(); iid:=gen_random_uuid(); tid:=gen_random_uuid(); ty:='type-'||gen_random_uuid();
    seq:=nextval('excel_sample_code'); code_value:='EX-'||lpad(seq::text,greatest(8,length(seq::text)),'0'); expected:=2;
    INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["state","types"]','',jsonb_build_object('kind','array','ids',jsonb_build_array(ty)))
      ON CONFLICT(path,entry) DO UPDATE SET body=jsonb_set(gateway_warehouse_fragment.body,'{ids}',(gateway_warehouse_fragment.body->'ids')||jsonb_build_array(ty)),version=gateway_warehouse_fragment.version+1;
    INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["state","types"]','/'||ty,
      jsonb_build_object('id',ty,'code','EX-T-'||seq,'name',coalesce(vals->>'name',code_value),'spec',coalesce(vals->>'product_parameters',vals->>'name',code_value),
      'category',p->'category','categoryId',cat,'ownerId',uid,'visibility','public','archived',false,'nextUnit',0));
    INSERT INTO biz_sample(id,code,name,status,owner_id,delivery_mode,warehouse_status,version,extra_data)
      VALUES(sid,code_value,'','onsite',uid,'onsite','onsite',2,jsonb_build_object('quantity',coalesce((vals->>'sample_quantity')::int,1),'category',p->'category',
        'typeId',ty,'submitterId',uid,'settled',false,'parcelId','','carrier','','trackingNo','','createdAt',now(),'updatedAt',now(),'receipt',null,'deleted',false));
    INSERT INTO wf_instance(id,sample_id,definition_version_id,configured_flow,status,state,current_node_key,version)
      VALUES(iid,sid,t.workflow_version_id,true,'active',p->'state',nk,2);
    INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status)
      VALUES(tid,iid,nk,p#>>'{start,0}',p#>>'{start,1}','active');
    FOR f IN SELECT value FROM jsonb_array_elements(p->'files') LOOP
      WITH claimed AS (DELETE FROM biz_excel_staged_file WHERE actor_id=uid AND node_key=nk AND field_key=f->>0 AND file_id=f->>1 AND expires_at>now() RETURNING *)
      INSERT INTO wf_field_attachment(file_id,sample_id,node_key,field_key,actor_id,byte_size)
        SELECT file_id,sid,node_key,field_key,uid,byte_size FROM claimed;
      IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    END LOOP;
  ELSE
    SELECT i.id,a.id INTO iid,tid FROM wf_instance i JOIN wf_task a ON a.instance_id=i.id
      WHERE i.sample_id=sid AND i.version=(p->>'instanceVersion')::int AND i.definition_version_id=t.workflow_version_id
        AND i.deleted_at IS NULL AND a.id=p->>'taskId' AND a.node_id=nk AND a.deleted_at IS NULL
        AND a.status IN ('active','ready','needs_rework') FOR UPDATE OF i,a;
    IF NOT FOUND THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  END IF;
  IF p ? 'taskStatus' THEN
    UPDATE wf_task SET status=p->>'taskStatus',version=version+1,updated_at=now() WHERE id=tid;
  END IF;
  UPDATE wf_task SET status='completed',version=version+1,updated_at=now()
    WHERE instance_id=iid AND node_id IN (SELECT jsonb_array_elements_text(p->'completed')) AND status IN ('active','ready','needs_rework');
  INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status)
    SELECT gen_random_uuid()::text,iid,a->>0,a->>1,a->>2,'active' FROM jsonb_array_elements(p->'tasks') a;
  UPDATE wf_instance SET state=p->'state',status=p->>'status',current_node_key=p->>'node',version=version+1,updated_at=now() WHERE id=iid;
  IF p ? 'intake' AND NOT EXISTS(SELECT FROM wf_sample_intake_number WHERE sample_id=sid) THEN
    SELECT body#>>'{}' INTO prefix FROM gateway_warehouse_fragment WHERE path='["state","numberPrefixes"]' AND entry='/sample';
    LOOP
      INSERT INTO wf_category_number(category_id,last_number) VALUES(p->>'intake',1) ON CONFLICT(category_id)
        DO UPDATE SET last_number=wf_category_number.last_number+1 RETURNING category_number,last_number INTO counter;
      code_value:=coalesce(prefix,'SY')||'-C'||lpad(counter.category_number::text,greatest(4,length(counter.category_number::text)),'0')
        ||'-'||lpad(counter.last_number::text,greatest(6,length(counter.last_number::text)),'0');
      EXIT WHEN NOT EXISTS(SELECT FROM biz_sample WHERE code=code_value AND id<>sid);
    END LOOP;
    INSERT INTO wf_sample_intake_number(sample_id,category_id,sequence_number,code) VALUES(sid,p->>'intake',counter.last_number,code_value);
    INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","sampleQrTokens"]','','{"kind":"map"}') ON CONFLICT DO NOTHING;
    INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","sampleQrTokens"]','/'||sid,to_jsonb(replace(gen_random_uuid()::text,'-','')))
      ON CONFLICT(path,entry) DO UPDATE SET body=gateway_warehouse_fragment.body RETURNING body#>>'{}' INTO token;
    UPDATE biz_sample SET code=code_value,extra_data=extra_data||jsonb_build_object('qr_code','SENCHE:SQ1:'||token) WHERE id=sid;
  END IF;
  UPDATE biz_sample SET status=p->>'stage',extra_data=extra_data||(p->'extra'),version=version+1,updated_at=now(),
    name=CASE WHEN cols ? 'name' THEN cols->>'name' ELSE name END,category_id=CASE WHEN cols ? 'category_id' THEN cat ELSE category_id END,
    supplier=CASE WHEN cols ? 'supplier' THEN cols->>'supplier' ELSE supplier END,brand=CASE WHEN cols ? 'brand' THEN cols->>'brand' ELSE brand END,
    delivery_mode=CASE WHEN cols ? 'delivery_mode' THEN cols->>'delivery_mode' ELSE delivery_mode END WHERE id=sid AND version=expected;
  IF NOT FOUND THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  INSERT INTO wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,action_type,source_client,sample_version)
    VALUES(gen_random_uuid()::text,tid,p->>'formId',uid,vals,p->'diffs',p->>'action','excel_import',expected+1);
  RETURN sid;
END $$;
REVOKE ALL ON FUNCTION excel_apply_v1(text,biz_excel_template,text,jsonb,jsonb) FROM PUBLIC;

ALTER FUNCTION stage_excel_v1(text,text,jsonb) RENAME TO excel_base_v1;
CREATE FUNCTION stage_excel_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  t biz_excel_template; j biz_excel_import_job; ctx jsonb; r jsonb; p jsonb; result jsonb;
  sid text; done int:=0; total int; job_key text:=input->>'jobId'; manager boolean;
BEGIN
  IF current_setting('senche.client_scope',true) IS DISTINCT FROM 'web' OR operation NOT LIKE 'excel.books.%' THEN
    IF operation='excel.history.list' THEN
      IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx') UNION ALL SELECT FROM stage_sample_grants(uid,'sample:export:xlsx')
        UNION ALL SELECT FROM stage_sample_grants(uid,'excel:template:download') UNION ALL SELECT FROM stage_sample_grants(uid,'workflow:def:manage'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      RETURN (SELECT coalesce(jsonb_agg(x),'[]') FROM (
        SELECT a.id,u.name AS actor,replace(a.action,'excel.books.','excel.') AS action,a.created_at,a.object_id,b.template_id,
          (b.receipt_file_id LIKE 'cloud://%' AND (b.template_id<>'buyer_basics_v1' OR b.template_snapshot ? 'blind')) AS "hasReceipt",
          a.detail->>'total' AS total,a.detail->>'failed' AS failed
        FROM sys_audit_log a JOIN sys_user u ON u.id=a.actor_id LEFT JOIN biz_excel_import_job b ON b.id=a.object_id AND b.actor_id=uid AND b.deleted_at IS NULL
        WHERE a.actor_id=uid AND a.deleted_at IS NULL AND a.action IN ('excel.previewImport','excel.commitImport','excel.ledger',
          'excel.exportTemplate','excel.books.preview','excel.books.commit') ORDER BY a.created_at DESC,a.id LIMIT 100) x);
    END IF;
    RETURN excel_base_v1(uid,operation,input);
  END IF;
  manager:=EXISTS(SELECT FROM stage_sample_grants(uid,'workflow:def:manage'));
  CASE operation
    WHEN 'excel.books.list' THEN
      IF NOT manager AND (coalesce((input->>'includeDisabled')::boolean,false) OR NOT EXISTS(
        SELECT FROM stage_sample_grants(uid,'sample:import:xlsx') UNION ALL SELECT FROM stage_sample_grants(uid,'sample:export:xlsx')
        UNION ALL SELECT FROM stage_sample_grants(uid,'excel:template:download'))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      RETURN (SELECT coalesce(jsonb_agg(doc ORDER BY template_code),'[]') FROM (
        SELECT b.template_code,to_jsonb(b)||jsonb_build_object('layout_type',b.layout,'workflow_name',d.name,
          'uploaded',EXISTS(SELECT FROM biz_excel_file WHERE template_id=b.id AND purpose='source'),
          'columns_json',(SELECT jsonb_agg(c||jsonb_build_object('type',f->>'type',
              'is_editable',(c->>'is_editable')::boolean AND NOT (b.mode='batch_update' AND n->'field_permissions'->>(c->>'field_key')='supplement_only')) ORDER BY (c->>'col_index')::int)
            FROM jsonb_array_elements(b.columns_json) c LEFT JOIN jsonb_array_elements(fv.snapshot->'fields') f ON c->>'field_key'=f->>'field_key')) doc
        FROM biz_excel_template b JOIN wf_definition_version v ON v.id=b.workflow_version_id JOIN wf_definition d ON d.id=v.definition_id
        CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n JOIN wf_form_version fv ON fv.id=n->>'form_version_id'
        WHERE n->>'node_key'=b.target_node_key AND b.deleted_at IS NULL AND (b.enabled OR (input->>'includeDisabled')::boolean)
        ORDER BY b.template_code LIMIT (input->>'limit')::int OFFSET (input->>'offset')::int) q);
    WHEN 'excel.books.get' THEN
      ctx:=excel_context_v1(uid,input);
      RETURN ctx||jsonb_build_object('stamp',md5(ctx::text));
    WHEN 'excel.books.save','excel.books.toggle' THEN
      IF NOT manager THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      SELECT * INTO t FROM biz_excel_template WHERE id=input->>'id' AND workflow_version_id IS NOT NULL AND deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND OR t.version IS DISTINCT FROM (input->>'expectedVersion')::int THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
      IF operation='excel.books.toggle' THEN
        UPDATE biz_excel_template SET enabled=(input->>'enabled')::boolean,version=version+1,updated_at=now() WHERE id=t.id RETURNING * INTO t;
      ELSE
        UPDATE biz_excel_template SET name=input->>'name',workflow_version_id=input->>'workflow_version_id',
          target_node_key=input->>'target_node_key',columns_json=input->'columns_json',version=version+1,updated_at=now()
          WHERE id=t.id RETURNING * INTO t;
        IF input ? 'source' THEN
          INSERT INTO biz_excel_file(id,actor_id,purpose,file_id,template_id,template_version,snapshot)
            VALUES(gen_random_uuid(),uid,'source',input->>'source',t.id,t.version,to_jsonb(t));
        END IF;
      END IF;
      RETURN jsonb_build_object('id',t.id,'version',t.version,'audit',jsonb_build_object('version',t.version,'name',t.name));
    WHEN 'excel.books.attachment' THEN
      ctx:=excel_context_v1(uid,jsonb_build_object('templateId',input->>'templateId','purpose','attachment'));
      IF input->>'stamp' IS DISTINCT FROM md5(ctx::text) THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
      INSERT INTO biz_excel_staged_file(file_id,actor_id,node_key,field_key,byte_size)
        VALUES(input->>'fileId',uid,ctx->>'nodeKey',input->>'fieldKey',(input->>'byteSize')::int)
        RETURNING jsonb_build_object('fileId',file_id,'expiresAt',expires_at) INTO result;
      RETURN result;
    WHEN 'excel.books.export' THEN
      IF input->>'purpose'='ledger' THEN
        IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:export:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      ELSIF input->>'templateId'='buyer_basics_v1' THEN
        IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      ELSIF input->>'stamp' IS DISTINCT FROM md5(excel_context_v1(uid,input->'context')::text) THEN RAISE EXCEPTION 'VERSION_CONFLICT';
      END IF;
      INSERT INTO biz_excel_file(id,actor_id,purpose,file_id,template_id,template_version)
        VALUES(gen_random_uuid(),uid,input->>'purpose',input->>'fileId',input->>'templateId',(input->>'version')::int);
      INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid(),uid,
        CASE WHEN input->>'purpose'='ledger' THEN 'excel.ledger' ELSE 'excel.exportTemplate' END,
        input->>'templateId',jsonb_build_object('total',input->'total','version',input->'version'));
      RETURN '{}';
    WHEN 'excel.books.ledger' THEN RETURN stage_excel_ledger_v1(uid,input);
    WHEN 'excel.books.download' THEN
      IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      SELECT * INTO j FROM biz_excel_import_job WHERE id=job_key AND actor_id=uid AND deleted_at IS NULL;
      IF NOT FOUND OR j.template_id<>'buyer_basics_v1' OR j.template_snapshot->'blind' IS DISTINCT FROM to_jsonb(stage_sample_blind(uid))
        OR EXISTS(SELECT FROM biz_excel_import_row_log l WHERE l.job_id=j.id AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=l.detail->>'sampleId' AND stage_sample_visible(uid,s,'sample:import:xlsx')))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      RETURN jsonb_build_object('fileId',j.receipt_file_id);
    WHEN 'excel.books.preview' THEN
      IF input->>'templateId'='buyer_basics_v1' THEN
        result:=stage_excel_preview_v1(uid,input->'preview');
        UPDATE biz_excel_import_job SET template_snapshot=jsonb_build_object('blind',stage_sample_blind(uid))
          WHERE id=job_key AND actor_id=uid AND template_snapshot='{}';
      ELSE
        ctx:=excel_context_v1(uid,input->'context');
        IF input->>'stamp' IS DISTINCT FROM md5(ctx::text) THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
        t:=jsonb_populate_record(t,ctx->'t');
        PERFORM pg_advisory_xact_lock(hashtextextended(job_key,0));
        SELECT * INTO j FROM biz_excel_import_job WHERE id=job_key AND actor_id=uid AND deleted_at IS NULL;
        IF FOUND THEN RETURN j.summary||jsonb_build_object('id',j.id,'jobId',j.id,'status',j.status,'existing',true); END IF;
        INSERT INTO biz_excel_import_job(id,template_id,actor_id,file_id,status,template_version,node_key,receipt_file_id,summary,template_snapshot)
          VALUES(job_key,t.id,uid,input->>'original','previewed',t.version,ctx->>'nodeKey',input->>'receipt',input->'summary',ctx->'t');
        INSERT INTO biz_excel_import_row_log(id,job_id,row_number,status,detail)
          SELECT job_key||'/'||(v->>'rowNumber'),job_key,(v->>'rowNumber')::int,v->>'status',v FROM jsonb_array_elements(input->'rows') v;
        result:=input->'summary'||jsonb_build_object('jobId',job_key,'status','previewed');
      END IF;
      INSERT INTO biz_excel_file(id,actor_id,purpose,file_id,job_id,template_id,template_version)
        SELECT job_key||'/'||kind,uid,kind,file,b.id,b.template_id,b.template_version
        FROM biz_excel_import_job b CROSS JOIN (VALUES('import',input->>'original'),('receipt',input->>'receipt')) f(kind,file)
        WHERE b.id=job_key AND b.actor_id=uid ON CONFLICT DO NOTHING;
      RETURN result||jsonb_build_object('id',job_key,'audit',result);
    WHEN 'excel.books.commit' THEN
      SELECT * INTO j FROM biz_excel_import_job WHERE id=job_key AND actor_id=uid AND deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND OR j.template_id='buyer_basics_v1' THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
      PERFORM FROM biz_sample WHERE id IN (SELECT detail->>'sampleId' FROM biz_excel_import_row_log WHERE job_id=j.id) ORDER BY id FOR UPDATE;
      ctx:=excel_context_v1(uid,jsonb_build_object('jobId',job_key,'purpose','commit'));
      IF j.status='committed' THEN RETURN j.summary||jsonb_build_object('jobId',job_key,'status','committed'); END IF;
      IF input->>'stamp' IS DISTINCT FROM md5(ctx::text) OR j.status<>'previewed' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
      t:=jsonb_populate_record(t,ctx->'t');
      total:=jsonb_array_length(ctx->'logs');
      FOR r IN SELECT value FROM jsonb_array_elements(ctx->'logs') LOOP
        p:=input->'plans'->(r->>'rowNumber');
        BEGIN
          IF r->'errors'<>'[]' OR p IS NULL OR p ? 'error' THEN RAISE EXCEPTION 'INVALID_ROWS'; END IF;
          sid:=excel_apply_v1(uid,t,j.node_key,r,p);
          r:=r||jsonb_build_object('status','committed','sampleId',sid);
          done:=done+1;
        EXCEPTION WHEN raise_exception OR integrity_constraint_violation OR data_exception THEN
          IF input->>'mode' IS DISTINCT FROM 'partial' THEN RAISE; END IF;
          IF r->'errors'='[]' THEN r:=r||jsonb_build_object('status','invalid','errors',jsonb_build_array(coalesce(p->>'error','ROW_INVALID'))); END IF;
        END;
        UPDATE biz_excel_import_row_log SET detail=r,status=r->>'status',version=version+1,updated_at=now()
          WHERE job_id=job_key AND row_number=(r->>'rowNumber')::int;
      END LOOP;
      result:=jsonb_build_object('total',total,'passed',done,'failed',total-done,'committed',done);
      UPDATE biz_excel_import_job SET status='committed',summary=result,version=version+1,updated_at=now() WHERE id=job_key;
      RETURN result||jsonb_build_object('id',job_key,'jobId',job_key,'status','committed','audit',result);
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
END $$;
REVOKE ALL ON FUNCTION stage_excel_v1(text,text,jsonb) FROM PUBLIC;
