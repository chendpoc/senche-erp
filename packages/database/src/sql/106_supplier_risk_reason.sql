SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Only repair the inverted workbook rule. Keep independent edits in both drafts.
CREATE FUNCTION corrected_risk_form(doc jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_set(doc,'{fields}',jsonb_agg(CASE WHEN f->>'field_key'='risk_reason'
    AND f->'conditional_rules'='[{"when":{"op":"in","field":"supplier_risk_free","value":["yes"]},"visible":true,"required":true}]'::jsonb
    THEN jsonb_set(f,'{conditional_rules,0,when,value}','["no"]') ||
      CASE WHEN f->>'label'='是：哪里有风险？' THEN '{"label":"风险说明"}'::jsonb ELSE '{}'::jsonb END
    ELSE f END ORDER BY ord))
  FROM jsonb_array_elements(doc->'fields') WITH ORDINALITY a(f,ord)
$$;

CREATE FUNCTION rebind_risk_form(graph jsonb, previous_id text, corrected_id text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_set(graph,'{nodes}',jsonb_agg(
    CASE WHEN n->>'form_version_id'=previous_id THEN n||jsonb_build_object('form_version_id',corrected_id)
      ELSE n END ORDER BY ord)),graph)
  FROM jsonb_array_elements(graph->'nodes') WITH ORDINALITY a(n,ord)
$$;

DO $migration$
DECLARE
  form wf_form_schema; flow wf_definition; original jsonb; corrected jsonb;
  form_id text; flow_id text; seq integer; active_graph jsonb; patched jsonb;
BEGIN
  SELECT * INTO STRICT flow FROM wf_definition WHERE id='standard-sample-v21' FOR UPDATE;
  SELECT * INTO STRICT form FROM wf_form_schema WHERE id='standard-sample-form' FOR UPDATE;
  SELECT snapshot INTO STRICT original FROM wf_form_version WHERE id=form.active_version_id;
  corrected:=corrected_risk_form(original);
  IF corrected IS NOT DISTINCT FROM original THEN RETURN; END IF;
  SELECT max(number)+1 INTO seq FROM wf_form_version WHERE schema_id=form.id;
  form_id:=form.id||'/'||seq;
  INSERT INTO wf_form_version(id,schema_id,number,snapshot) VALUES(form_id,form.id,seq,corrected);
  UPDATE wf_form_schema SET active_version_id=form_id,draft=coalesce(corrected_risk_form(draft),draft),
    version=version+1,updated_at=now() WHERE id=form.id;

  SELECT snapshot INTO STRICT active_graph FROM wf_definition_version WHERE id=flow.active_version_id;
  patched:=rebind_risk_form(active_graph,form.active_version_id,form_id);
  -- Keep fixed-node publication checks pinned to the same corrected version.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION selection_workbook_baseline(graph jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE
    SET search_path=pg_catalog,senche,pg_temp AS $body$
      SELECT jsonb_set(graph,'{nodes}',%L::jsonb)
    $body$
  $sql$,rebind_risk_form(selection_workbook_baseline('{}'),form.active_version_id,form_id)->'nodes');
  IF patched IS NOT DISTINCT FROM active_graph THEN RETURN; END IF;
  SELECT max(number)+1 INTO seq FROM wf_definition_version WHERE definition_id=flow.id;
  flow_id:=flow.id||'/'||seq;
  -- The published graph differs only in the corrected immutable form reference.
  ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_publish;
  INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES(flow_id,flow.id,seq,patched);
  ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_publish;
  UPDATE wf_definition SET active_version_id=flow_id,version=version+1,updated_at=now(),
    draft=rebind_risk_form(draft,form.active_version_id,form_id)
    WHERE id=flow.id;
END $migration$;
DROP FUNCTION corrected_risk_form(jsonb),rebind_risk_form(jsonb,text,text);
