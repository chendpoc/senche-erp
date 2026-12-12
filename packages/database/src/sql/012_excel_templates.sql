ALTER TABLE biz_excel_template
  ADD COLUMN template_code text UNIQUE,
  ADD COLUMN workflow_version_id text REFERENCES wf_definition_version(id),
  ADD COLUMN target_node_key text,
  ADD COLUMN mode text CHECK(mode IN ('batch_create','batch_supplement','batch_update')),
  ADD COLUMN columns_json jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(columns_json)='array'),
  ADD COLUMN tamper_policy text NOT NULL DEFAULT 'reject_row' CHECK(tamper_policy IN ('reject_row','ignore_readonly')),
  ADD COLUMN layout text NOT NULL DEFAULT 'list_table' CHECK(layout IN ('list_table','structured_form')),
  ADD COLUMN source_sheet text,
  ADD COLUMN enabled boolean NOT NULL DEFAULT true;

WITH seeds(code,name,node,mode,layout,sheet,node_keys) AS (VALUES
 ('buyer_initial_list','买手提报','N1_SUBMIT','batch_create','list_table','买手&小心','[]'::jsonb),
 ('warehouse_inbound_list','收样入库与阶段补录','N2_WAREHOUSE_IN','batch_supplement','list_table','买手&小心',
 '["N6A_BUYER_DETAIL","N3_SAMPLE_AUDIT","N4_PRE_PRICING","N6C_QC_AUDIT","N6D_DESIGN","N6E_LOGISTICS","N7_EXEC_OFFICE"]'::jsonb),
 ('non_food_bom_form','非食品 BOM 报价与核价','N6A_BUYER_DETAIL','batch_update','structured_form','非食品BOM表','["N6B_PRICING_BOM"]'::jsonb),
 ('food_bom_form','食品 BOM 报价与核价','N6A_BUYER_DETAIL','batch_update','structured_form','食品BOM表','["N6B_PRICING_BOM"]'::jsonb)
), columns AS (
 SELECT s.code,f.data, f.ordinality, n.data->'field_permissions'->>(f.data->>'field_key') AS permission
 FROM seeds s JOIN wf_definition_version w ON w.id='standard-sample-v1/1'
 CROSS JOIN LATERAL jsonb_array_elements(w.snapshot->'nodes') n(data)
 JOIN wf_form_version v ON v.id=n.data->>'form_version_id'
 CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'fields') WITH ORDINALITY f(data,ordinality)
 WHERE n.data->>'node_key'=s.node AND (n.data->'field_permissions' ? (f.data->>'field_key') OR
 (s.mode<>'batch_create' AND f.data->>'field_key'='sample_code'))
 AND coalesce(n.data->'field_permissions'->>(f.data->>'field_key'),'readonly')<>'hidden'
), numbered AS (
 SELECT *,row_number() OVER(PARTITION BY code ORDER BY ordinality) AS idx FROM columns
)
INSERT INTO biz_excel_template(id,template_code,name,workflow_version_id,target_node_key,mode,layout,source_sheet,fields,columns_json)
SELECT code,code,name,'standard-sample-v1/1',node,mode,layout,sheet,jsonb_build_object('node_keys',node_keys),
(SELECT jsonb_agg(jsonb_build_object('col_index',idx,'column_key',data->>'excel_column_key','field_key',data->>'field_key',
 'header_label',data->>'label','is_key_column',data->>'field_key'='sample_code',
 'is_editable',coalesce(permission IN ('editable','supplement_only','fill_once') AND data->>'field_key' NOT IN ('sample_code','owner_id','stage_code'),false),
 'is_required',coalesce((data->'validation'->>'required')::boolean,false),'data_validation',coalesce(data->'validation','{}')) ORDER BY idx)
 FROM numbered c WHERE c.code=s.code)
FROM seeds s;
