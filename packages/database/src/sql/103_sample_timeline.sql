SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Work only on the timeline already projected for this reader. A masked event
-- has an object instead of an array of diffs and must never be enriched.
CREATE OR REPLACE FUNCTION stage_sample_workspace_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb:=stage_workspace_before_batch_forms(uid,input); timeline jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(result->'batches') b WHERE jsonb_typeof(b->'inspections')='array') THEN
    result:=jsonb_set(result,'{attachments}',coalesce((SELECT jsonb_agg(a ORDER BY ord)
      FROM jsonb_array_elements(result->'attachments') WITH ORDINALITY x(a,ord)
      WHERE a->>'kind' IS DISTINCT FROM 'receipt'),'[]'));
  END IF;
  IF result->>'blind'='false' THEN
    WITH events AS (
      SELECT e.item,e.ord,s.form_version_id,
        CASE WHEN e.item->>'nodeKey'='N8_CEO_APPROVE' AND e.item->>'action'='workflow.approve'
          THEN s.values_json->>'order_decision' END AS decision
      FROM jsonb_array_elements(result->'timeline') WITH ORDINALITY e(item,ord)
      LEFT JOIN wf_form_submission s ON e.item->>'id' LIKE 'flow:%'
        AND s.id=substr(e.item->>'id',6) AND jsonb_typeof(e.item->'detail')='array' AND s.deleted_at IS NULL
    ), labels AS (
      SELECT v.id,jsonb_object_agg(f->>'field_key',jsonb_build_object('label',f->>'label','type',f->>'type')) AS fields
      FROM (SELECT DISTINCT form_version_id FROM events WHERE form_version_id IS NOT NULL) used
      JOIN wf_form_version v ON v.id=used.form_version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'fields') f
      WHERE f->>'field_key' IS NOT NULL GROUP BY v.id
    )
    SELECT coalesce(jsonb_agg(
      (CASE WHEN l.id IS NULL THEN e.item ELSE jsonb_set(e.item,'{detail}',coalesce((
        SELECT jsonb_agg(d.diff || coalesce(l.fields->(d.diff->>'field_key'),'{}') ORDER BY d.ord)
        FROM jsonb_array_elements(e.item->'detail') WITH ORDINALITY d(diff,ord)
      ),'[]')) END) ||
      CASE WHEN decision IN ('decline','order') THEN jsonb_build_object('orderDecision',decision) ELSE '{}' END
      ORDER BY e.ord),'[]') INTO timeline FROM events e LEFT JOIN labels l ON l.id=e.form_version_id;
    result:=jsonb_set(result,'{timeline}',timeline);
  END IF;
  RETURN jsonb_set(result,'{batches}',stage_batch_rows(result->'batches'));
END $$;
REVOKE ALL ON FUNCTION stage_sample_workspace_v1(text,jsonb) FROM PUBLIC;
