SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Rename only the projected status. Keep the confirmation task and frozen flow identity.
DO $migration$
DECLARE original text:=pg_get_functiondef('stage_before_intake_progress(biz_sample,text)'::regprocedure);
  updated text;
BEGIN
  updated:=replace(original,
    $$WHEN i.current_node_key='N4_CONFIRM_MEETING' THEN '待确认上会'$$,
    $$WHEN i.current_node_key='N4_CONFIRM_MEETING' THEN '初筛通过'$$);
  IF updated=original THEN RAISE EXCEPTION 'Missing selection stage label'; END IF;
  EXECUTE updated;
END $migration$;
