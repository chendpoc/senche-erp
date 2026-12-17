SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER TABLE preparation_form ADD COLUMN form_version_id text REFERENCES wf_form_version,
  ADD COLUMN field_values jsonb CHECK(jsonb_typeof(field_values)='object');

-- These are ordinary form schemas. Administrators edit and publish subsequent versions
-- in the existing form designer. Keep the registered field and Excel identifiers.
WITH forms(kind,title,keys) AS (VALUES
 ('bom','准备阶段 · BOM 报价',ARRAY['buyer_bom_lines','buyer_bom_quote']),
 ('design','准备阶段 · 设计',ARRAY['design_spec','design_days']),
 ('risk','准备阶段 · 风控审核',ARRAY['supplier_risk_free','risk_reason'])
), specs AS (
 SELECT kind,title,jsonb_build_object('fields',jsonb_agg(
   (f-'conditional_rules')||jsonb_build_object('validation',coalesce(f->'validation','{}'::jsonb)-'required')
   ORDER BY k.ord)) AS snapshot
 FROM forms CROSS JOIN LATERAL unnest(keys) WITH ORDINALITY k(key,ord)
 JOIN wf_form_version v ON v.id='standard-sample-form/1'
 CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'fields') f
 WHERE f->>'field_key'=k.key GROUP BY kind,title
)
INSERT INTO wf_form_schema(id,name,draft) SELECT 'preparation-'||kind,title,snapshot FROM specs;
INSERT INTO wf_form_version(id,schema_id,number,snapshot)
 SELECT id||'/1',id,1,draft FROM wf_form_schema WHERE id IN ('preparation-bom','preparation-design','preparation-risk');
UPDATE wf_form_schema SET active_version_id=id||'/1',state='active'
 WHERE id IN ('preparation-bom','preparation-design','preparation-risk');

CREATE FUNCTION preparation_fields(snapshot jsonb,vals jsonb,editable boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT coalesce(jsonb_agg(f||jsonb_build_object('value',vals->(f->>'field_key'),
   'permission',CASE WHEN editable THEN 'editable' ELSE 'readonly' END,
   'required',coalesce((f->'validation'->>'required')::boolean,false)) ORDER BY ord),'[]')
 FROM jsonb_array_elements(snapshot->'fields') WITH ORDINALITY items(f,ord)
$$;

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_preparation_decisions;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE reply jsonb; defs jsonb; history jsonb; spec wf_form_version; vals jsonb:=input->'values';
 f jsonb; v jsonb; key text; rules jsonb; typ text;
BEGIN
 IF operation='inbound.preparation.list' THEN
   reply:=stage_inbound_preparation_decisions(uid,operation,input);
   SELECT coalesce(jsonb_agg(jsonb_build_object('kind',substr(s.id,13),'formVersionId',v.id,
     'fields',preparation_fields(v.snapshot,'{}',(reply->>'canEdit')::boolean)) ORDER BY s.id),'[]') INTO defs
   FROM wf_form_schema s JOIN wf_form_version v ON v.id=s.active_version_id
   WHERE s.id IN ('preparation-bom','preparation-design','preparation-risk') AND s.state='active' AND s.deleted_at IS NULL;
   -- Join only versions already admitted by the original record visibility projection.
   SELECT coalesce(jsonb_agg(CASE WHEN v.id IS NULL THEN row.data ELSE row.data||jsonb_build_object(
     'formVersionId',v.id,'values',p.field_values,'fields',preparation_fields(v.snapshot,p.field_values,false)) END
     ORDER BY row.ord),'[]') INTO history
   FROM jsonb_array_elements(reply->'forms') WITH ORDINALITY row(data,ord)
   JOIN preparation_form p ON p.sample_id=input->>'sampleId' AND p.kind=row.data->>'kind'
     AND p.revision=(row.data->>'revision')::integer
   LEFT JOIN wf_form_version v ON v.id=p.form_version_id;
   RETURN reply||jsonb_build_object('definitions',defs,'forms',history);
 END IF;
 IF operation<>'inbound.preparation.save' OR input->>'action' IS DISTINCT FROM 'submit' THEN
   RETURN stage_inbound_preparation_decisions(uid,operation,input);
 END IF;
 -- The existing operation locks the sample, authorizes the editor and checks revision.
 -- A failed validation rolls the transaction back, including the pending submission.
 reply:=stage_inbound_preparation_decisions(uid,operation,input||jsonb_build_object('content',''));
 SELECT v.* INTO spec FROM wf_form_schema s JOIN wf_form_version v ON v.id=s.active_version_id
 WHERE s.id='preparation-'||(input->>'kind') AND s.state='active' AND s.deleted_at IS NULL
 AND v.id=input->>'formVersionId' FOR SHARE OF s;
 IF spec.id IS NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
 IF jsonb_typeof(vals) IS DISTINCT FROM 'object' OR EXISTS(SELECT FROM jsonb_object_keys(vals) keys(k)
   WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(spec.snapshot->'fields') fld WHERE fld->>'field_key'=keys.k))
 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
 FOR f IN SELECT jsonb_array_elements(spec.snapshot->'fields') LOOP
   key:=f->>'field_key'; typ:=f->>'type'; rules:=f->'validation'; v:=vals->key;
   IF v IS NULL OR v IN ('null','""','[]') THEN
     IF coalesce((rules->>'required')::boolean,false) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
     CONTINUE;
   END IF;
   IF typ IN ('short_text','long_text','date','select') THEN
     IF jsonb_typeof(v)<>'string' OR (rules?'pattern' AND (v#>>'{}') !~ (rules->>'pattern'))
       OR (typ='select' AND NOT coalesce((rules->'options') @> jsonb_build_array(v),false)) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
     IF typ='date' AND ((v#>>'{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR to_char((v#>>'{}')::date,'YYYY-MM-DD')<>(v#>>'{}')) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
   ELSIF typ IN ('number','decimal') THEN
     IF jsonb_typeof(v)<>'number' OR (v#>>'{}')::numeric<(rules->>'min')::numeric
       OR (v#>>'{}')::numeric>(rules->>'max')::numeric THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
   ELSIF typ='multi_select' THEN
     IF jsonb_typeof(v)<>'array' OR NOT coalesce((rules->'options') @> v,false) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
   ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
   END IF;
 END LOOP;
 UPDATE preparation_form SET form_version_id=spec.id,field_values=vals
 WHERE sample_id=input->>'sampleId' AND kind=input->>'kind' AND revision=(SELECT max(p.revision) FROM preparation_form p
 WHERE p.sample_id=input->>'sampleId' AND p.kind=input->>'kind');
 RETURN reply;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
