SET LOCAL search_path=senche,pg_catalog,pg_temp;

DO $$
DECLARE
  spec record;
  fields jsonb;
  graph jsonb;
  original jsonb;
  next_version integer;
  next_id text;
BEGIN
  SELECT snapshot INTO original FROM wf_definition_version WHERE id='standard-sample-v1/1';
  graph := original;
  FOR spec IN SELECT * FROM (VALUES
    ('design_spec_sheet','设计资料','N6D_DESIGN','product_design','[["design_material","材质"],["design_dimensions","尺寸"],["design_package_weight","包材重量"],["design_drawing_plan","出图计划"],["design_sample_plan","打样计划"]]'::jsonb),
    ('logistics_spec_sheet','仓配资料','N6E_LOGISTICS','logistics','[["logistics_weight","仓配重量"],["logistics_destination","目的仓或直发"],["logistics_fees","物流费用"]]'::jsonb),
    ('office_schedule_sheet','总办排期','N7_EXEC_OFFICE','executive_office','[["office_order_quantity","订单量"],["office_first_batch_quantity","首批量"],["office_schedule","排期"],["office_live_time","直播时间"]]'::jsonb)
  ) AS catalog(id,title,node_key,role_id,columns) LOOP
    SELECT jsonb_agg(jsonb_build_object('field_key',f->>0,'label',f->>1,'type','short_text',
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
  -- Preserve customized active definitions and unpublished drafts.
  IF EXISTS (SELECT FROM wf_definition WHERE id='standard-sample-v1' AND active_version_id='standard-sample-v1/1' AND state='active') THEN
    SELECT max(number)+1 INTO next_version FROM wf_definition_version WHERE definition_id='standard-sample-v1';
    next_id := 'standard-sample-v1/'||next_version;
    INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES(next_id,'standard-sample-v1',next_version,graph);
    UPDATE wf_definition SET active_version_id=next_id,draft=CASE WHEN draft=original THEN graph ELSE draft END,
      version=version+1,updated_at=now() WHERE id='standard-sample-v1';
  END IF;
END $$;
