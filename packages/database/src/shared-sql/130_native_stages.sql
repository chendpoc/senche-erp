-- Keep the normal write/preview RPC and its idempotency and version checks unchanged.
CREATE FUNCTION public.senche_stage_view_v1(workspace text,access_hash text,client text,app_id text,
  sid text,stage_key text,history_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE reply jsonb; facts jsonb;
BEGIN
  reply:=public.senche_selection_v1(workspace,access_hash,client,app_id,sid,NULL,NULL,NULL,NULL);
  IF reply IS NULL THEN
    IF stage_key IS NOT NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN NULL;
  END IF;
  PERFORM set_config('senche.client_scope',client,true);
  facts:=stage_review_facts(reply#>>'{snapshot,actor,userId}',
    reply#>>'{snapshot,contexts,instances,0,id}',stage_key,history_page);
  IF facts IS NULL THEN RETURN reply; END IF;
  -- A concurrent action may have committed between the two reads.
  IF NOT EXISTS (SELECT FROM biz_sample s JOIN wf_instance i ON i.sample_id=s.id
    WHERE s.id=sid AND i.id=reply#>>'{snapshot,contexts,instances,0,id}' AND i.deleted_at IS NULL
      AND s.version=(reply#>>'{snapshot,contexts,samples,0,version}')::integer
      AND i.version=(reply#>>'{snapshot,contexts,instances,0,version}')::integer)
    THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  IF stage_key IS NOT NULL THEN reply:=jsonb_set(reply,'{snapshot,history}','[]'); END IF;
  RETURN jsonb_set(reply,'{snapshot,review}',facts);
END $$;
REVOKE ALL ON FUNCTION public.senche_stage_view_v1(text,text,text,text,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_stage_view_v1(text,text,text,text,text,text,integer) TO service_role;
