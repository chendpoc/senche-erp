SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Seed from the immutable V1 catalog, never the operator's current draft.
WITH base AS (
  SELECT snapshot FROM wf_definition_version WHERE id='standard-sample-v1/1'
), nodes AS (
  SELECT n, n->>'node_key' AS k, ord
  FROM base, jsonb_array_elements(snapshot->'nodes') WITH ORDINALITY AS x(n,ord)
), revised AS (
  SELECT ord, (n - 'role_permissions') ||
    CASE WHEN n->>'kind' IN ('approval','task','decision') OR k='END_KEEP'
      THEN '{"assignee_policy":{"kind":"role","id":"warehouse_manager"}}'::jsonb ELSE '{}' END ||
    CASE k
      WHEN 'N1_SUBMIT' THEN '{"title":"买手建档"}'::jsonb
      WHEN 'N2_WAREHOUSE_IN' THEN '{"title":"收样入库贴码","allowed_actions":["submit"],"field_permissions":{"name":"readonly"}}'
      WHEN 'N3_SAMPLE_AUDIT' THEN '{"title":"资质审核"}'
      WHEN 'N4_PRE_PRICING' THEN '{"title":"核价初筛"}'
      WHEN 'N5_PRODUCT_MEETING' THEN '{"title":"产品会评审"}'
      WHEN 'SELECTED_FORK' THEN '{"title":"定品后专项填报"}'
      WHEN 'END_KEEP' THEN '{"kind":"decision","title":"留样池（挂起）","form_version_id":"standard-sample-form/1","field_permissions":{"product_decision":"editable"},"allowed_actions":["submit"]}'
      WHEN 'N6A_BUYER_DETAIL' THEN '{"title":"买手补充资料"}'
      WHEN 'N6B_PRICING_BOM' THEN '{"title":"正式核价"}'
      WHEN 'N6C_QC_AUDIT' THEN '{"title":"品控质检"}'
      WHEN 'N6D_DESIGN' THEN '{"title":"设计出图"}'
      WHEN 'N6E_LOGISTICS' THEN '{"title":"仓配确认"}'
      WHEN 'N7_EXEC_OFFICE' THEN '{"title":"总办排期","kind":"approval","allowed_actions":["submit","reject","update"]}'
      WHEN 'N8_CEO_APPROVE' THEN '{"title":"下单审批","allowed_actions":["approve","reject"]}'
      WHEN 'END_DECLINED' THEN '{"title":"未批准下单"}'
      WHEN 'END' THEN '{"title":"已批准下单"}'
      ELSE '{}' END AS item
  FROM nodes WHERE k NOT LIKE 'N9%' AND k <> 'N5_SELECTED_CONFIRM'
  UNION ALL SELECT 4.5,'{"node_key":"N4_CONFIRM_MEETING","stage_code":"N4_CONFIRM_MEETING","kind":"task","title":"确认上会","assignee_policy":{"kind":"role","id":"warehouse_manager"},"field_permissions":{},"form_version_id":"standard-sample-form/1","allowed_actions":["submit"]}'::jsonb
), edges AS (
  SELECT ord,e || CASE e->>'to'
    WHEN 'N5_PRODUCT_MEETING' THEN '{"to":"N4_CONFIRM_MEETING"}'::jsonb
    WHEN 'N5_SELECTED_CONFIRM' THEN '{"to":"SELECTED_FORK"}'
    WHEN 'N9_BULK_AND_OA' THEN '{"to":"END"}'
    ELSE '{}' END AS item
  FROM base, jsonb_array_elements(snapshot->'transitions') WITH ORDINALITY AS x(e,ord)
  WHERE e->>'from' NOT LIKE 'N9%' AND e->>'from'<>'N5_SELECTED_CONFIRM'
  UNION ALL SELECT 100,'{"from":"N4_CONFIRM_MEETING","to":"N5_PRODUCT_MEETING"}'::jsonb
  UNION ALL SELECT 101,'{"from":"END_KEEP","to":"SELECTED_FORK","when":{"field":"product_decision","op":"equals","value":"selected"}}'::jsonb
  UNION ALL SELECT 102,'{"from":"END_KEEP","to":"END_ELIMINATED","fallback":true}'::jsonb
  UNION ALL SELECT 103,'{"from":"N7_EXEC_OFFICE","to":"SELECTED_FORK","rework":true}'::jsonb
)
INSERT INTO wf_definition(id,name,draft)
SELECT 'standard-sample-v21','样品主流程', jsonb_build_object(
  'nodes',(SELECT jsonb_agg(item ORDER BY ord) FROM revised),
  'transitions',(SELECT jsonb_agg(item ORDER BY ord) FROM edges));

INSERT INTO wf_definition_version(id,definition_id,number,snapshot)
SELECT 'standard-sample-v21/1',id,1,draft FROM wf_definition WHERE id='standard-sample-v21';
UPDATE wf_definition SET state='active',active_version_id='standard-sample-v21/1' WHERE id='standard-sample-v21';
