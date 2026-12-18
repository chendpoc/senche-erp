SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- The template list already joins the frozen workflow, so expose its business names.
DO $migration$
DECLARE src text:=pg_get_functiondef('stage_excel_v1(text,text,jsonb)'::regprocedure);
BEGIN
  src:=replace(src,
    $$'workflow_name',d.name,$$,
    $$'workflow_name',d.name,'workflow_definition_id',d.id,'workflow_number',v.number,'target_node_name',n->>'title',
      'node_names',(SELECT jsonb_object_agg(x->>'node_key',x->>'title') FROM jsonb_array_elements(v.snapshot->'nodes') x),$$);
  src:=replace(src,
    $$'type',f->>'type',$$,
    $$'type',f->>'type','field_label',f->>'label',$$);
  IF position($$'target_node_name'$$ in src)=0 OR position($$'field_label'$$ in src)=0 THEN
    RAISE EXCEPTION 'Unexpected Excel template query';
  END IF;
  EXECUTE src;
END $migration$;
