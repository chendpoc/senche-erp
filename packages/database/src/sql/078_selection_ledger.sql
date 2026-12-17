SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Preserve the authorized slice and ordering. The native preview hashes these same rows.
ALTER FUNCTION stage_excel_ledger_v1(text,jsonb) RENAME TO stage_excel_ledger_before_selection;
CREATE FUNCTION stage_excel_ledger_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; projected jsonb;
BEGIN
  result:=stage_excel_ledger_before_selection(uid,input);
  SELECT coalesce(jsonb_agg(
    CASE WHEN v.id IS NULL THEN r.item ELSE r.item || jsonb_build_object(
      'selectionLabel',stage_sample_projection(s,uid)->>'selectionLabel') END ORDER BY r.ord),'[]'::jsonb)
    INTO projected
    FROM jsonb_array_elements(result->'rows') WITH ORDINALITY AS r(item,ord)
    JOIN biz_sample s ON s.id=r.item->>'sampleId'
    LEFT JOIN wf_instance i ON i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL
    LEFT JOIN wf_definition_version v ON v.id=i.definition_version_id AND v.definition_id='standard-sample-v21';
  RETURN jsonb_set(result,'{rows}',projected);
END $$;
REVOKE ALL ON FUNCTION stage_excel_ledger_v1(text,jsonb) FROM PUBLIC;
