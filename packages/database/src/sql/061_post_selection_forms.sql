SET LOCAL search_path=senche,pg_catalog,pg_temp;

DO $$
DECLARE
  spec record;
  fields jsonb;
  graph jsonb;
  original jsonb;
BEGIN
  SELECT snapshot INTO original FROM wf_definition_version WHERE id='standard-sample-v1/1';
  graph := original;
  FOR spec IN SELECT * FROM (VALUES
    ('design_spec_sheet','设计资料','N6D_DESIGN','product_design','[["design_drawing_file","设计图"],["design_material","材质"],["design_dimensions","尺寸"],["design_package_weight","包材重量"],["design_drawing_plan","出图计划"],["design_sample_plan","打样计划"]]'::jsonb),
    ('logistics_spec_sheet','仓配资料','N6E_LOGISTICS','logistics','[["logistics_weight","仓配重量"],["logistics_destination","目的仓或直发"],["logistics_fees","物流费用"]]'::jsonb),
    ('office_schedule_sheet','总办排期','N7_EXEC_OFFICE','executive_office','[["office_order_quantity","订单量"],["office_first_batch_quantity","首批量"],["office_schedule","排期"],["office_live_time","直播时间"]]'::jsonb)
  ) AS catalog(id,title,node_key,role_id,columns) LOOP
    SELECT jsonb_agg(jsonb_build_object('field_key',f->>0,'label',f->>1,'type',CASE WHEN f->>0='design_drawing_file' THEN 'file' ELSE 'short_text' END,
      'storage_target','extra:'||(f->>0),'excel_column_key',f->>0) ORDER BY ord)
      INTO fields FROM jsonb_array_elements(spec.columns) WITH ORDINALITY AS items(f,ord);
    INSERT INTO wf_form_schema(id,name,draft) VALUES(spec.id,spec.title,jsonb_build_object('fields',fields));
    INSERT INTO wf_form_version(id,schema_id,number,snapshot) VALUES(spec.id||'/1',spec.id,1,jsonb_build_object('fields',fields));
    UPDATE wf_form_schema SET state='active',active_version_id=spec.id||'/1' WHERE id=spec.id;
    INSERT INTO wf_field_registry(field_key,storage_target,excel_column_key,type)
      SELECT f->>'field_key',f->>'storage_target',f->>'excel_column_key',f->>'type' FROM jsonb_array_elements(fields) f;
    graph := jsonb_set(graph,'{nodes}',(SELECT jsonb_agg(CASE WHEN n->>'node_key'=spec.node_key
      THEN n||jsonb_build_object('form_bindings',jsonb_build_array(jsonb_build_object('form_version_id',spec.id||'/1',
        'title',spec.title,'role_id',spec.role_id,'scope','sample','required',false))) ELSE n END ORDER BY ord)
      FROM jsonb_array_elements(graph->'nodes') WITH ORDINALITY AS nodes(n,ord)));
  END LOOP;
  -- The active version is pinned by Excel templates and in-flight instances.
  UPDATE wf_definition SET draft=graph,version=version+1,updated_at=now()
    WHERE id='standard-sample-v1' AND active_version_id='standard-sample-v1/1' AND draft=original AND state='active';
END $$;
