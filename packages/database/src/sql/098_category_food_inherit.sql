-- Child categories follow their parent's food attribute. New categories created without
-- an explicit food flag (for example from the mini program) inherit it from the parent.
SET LOCAL search_path=senche,pg_catalog,pg_temp;
DO $migration$
DECLARE src text;
BEGIN
  src:=pg_get_functiondef('senche.stage_master_v1(text,text,jsonb)'::regprocedure);
  IF position('coalesce((input->>''isFood'')::boolean,false)' in src)>0 THEN
    src:=replace(src,'coalesce((input->>''isFood'')::boolean,false)',
      'CASE WHEN nullif(parent,'''') IS NOT NULL THEN (SELECT is_food FROM biz_category WHERE id=parent) ELSE coalesce((input->>''isFood'')::boolean,false) END');
  END IF;
  IF position('is_food=CASE WHEN input?''isFood'' THEN (input->>''isFood'')::boolean ELSE is_food END' in src)>0 THEN
    src:=replace(src,'is_food=CASE WHEN input?''isFood'' THEN (input->>''isFood'')::boolean ELSE is_food END',
      'is_food=CASE WHEN coalesce(CASE WHEN input?''parentId'' THEN parent ELSE current_row->>''parentId'' END,'''')<>'''' THEN (SELECT is_food FROM biz_category WHERE id=coalesce(CASE WHEN input?''parentId'' THEN parent ELSE current_row->>''parentId'' END)) WHEN input?''isFood'' THEN (input->>''isFood'')::boolean ELSE is_food END');
  END IF;
  IF position('inherited parent food' in src)=0 AND position('(SELECT is_food FROM biz_category WHERE id=parent)' in src)>0 THEN
    src:=replace(src,'CASE WHEN nullif(parent,'''') IS NOT NULL THEN (SELECT is_food FROM biz_category WHERE id=parent) ELSE coalesce((input->>''isFood'')::boolean,false) END',
      'coalesce(CASE WHEN nullif(parent,'''') IS NOT NULL THEN (SELECT is_food FROM biz_category WHERE id=parent) END,coalesce((input->>''isFood'')::boolean,false)) /* inherited parent food */');
  END IF;
  IF position('inherited parent food' in src)=0 OR position('(SELECT is_food FROM biz_category WHERE id=coalesce(' in src)=0 THEN
    RAISE EXCEPTION 'Unexpected master category function definition';
  END IF;
  EXECUTE src;
END $migration$;
