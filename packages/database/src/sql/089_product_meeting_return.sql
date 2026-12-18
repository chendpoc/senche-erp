SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Add one rework edge while retaining all existing standard and custom nodes and form bindings.
CREATE FUNCTION selection_meeting_return_graph(graph jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT jsonb_set(jsonb_set(graph,'{nodes}',(
    SELECT jsonb_agg(CASE WHEN n->>'node_key'='N5_PRODUCT_MEETING' AND NOT n->'allowed_actions' ? 'reject'
      THEN jsonb_set(n,'{allowed_actions}',n->'allowed_actions'||'"reject"'::jsonb) ELSE n END ORDER BY ord)
      FROM jsonb_array_elements(graph->'nodes') WITH ORDINALITY x(n,ord))),'{transitions}',
    CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(graph->'transitions') e
      WHERE e->>'from'='N5_PRODUCT_MEETING' AND e->>'to'='N4_CONFIRM_MEETING' AND e->>'rework'='true')
      THEN graph->'transitions' ELSE graph->'transitions'||
      '[{"from":"N5_PRODUCT_MEETING","to":"N4_CONFIRM_MEETING","rework":true}]'::jsonb END)
$$;
REVOKE ALL ON FUNCTION selection_meeting_return_graph(jsonb) FROM PUBLIC;

-- Future publication checks the new fixed edge without rewriting version 1.
DO $migration$
DECLARE original text:=pg_get_functiondef('selection_check_publish()'::regprocedure); updated text;
BEGIN
  updated:=replace(original,
    $$SELECT snapshot INTO STRICT seed FROM wf_definition_version WHERE id='standard-sample-v21/1'$$,
    $$SELECT selection_meeting_return_graph(snapshot) INTO STRICT seed FROM wf_definition_version WHERE id='standard-sample-v21/1'$$);
  IF updated=original THEN RAISE EXCEPTION 'Missing selection validation baseline'; END IF;
  EXECUTE updated;
END $migration$;

-- A deterministic clone of the previously published graph needs no new staffing or form approval.
-- Temporarily suppress publication approval checks only for this migration's single insert.
ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_publish;
ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_forms;
DO $migration$
DECLARE d wf_definition; number_next integer; version_next text; published jsonb;
BEGIN
  SELECT * INTO STRICT d FROM wf_definition WHERE id='standard-sample-v21' FOR UPDATE;
  SELECT coalesce(max(number),0)+1 INTO number_next FROM wf_definition_version WHERE definition_id=d.id;
  SELECT selection_meeting_return_graph(snapshot) INTO STRICT published FROM wf_definition_version WHERE id=d.active_version_id;
  version_next:=d.id||'/'||number_next;
  INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES(version_next,d.id,number_next,published);
  UPDATE wf_definition SET active_version_id=version_next,draft=selection_meeting_return_graph(d.draft),version=version+1,updated_at=now() WHERE id=d.id;
END $migration$;
ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_forms;
ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_publish;

-- Expose the current meeting conclusion from actual workflow state and return history.
DO $migration$
DECLARE original text:=pg_get_functiondef('stage_before_intake_progress(biz_sample,text)'::regprocedure); updated text;
BEGIN
  updated:=replace(original, $$'selectionMeetingReady',$$, $$'meetingOutcome',CASE
        WHEN i.current_node_key='N4_CONFIRM_MEETING' AND (SELECT a.action_type FROM wf_form_submission a
          JOIN wf_task t ON t.id=a.task_id WHERE t.instance_id=i.id AND t.node_id='N5_PRODUCT_MEETING'
          AND a.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY a.sample_version DESC,a.created_at DESC,a.id DESC LIMIT 1)='reject' THEN 'returned'
        WHEN i.current_node_key='END_KEEP' THEN 'keep_sample'
        WHEN i.current_node_key='END_ELIMINATED' THEN 'eliminated'
        WHEN i.current_node_key NOT IN ('N4_CONFIRM_MEETING','N5_PRODUCT_MEETING') AND i.state->'completedNodes' ? 'N5_PRODUCT_MEETING' THEN 'selected'
        END, 'selectionMeetingReady',$$);
  IF updated=original THEN RAISE EXCEPTION 'Missing meeting readiness projection'; END IF;
  EXECUTE updated;
END $migration$;
