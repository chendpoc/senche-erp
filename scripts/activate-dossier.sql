-- Run with psql -v ON_ERROR_STOP=1 during a write freeze, after a verified backup.
BEGIN;
SET LOCAL search_path=senche,pg_catalog,pg_temp;
SELECT pg_advisory_xact_lock(78401103);
SELECT pg_advisory_xact_lock(78401109);
LOCK TABLE biz_sample,biz_sample_unit,dossier_template,dossier_state,dossier_event,dossier_record,wf_instance,wf_task,wf_form_submission,wf_bound_submission,preparation_form
  IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE unresolved_dossiers ON COMMIT DROP AS
WITH instances AS (
  SELECT w.id,w.sample_id,w.configured_flow FROM wf_instance w
  JOIN biz_sample s ON s.id=w.sample_id WHERE s.deleted_at IS NULL AND w.deleted_at IS NULL
)
SELECT sample_id,'multiple_flows' AS reason FROM instances WHERE configured_flow
  GROUP BY sample_id HAVING count(*)>1
UNION
SELECT i.sample_id,'bound:'||b.form_version_id FROM instances i
  JOIN wf_task t ON t.instance_id=i.id JOIN wf_bound_submission b ON b.task_id=t.id
  WHERE b.values_json<>'{}' AND NOT coalesce((
    i.configured_flow AND t.node_id='N2_WAREHOUSE_IN'
    AND b.values_json-ARRAY['field_text','field_file']='{}'
    AND jsonb_typeof(b.values_json->'field_text')='string'
    AND jsonb_typeof(b.values_json->'field_file')='string'
    AND EXISTS(SELECT FROM biz_material_upload m WHERE m.sample_id=i.sample_id
      AND m.object_key=b.values_json->>'field_file' AND m.status='ready')
  ),false)
UNION
SELECT i.sample_id,'form:'||coalesce(b.form_version_id,'unknown') FROM instances i
  JOIN wf_task t ON t.instance_id=i.id JOIN wf_form_submission b ON b.task_id=t.id
  WHERE b.deleted_at IS NULL AND b.values_json<>'{}'
    AND (NOT i.configured_flow OR coalesce(b.form_version_id,'') NOT IN ('standard-sample-form/1','standard-sample-form/3','standard-sample-form/4'))
UNION
SELECT p.sample_id,'preparation:'||p.kind FROM preparation_form p JOIN biz_sample s ON s.id=p.sample_id
  WHERE s.deleted_at IS NULL AND p.kind='risk' AND btrim(p.content)<>'' AND s.extra_data?'custom_legacy_risk';

SELECT * FROM pg_temp.unresolved_dossiers ORDER BY sample_id,reason;
-- Freeze only during cutover. Compare row identities before permitting a pre-write revert.
CREATE TABLE dossier_cutover_checkpoint AS
 SELECT (SELECT max(revision) FROM dossier_template) AS base_template,
        (SELECT count(*) FROM sys_audit_log) AS audit_count,
        (SELECT jsonb_object_agg(id,xmin::text) FROM biz_sample) AS samples,
        (SELECT jsonb_object_agg(id,xmin::text) FROM biz_sample_unit) AS units;
REVOKE ALL ON dossier_cutover_checkpoint FROM PUBLIC,anon,authenticated,service_role;
DO $$
BEGIN
  IF (SELECT enabled FROM dossier_state) THEN RAISE EXCEPTION 'Dossier already active'; END IF;
  IF EXISTS(SELECT FROM pg_temp.unresolved_dossiers) THEN
    RAISE EXCEPTION 'Resolve legacy form mappings before activation';
  END IF;
  IF EXISTS(SELECT FROM dossier_record) THEN RAISE EXCEPTION 'Reconcile existing dossier records first'; END IF;
  -- Free text does not imply a risk assessment or a review outcome.
  IF EXISTS(SELECT FROM preparation_form p JOIN biz_sample s ON s.id=p.sample_id
      WHERE p.kind='risk' AND btrim(p.content)<>'' AND s.deleted_at IS NULL) THEN
    INSERT INTO dossier_template(revision,fields,grants)
      SELECT revision+1,fields||'[{"key":"custom_legacy_risk","group":"qualification","label":"历史风险记录","type":"text","required":false}]'::jsonb,grants
      FROM dossier_template ORDER BY revision DESC LIMIT 1;
  END IF;
  PERFORM dossier_seed();
  IF EXISTS(SELECT FROM biz_sample s WHERE s.deleted_at IS NULL
            AND NOT EXISTS(SELECT FROM dossier_record d WHERE d.sid=s.id)) THEN
    RAISE EXCEPTION 'Missing dossier';
  END IF;
END $$;
SELECT count(*) AS samples,count(d.sid) AS dossiers FROM biz_sample s LEFT JOIN dossier_record d ON s.id=d.sid WHERE s.deleted_at IS NULL;
UPDATE dossier_state SET enabled=true;
COMMIT;
