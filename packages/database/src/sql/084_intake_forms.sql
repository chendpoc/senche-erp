SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER TABLE biz_sample ALTER COLUMN review_status SET DEFAULT 'pending';
UPDATE biz_sample SET review_status='pending' WHERE review_status='draft';
ALTER TABLE biz_receipt_batch ADD COLUMN form_version_id text REFERENCES wf_form_version,
  ADD COLUMN form_values jsonb NOT NULL DEFAULT '{}';
ALTER TABLE biz_receipt_inspection ADD COLUMN form_version_id text REFERENCES wf_form_version,
  ADD COLUMN form_values jsonb NOT NULL DEFAULT '{}';

-- Keep the existing topology checks. Only extend the editable keys.
DO $$
DECLARE src text:=pg_get_functiondef('selection_check_publish()'::regprocedure);
BEGIN
  src:=replace(src,$a$'layout','category_forms','form_version_id'$a$,
    $a$'layout','category_forms','form_version_id','form_bindings','receipt_form_version_id','inspection_form_version_id'$a$);
  src:=replace(src,$a$n ?| ARRAY['role_permissions','form_bindings']$a$,$a$n ? 'role_permissions'$a$);
  EXECUTE src;
END $$;

CREATE FUNCTION selection_check_forms() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE n jsonb; b jsonb; fid text; seen text[]; fields jsonb;
BEGIN
  FOR n IN SELECT value FROM jsonb_array_elements(NEW.snapshot->'nodes') LOOP
    IF n ?| ARRAY['receipt_form_version_id','inspection_form_version_id'] AND n->>'node_key'<>'N2_WAREHOUSE_IN'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    seen:=array_remove(ARRAY[n->>'form_version_id']||ARRAY(SELECT value FROM jsonb_each_text(n->'category_forms')),NULL);
    FOR b IN SELECT value FROM jsonb_array_elements(n->'form_bindings') LOOP
      IF n->>'node_key' IN ('N1_SUBMIT','N6B_PRICING_BOM','N6C_QC_AUDIT')
        OR coalesce(jsonb_array_length(n->'allowed_actions'),0)=0
        OR coalesce(b->>'role_id','') NOT IN ('internal_buyer','warehouse_manager')
        OR b->>'scope' IS DISTINCT FROM 'sample' OR nullif(btrim(b->>'title'),'') IS NULL
        OR jsonb_typeof(b->'required') IS DISTINCT FROM 'boolean'
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END LOOP;
    FOR fid IN SELECT value->>'form_version_id' FROM jsonb_array_elements(n->'form_bindings')
      UNION ALL SELECT value FROM jsonb_each_text(n) WHERE key IN ('receipt_form_version_id','inspection_form_version_id')
    LOOP
      SELECT v.snapshot->'fields' INTO fields FROM wf_form_version v JOIN wf_form_schema s ON s.id=v.schema_id
        WHERE v.id=fid AND s.state='active' AND s.deleted_at IS NULL AND v.deleted_at IS NULL FOR SHARE OF s,v;
      IF fid=ANY(seen) OR fields IS NULL OR jsonb_array_length(fields)=0 OR EXISTS(
        SELECT FROM jsonb_array_elements(fields) f WHERE f->>'storage_target' NOT LIKE 'extra:%'
          OR f ? 'computed' OR jsonb_array_length(f->'conditional_rules')>0
          OR (fid IN (n->>'receipt_form_version_id',n->>'inspection_form_version_id') AND
            (f->>'type' NOT IN ('short_text','long_text','date','number','decimal','select','multi_select')
             OR f#>>'{validation,pattern}' IS NOT NULL)))
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      seen:=array_append(seen,fid);
    END LOOP;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER selection_check_forms BEFORE INSERT ON wf_definition_version
  FOR EACH ROW WHEN (NEW.definition_id='standard-sample-v21') EXECUTE FUNCTION selection_check_forms();

CREATE FUNCTION stage_batch_form(sid text,slot text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT jsonb_build_object('id',v.id,'title',coalesce(v.snapshot->>'title',s.name),'fields',v.snapshot->'fields')
  FROM wf_instance i JOIN wf_definition_version d ON d.id=i.definition_version_id
    CROSS JOIN LATERAL jsonb_array_elements(d.snapshot->'nodes') n
    JOIN wf_form_version v ON v.id=n->>slot JOIN wf_form_schema s ON s.id=v.schema_id
  WHERE i.sample_id=sid AND i.configured_flow AND i.deleted_at IS NULL AND n->>'node_key'='N2_WAREHOUSE_IN'
$$;

CREATE FUNCTION check_batch_values(template jsonb,input jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE vals jsonb:=coalesce(input->'formValues','{}'); f jsonb; v jsonb; rule jsonb; t text; x text; num numeric;
BEGIN
  IF template->>'id' IS DISTINCT FROM input->>'formVersionId' OR jsonb_typeof(vals)<>'object'
    OR vals-ARRAY(SELECT value->>'field_key' FROM jsonb_array_elements(template->'fields'))<>'{}'
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  FOR f IN SELECT value FROM jsonb_array_elements(template->'fields') LOOP
    v:=vals->(f->>'field_key'); rule:=f->'validation'; t:=f->>'type'; x:=v#>>'{}';
    IF x IS NULL OR btrim(x)='' OR (t='multi_select' AND v='[]') THEN
      IF (rule->>'required')::boolean THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      CONTINUE;
    END IF;
    IF t IN ('number','decimal') THEN
      IF x !~ '^-?[0-9]+([.][0-9]+)?$' OR length(x)>64 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      num:=x::numeric;
      IF (t='number' AND trunc(num)<>num) OR num<(rule->>'min')::numeric OR num>(rule->>'max')::numeric THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ELSIF t='multi_select' THEN
      IF jsonb_typeof(v)<>'array' OR (rule->'options' @> v) IS NOT TRUE THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ELSIF jsonb_typeof(v)<>'string' OR length(x)>8192 OR (t='select' AND (rule->'options' ? x) IS NOT TRUE)
      OR (t='date' AND (x !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR x::date IS NULL))
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END LOOP;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;

CREATE FUNCTION stage_evidence_mime(files jsonb) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(object_key,mime),'{}') FROM biz_material_upload
  WHERE object_key IN (SELECT jsonb_array_elements_text(files)) AND status='ready'
$$;

CREATE OR REPLACE FUNCTION stage_receipt_history(batch_id text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('revision',revision,'outcome',outcome,'reason',reason,
    'recordedAt',recorded_at,'actorId',actor_id,'evidenceFiles',evidence_files,
    'evidenceMime',stage_evidence_mime(evidence_files),'formVersionId',form_version_id,'formValues',form_values) ORDER BY revision),'[]'::jsonb)
  FROM biz_receipt_inspection WHERE receipt_id=batch_id
$$;

-- Only enrich rows whose inspection history is visible to the current actor.
CREATE FUNCTION stage_batch_rows(items jsonb) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_agg((item-ARRAY['form_values','form_version_id','evidence_files','evidenceFiles']) ||
    CASE WHEN jsonb_typeof(item->'inspections')='array' THEN jsonb_build_object(
      'formVersionId',b.form_version_id,'formValues',b.form_values,'evidenceFiles',b.evidence_files,
      'evidenceMime',stage_evidence_mime(b.evidence_files))
    ELSE '{}'::jsonb END ORDER BY ord),'[]')
  FROM jsonb_array_elements(items) WITH ORDINALITY x(item,ord)
    JOIN biz_receipt_batch b ON b.id=item->>'id'
$$;

ALTER FUNCTION stage_sample_workspace_v1(text,jsonb) RENAME TO stage_workspace_before_batch_forms;
CREATE FUNCTION stage_sample_workspace_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb:=stage_workspace_before_batch_forms(uid,input);
BEGIN
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(result->'batches') b WHERE jsonb_typeof(b->'inspections')='array') THEN
    result:=jsonb_set(result,'{attachments}',coalesce((SELECT jsonb_agg(a ORDER BY ord)
      FROM jsonb_array_elements(result->'attachments') WITH ORDINALITY x(a,ord)
      WHERE a->>'kind' IS DISTINCT FROM 'receipt'),'[]'));
  END IF;
  RETURN jsonb_set(result,'{batches}',stage_batch_rows(result->'batches'));
END $$;

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_before_batch_forms;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; batch biz_receipt_batch; template jsonb; files jsonb:=coalesce(input->'evidenceFiles','[]');
BEGIN
  IF operation='inbound.submitReview' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF operation IN ('inbound.batches','inbound.unclaimed') THEN
    result:=stage_inbound_before_batch_forms(uid,operation,input);
    RETURN jsonb_set(result,'{rows}',stage_batch_rows(result->'rows'));
  END IF;
  IF operation NOT IN ('inbound.receipts','inbound.inspect','inbound.claim') THEN
    RETURN stage_inbound_before_batch_forms(uid,operation,input);
  END IF;
  -- Existing operation locks and authorizes the batch. Any failure below rolls back the entire command.
  result:=stage_inbound_before_batch_forms(uid,operation,CASE WHEN operation='inbound.inspect'
    THEN input-ARRAY['formVersionId','formValues','evidenceFiles'] ELSE input-ARRAY['formVersionId','formValues'] END);
  SELECT * INTO STRICT batch FROM biz_receipt_batch WHERE id=result->>'id';
  IF jsonb_typeof(files)<>'array' OR jsonb_array_length(files)>12 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements_text(files) x(k) WHERE NOT EXISTS(
    SELECT FROM biz_material_upload u WHERE u.object_key=x.k AND u.actor_id=uid AND u.status='ready'
      AND (u.sample_id IS NULL OR u.sample_id=batch.sample_id) AND u.mime IN
      ('image/jpeg','image/png','application/pdf','application/msword','application/vnd.ms-excel',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document')))
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  template:=stage_batch_form(batch.sample_id,CASE WHEN operation='inbound.inspect'
    THEN 'inspection_form_version_id' ELSE 'receipt_form_version_id' END);
  IF operation='inbound.inspect' AND input->>'outcome'='closed' AND NOT input ?| ARRAY['formVersionId','formValues']
    THEN template:=NULL; END IF;
  PERFORM check_batch_values(template,input);
  IF operation='inbound.inspect' THEN
    UPDATE biz_receipt_inspection SET evidence_files=files,form_version_id=template->>'id',
      form_values=coalesce(input->'formValues','{}') WHERE receipt_id=batch.id AND
      revision=(SELECT max(revision) FROM biz_receipt_inspection WHERE receipt_id=batch.id);
  ELSIF template IS NOT NULL THEN
    UPDATE biz_receipt_batch SET form_version_id=template->>'id',form_values=coalesce(input->'formValues','{}') WHERE id=batch.id;
  END IF;
  RETURN result-ARRAY['form_values','form_version_id'];
END $$;
REVOKE ALL ON FUNCTION selection_check_forms(),stage_batch_form(text,text),check_batch_values(jsonb,jsonb),
  stage_evidence_mime(jsonb),stage_batch_rows(jsonb),stage_inbound_v1(text,text,jsonb),stage_sample_workspace_v1(text,jsonb)
  FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION stage_inbound_missing(s biz_sample,c biz_category) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE missing text[]:='{}'; fields jsonb:=stage_sample_material(s.extra_data,false);
BEGIN
  IF c.id IS NULL THEN RETURN ARRAY['样品分类']; END IF;
  IF nullif(btrim(c.code_prefix),'') IS NULL THEN missing:=array_append(missing,'品类编码前缀'); END IF;
  IF (c.inbound_forms?'supplier' OR s.supplier_id IS NOT NULL)
    AND NOT EXISTS(SELECT FROM biz_supplier WHERE id=s.supplier_id AND deleted_at IS NULL AND risk_status<>'blacklisted')
    THEN missing:=array_append(missing,'有效供应商'); END IF;
  IF c.inbound_forms?'photo' AND NOT EXISTS(
    SELECT FROM biz_material_upload u WHERE u.status='ready' AND u.mime LIKE 'image/%'
      AND jsonb_typeof(fields->'productImages')='array' AND (fields->'productImages')?u.object_key)
    THEN missing:=array_append(missing,'产品图片'); END IF;
  IF c.inbound_forms?'credentials' AND NOT EXISTS(
    SELECT FROM biz_material_upload u WHERE u.status='ready'
      AND jsonb_typeof(fields->'qualifications')='array' AND (fields->'qualifications')?u.object_key)
    THEN missing:=array_append(missing,'资质附件'); END IF;
  RETURN missing;
END $$;

CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  result jsonb:=stage_before_intake_progress(s,uid);
  c biz_category; missing text[]; forms jsonb:='[]'; batches jsonb:='[]';
  item record; ready boolean:=true; hidden_required boolean:=false;
  editable boolean; receiving boolean; confirming boolean; label text;
  stage text:=result->>'selectionStage';
BEGIN
  IF s.archived_at IS NOT NULL OR s.deleted_at IS NOT NULL OR stage_sample_blind(uid,s.id)
    OR stage IN ('END_DECLINED','END_ELIMINATED')
    OR (stage IS NULL AND EXISTS(SELECT FROM wf_instance WHERE sample_id=s.id AND configured_flow AND deleted_at IS NULL))
    THEN RETURN result; END IF;
  editable:=stage_sample_visible(uid,s,'sample:record:update');
  receiving:=stage_sample_visible(uid,s,'inbound:receive');
  confirming:=stage_sample_visible(uid,s,'inbound:confirm');
  IF s.review_status='approved' AND NOT EXISTS(
    SELECT FROM biz_receipt_batch WHERE sample_id=s.id AND state IN ('pending','late')) THEN
    IF receiving OR confirming THEN
      result:=result||jsonb_strip_nulls(jsonb_build_object('receiptForm',stage_batch_form(s.id,'receipt_form_version_id'),
        'inspectionForm',stage_batch_form(s.id,'inspection_form_version_id')));
    END IF;
    RETURN result;
  END IF;
  SELECT * INTO c FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL;
  IF editable OR confirming THEN
    missing:=stage_inbound_missing(s,c);
    ready:=cardinality(missing)=0;
  END IF;

  -- Only the latest task of each pre-stock node belongs to this round.
  FOR item IN
    WITH nodes AS (
      SELECT n,t.id task_id FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
      JOIN LATERAL (SELECT id FROM wf_task WHERE instance_id=i.id AND node_id=n->>'node_key'
        AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1) t ON true
      WHERE i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL AND v.definition_id='standard-sample-v21'
        AND n->>'node_key' IN ('N1_SUBMIT','N2_WAREHOUSE_IN')
    )
    SELECT n->>'node_key' node,task_id,b->>'title' title,b->>'form_version_id' form_id,
      (b->>'required')::boolean required,
      EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND role_id=b->>'role_id' AND deleted_at IS NULL) visible,
      EXISTS(SELECT FROM wf_bound_submission f WHERE f.task_id=nodes.task_id AND f.form_version_id=b->>'form_version_id'
        AND f.action_type='submit') done
    FROM nodes CROSS JOIN LATERAL jsonb_array_elements(n->'form_bindings') b
    UNION ALL
    SELECT 'N2_WAREHOUSE_IN',task_id,coalesce(v.snapshot->>'title','入库表单'),NULL,true,true,
      EXISTS(SELECT FROM wf_form_submission f WHERE f.task_id=nodes.task_id AND f.form_version_id=v.id
        AND f.action_type='submit' AND f.deleted_at IS NULL)
    FROM nodes JOIN wf_form_version v ON v.id=coalesce(n->'category_forms'->>s.category_id,n->>'form_version_id')
    WHERE n->>'node_key'='N2_WAREHOUSE_IN' AND v.id<>'standard-sample-form/1' AND stage='N2_WAREHOUSE_IN'
  LOOP
    IF item.required AND NOT item.done THEN
      ready:=false;
      IF NOT item.visible THEN hidden_required:=true; END IF;
    END IF;
    IF item.visible THEN
      forms:=forms||jsonb_build_object('title',item.title,'required',item.required,'done',item.done,
        'nodeKey',item.node,'taskId',item.task_id,'formVersionId',item.form_id);
    END IF;
  END LOOP;
  IF receiving OR confirming THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'quantity',b.quantity,'outcome',coalesce(q.outcome,''))
      ORDER BY b.received_at DESC,b.id DESC),'[]') INTO batches
    FROM biz_receipt_batch b LEFT JOIN LATERAL (SELECT outcome FROM biz_receipt_inspection
      WHERE receipt_id=b.id ORDER BY revision DESC LIMIT 1) q ON true
    WHERE b.sample_id=s.id AND b.state IN ('pending','late');
  END IF;
  label:=CASE WHEN NOT ready THEN '待完善资料'
    WHEN NOT (receiving OR confirming) THEN '待入库审核'
    WHEN batches='[]' THEN '待收样'
    WHEN NOT batches @> '[{"outcome":"passed"}]' THEN
      CASE WHEN batches @> '[{"outcome":"failed"}]' THEN '质检不合格' ELSE '待质检' END
    WHEN s.review_status='pending' THEN '待入库审核' ELSE '待入库' END;
  IF stage='N2_WAREHOUSE_IN' THEN result:=result||jsonb_build_object('selectionLabel',label); END IF;
  RETURN result||jsonb_build_object('intake',jsonb_build_object('label',label,'forms',forms,
    'waitingForOthers',hidden_required,'missing',missing,'ready',ready,'batches',batches,
    'categoryRequired',missing IS NOT NULL AND (cardinality(missing)>0 OR jsonb_array_length(c.inbound_forms)>0),
    'edit',editable,'receive',receiving,'confirm',confirming AND
      (s.review_status='approved' OR (s.review_status='pending' AND stage_sample_visible(uid,s,'workflow:node:approve'))),
    'receiptForm',CASE WHEN receiving OR confirming THEN stage_batch_form(s.id,'receipt_form_version_id') END,
    'inspectionForm',CASE WHEN receiving OR confirming THEN stage_batch_form(s.id,'inspection_form_version_id') END));
END $$;

-- Inspection documents are private to users who can read the batch history.
CREATE FUNCTION stage_enable_form_downloads() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $migration$
DECLARE src text:=pg_get_functiondef('senche.stage_material_v1(text,text,text,text,jsonb,text,text)'::regprocedure);
  anchor text:='OR EXISTS(SELECT FROM biz_sample_attachment a JOIN biz_sample s ON s.id=a.sample_id';
BEGIN
  IF position('flow_attachment_visible(' in src)>0 THEN RETURN; END IF;
  IF position(anchor in src)=0 THEN RAISE EXCEPTION 'Unexpected download dispatcher'; END IF;
  src:=replace(src,anchor,$body$OR flow_attachment_visible(uid,upload.sample_id,upload.object_key)
          OR EXISTS(SELECT FROM biz_receipt_inspection q JOIN biz_receipt_batch b ON b.id=q.receipt_id
            JOIN biz_sample s ON s.id=b.sample_id WHERE q.evidence_files ? upload.object_key
              AND NOT stage_sample_blind(uid,s.id) AND stage_sample_visible(uid,s,'sample:list:view')
              AND (stage_sample_visible(uid,s,'inbound:receive') OR stage_sample_visible(uid,s,'inbound:confirm'))) $body$||anchor);
  EXECUTE replace(src,'WHERE a.file_id=upload.object_key', $body$WHERE a.file_id=upload.object_key
            AND (a.metadata->>'kind' IS DISTINCT FROM 'receipt' OR (NOT stage_sample_blind(uid,s.id)
              AND (stage_sample_visible(uid,s,'inbound:receive') OR stage_sample_visible(uid,s,'inbound:confirm'))))$body$);
END $migration$;

REVOKE ALL ON FUNCTION stage_enable_form_downloads() FROM PUBLIC,anon,authenticated;
SELECT stage_enable_form_downloads();
