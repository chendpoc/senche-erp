SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Consume a single reverse edge for each inserted sequential approval. The
-- predecessor of a joined group is its fork, so rejection reopens the group.
DO $migration$
DECLARE src text:=pg_get_functiondef('selection_check_publish()'::regprocedure);
BEGIN
  src:=replace(src,'source_key text;', 'source_key text; return_key text;');
  src:=replace(src,$$source_key:=original->>'from';$$,
    $$source_key:=original->>'from';
    return_key:=CASE WHEN source_key='SELECTED_JOIN' THEN 'SELECTED_FORK' ELSE source_key END;$$);
  src:=replace(src,$$NOT IN ('task','parallel_fork')$$,$$NOT IN ('task','approval','parallel_fork')$$);
  src:=replace(src,$$source_key:=child_key;$$,
    $$IF nodes->child_key->>'kind'='approval' THEN
          IF NOT EXISTS(SELECT FROM jsonb_array_elements(edges)
            WHERE value=jsonb_build_object('from',child_key,'to',return_key,'rework',true))
          THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
          SELECT jsonb_agg(value) INTO edges FROM jsonb_array_elements(edges)
            WHERE value<>jsonb_build_object('from',child_key,'to',return_key,'rework',true);
        END IF;
        return_key:=child_key;
        source_key:=child_key;$$);
  src:=replace(src,$$IF n->>'kind' IN ('end','parallel_fork','parallel_join') THEN CONTINUE; END IF;$$,
    $$IF n ? 'information_tab' AND (left(k,5)<>'node_' OR n->>'kind' NOT IN ('task','approval')
        OR coalesce(n->>'information_tab','') NOT IN ('basic','receipt','qualification','pricing','product','logistics','schedule','order','factory','quality'))
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF n->>'kind' IN ('end','parallel_fork','parallel_join') THEN CONTINUE; END IF;$$);
  src:=replace(src,$$n->'allowed_actions' IS DISTINCT FROM '["submit"]'::jsonb$$,
    $$CASE WHEN n->>'kind'='approval' THEN
          role_key<>'warehouse_manager' OR n->'allowed_actions' IS DISTINCT FROM '["approve","reject"]'::jsonb
        ELSE n->'allowed_actions' IS DISTINCT FROM '["submit"]'::jsonb END$$);
  IF position('return_key:=child_key' in src)=0 OR position('return_key:=CASE' in src)=0
    OR position('information_tab' in src)=0 OR position('["approve","reject"]' in src)=0
    OR position($$'task','approval','parallel_fork'$$ in src)=0
    THEN RAISE EXCEPTION 'Unexpected selection publication contract'; END IF;
  EXECUTE src;
END $migration$;
