SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- A decision belongs to one meeting. It must never replace a dossier decision implicitly.
CREATE TABLE product_meeting (
  workspace_id text NOT NULL, id text NOT NULL DEFAULT gen_random_uuid()::text,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
  scheduled_at timestamp NOT NULL, owner_id text NOT NULL REFERENCES sys_user(id),
  note text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'preparing'
    CHECK (status IN ('preparing','in_progress','finished','cancelled')),
  version integer NOT NULL DEFAULT 1, started_at timestamptz, finished_at timestamptz,
  PRIMARY KEY(workspace_id,id)
);
CREATE INDEX product_meeting_schedule ON product_meeting(workspace_id,scheduled_at DESC,id);
CREATE TABLE product_meeting_item (
  workspace_id text NOT NULL, meeting_id text NOT NULL, sample_id text NOT NULL REFERENCES biz_sample(id),
  position integer NOT NULL, decision text CHECK (decision IN ('selected','keep_sample','eliminated')),
  note text NOT NULL DEFAULT '', reviewer_id text REFERENCES sys_user(id), reviewed_at timestamptz,
  review_version integer, PRIMARY KEY(workspace_id,meeting_id,sample_id),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES product_meeting(workspace_id,id),
  UNIQUE(workspace_id,meeting_id,position) DEFERRABLE INITIALLY DEFERRED
);
REVOKE ALL ON product_meeting,product_meeting_item FROM PUBLIC;

CREATE FUNCTION meeting_actor(ws text,uid text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
  SELECT EXISTS(SELECT FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id
    JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    WHERE u.id=uid AND u.status='active' AND u.deleted_at IS NULL AND ur.deleted_at IS NULL
      AND r.id IN ('super_admin','warehouse_manager'))
    AND EXISTS(SELECT FROM stage_sample_grants(uid,'sample:presentation:view'))
    AND NOT stage_sample_blind(uid) AND nullif(ws,'') IS NOT NULL
$$;

CREATE FUNCTION meeting_summary(m product_meeting) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
 SELECT jsonb_build_object('id',m.id,'name',m.name,'ownerId',m.owner_id,
    'ownerName',(SELECT name FROM sys_user WHERE id=m.owner_id),'note',m.note,'version',m.version,
    'scheduledAt',to_char(m.scheduled_at,'YYYY-MM-DD HH24:MI'),'status',m.status,
    'startedAt',m.started_at,'finishedAt',m.finished_at,'totalCount',count(*),'reviewedCount',count(decision))
 FROM product_meeting_item WHERE workspace_id=m.workspace_id AND meeting_id=m.id
$$;

CREATE FUNCTION meeting_run(ws text,uid text,op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE
  m product_meeting; mid text:=p->>'id'; sid text:=p->>'sampleId'; ids text[]; n integer;
  pg integer:=coalesce((p->>'page')::int,1); sz integer:=coalesce((p->>'pageSize')::int,20);
  q text:=lower(coalesce(p->>'search',p->>'keyword','')); v integer; rows_json jsonb;
  schedule timestamp; title text:=btrim(p->>'name'); owner_key text:=p->>'ownerId';
BEGIN
  IF NOT meeting_actor(ws,uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF pg NOT BETWEEN 1 AND 100000 OR sz NOT BETWEEN 1 AND 100 OR length(q)>200
     OR length(coalesce(p->>'note',''))>2000 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF op='meetings.owners.list' THEN
    RETURN jsonb_build_object('rows',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.name)
      ORDER BY u.name,u.id),'[]') FROM sys_user u WHERE u.status='active' AND u.deleted_at IS NULL
      AND meeting_actor(ws,u.id)));
  END IF;
  IF op='meetings.list' THEN
    WITH matches AS MATERIALIZED (
      SELECT t AS entry FROM product_meeting t WHERE t.workspace_id=ws AND t.status<>'cancelled'
        AND (nullif(p->>'status','') IS NULL OR t.status=p->>'status') AND position(q in lower(t.name))>0
    ), items AS (SELECT entry FROM matches ORDER BY (entry).scheduled_at DESC,(entry).id LIMIT sz OFFSET (pg-1)*sz)
    SELECT (SELECT count(*) FROM matches),
      coalesce(jsonb_agg(meeting_summary(entry) ORDER BY (entry).scheduled_at DESC,(entry).id),'[]')
      INTO n,rows_json FROM items;
    RETURN jsonb_build_object('rows',rows_json,'total',n,'page',pg,'pageSize',sz,'hasMore',n>pg*sz);
  END IF;
  IF op IN ('meetings.create','meetings.update') THEN
    IF coalesce(length(title),0) NOT BETWEEN 1 AND 50 OR coalesce(p->>'scheduledAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$'
       OR NOT meeting_actor(ws,owner_key) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    schedule:=(p->>'scheduledAt')::timestamp;
    IF to_char(schedule,'YYYY-MM-DD HH24:MI')<>p->>'scheduledAt' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  IF op='meetings.create' THEN
    INSERT INTO product_meeting(workspace_id,name,scheduled_at,owner_id,note)
      VALUES(ws,title,schedule,owner_key,coalesce(p->>'note','')) RETURNING * INTO m;
    RETURN meeting_summary(m);
  END IF;
  IF op IN ('meetings.get','meetings.candidates.list') THEN
    SELECT * INTO m FROM product_meeting WHERE workspace_id=ws AND id=mid AND status<>'cancelled' FOR SHARE;
  ELSE
    SELECT * INTO m FROM product_meeting WHERE workspace_id=ws AND id=mid AND status<>'cancelled' FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF op='meetings.candidates.list' THEN
    IF m.status<>'preparing' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
    WITH choices AS (
      SELECT s.id,s.name,s.code,s.extra_data#>>'{product_images,0}' cover,c.name category,s.updated_at
      FROM biz_sample s LEFT JOIN biz_category c ON c.id=s.category_id
      WHERE s.deleted_at IS NULL AND s.archived_at IS NULL AND stage_sample_visible(uid,s,'sample:presentation:view')
        AND stage_sample_visible(uid,s,'sample:list:view') AND NOT stage_sample_blind(uid,s.id)
        AND position(q in lower(concat_ws(' ',s.name,s.code,s.product_code)))>0
      ORDER BY s.updated_at DESC,s.id LIMIT sz+1 OFFSET (pg-1)*sz
    ) SELECT coalesce(jsonb_agg(jsonb_build_object('sampleId',a.id,'name',a.name,'code',a.code,
      'categoryName',coalesce(a.category,''),'cover',a.cover,'eligibility','eligible','added',i.sample_id IS NOT NULL)
      ORDER BY a.updated_at DESC,a.id),'[]') INTO rows_json
      FROM choices a LEFT JOIN product_meeting_item i ON i.workspace_id=ws AND i.meeting_id=mid AND i.sample_id=a.id;
    RETURN jsonb_build_object('rows',CASE WHEN jsonb_array_length(rows_json)>sz THEN rows_json-sz ELSE rows_json END,'hasMore',jsonb_array_length(rows_json)>sz);
  END IF;
  IF op='meetings.get' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('sampleId',s.id,'name',s.name,'code',s.code,
      'categoryName',coalesce(c.name,''),'sortOrder',i.position,'cover',s.extra_data#>>'{product_images,0}',
      'spec',s.extra_data->>'spec','sellingPoints',s.extra_data->>'sellingPoints',
      'decision',i.decision,'note',i.note,'reviewVersion',i.review_version,'reviewerName',u.name,'reviewedAt',i.reviewed_at,
      'supplierRiskStatus',f.risk_status,'supplierReviewStatus',f.review_status) ORDER BY i.position),'[]') INTO rows_json
      FROM product_meeting_item i JOIN biz_sample s ON s.id=i.sample_id
      LEFT JOIN biz_category c ON c.id=s.category_id LEFT JOIN sys_user u ON u.id=i.reviewer_id
      LEFT JOIN biz_supplier f ON f.id=s.supplier_id AND f.deleted_at IS NULL AND EXISTS(SELECT FROM stage_sample_grants(uid,'warehouse:supplier:manage'))
      WHERE i.workspace_id=ws AND i.meeting_id=mid AND s.deleted_at IS NULL
        AND stage_sample_visible(uid,s,'sample:presentation:view') AND stage_sample_visible(uid,s,'sample:list:view')
        AND NOT stage_sample_blind(uid,s.id);
    IF jsonb_array_length(rows_json)<>(meeting_summary(m)->>'totalCount')::int THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN meeting_summary(m)||jsonb_build_object('rows',rows_json);
  END IF;
  IF (p->>'version')::integer IS DISTINCT FROM m.version THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  IF op IN ('meetings.review','meetings.finish') THEN
    IF m.status<>'in_progress' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  ELSIF m.status<>'preparing' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  IF op='meetings.update' THEN
    UPDATE product_meeting SET name=title,scheduled_at=schedule,owner_id=owner_key,note=coalesce(p->>'note','')
      WHERE workspace_id=ws AND id=mid;
  ELSIF op='meetings.cancel' THEN
    UPDATE product_meeting SET status='cancelled' WHERE workspace_id=ws AND id=mid;
  ELSIF op IN ('meetings.add','meetings.reorder') THEN
    IF jsonb_typeof(p->'sampleIds') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ids:=ARRAY(SELECT jsonb_array_elements_text(p->'sampleIds'));
    IF cardinality(ids) NOT BETWEEN 1 AND 500 OR cardinality(ids)<>(SELECT count(DISTINCT a) FROM unnest(ids) a)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT coalesce(max(position),0) INTO n FROM product_meeting_item WHERE workspace_id=ws AND meeting_id=mid;
    IF op='meetings.add' THEN
      IF EXISTS(SELECT FROM product_meeting_item WHERE workspace_id=ws AND meeting_id=mid AND sample_id=ANY(ids))
         THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
      IF cardinality(ids)<>(SELECT count(*) FROM biz_sample s WHERE s.id=ANY(ids) AND s.deleted_at IS NULL AND s.archived_at IS NULL
        AND stage_sample_visible(uid,s,'sample:presentation:view') AND stage_sample_visible(uid,s,'sample:list:view')
        AND NOT stage_sample_blind(uid,s.id)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      INSERT INTO product_meeting_item(workspace_id,meeting_id,sample_id,position)
        SELECT ws,mid,a,n+ord FROM unnest(ids) WITH ORDINALITY v(a,ord);
    ELSE
      IF cardinality(ids)<>(SELECT count(*) FROM product_meeting_item WHERE workspace_id=ws AND meeting_id=mid)
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE product_meeting_item SET position=array_position(ids,sample_id)
        WHERE workspace_id=ws AND meeting_id=mid AND sample_id=ANY(ids);
      GET DIAGNOSTICS n=ROW_COUNT;
      IF n<>cardinality(ids) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
  ELSIF op IN ('meetings.remove','meetings.clear') THEN
    DELETE FROM product_meeting_item WHERE workspace_id=ws AND meeting_id=mid AND (op='meetings.clear' OR sample_id=sid);
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  ELSIF op='meetings.start' THEN
    IF NOT EXISTS(SELECT FROM product_meeting_item WHERE workspace_id=ws AND meeting_id=mid)
      OR EXISTS(SELECT FROM product_meeting_item i JOIN biz_sample s ON s.id=i.sample_id WHERE i.workspace_id=ws AND i.meeting_id=mid
        AND (s.deleted_at IS NOT NULL OR s.archived_at IS NOT NULL OR NOT stage_sample_visible(uid,s,'sample:presentation:view')
          OR NOT stage_sample_visible(uid,s,'sample:list:view') OR stage_sample_blind(uid,s.id))) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    UPDATE product_meeting SET status='in_progress',started_at=now() WHERE workspace_id=ws AND id=mid;
  ELSIF op='meetings.review' THEN
    IF coalesce(p->>'decision','') NOT IN ('selected','keep_sample','eliminated') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF NOT EXISTS(SELECT FROM biz_sample s WHERE s.id=sid AND s.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:presentation:view')
        AND stage_sample_visible(uid,s,'sample:list:view') AND NOT stage_sample_blind(uid,s.id)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    UPDATE product_meeting_item SET decision=p->>'decision',note=coalesce(p->>'note',''),reviewer_id=uid,
        reviewed_at=now(),review_version=coalesce(review_version,0)+1
      WHERE workspace_id=ws AND meeting_id=mid AND sample_id=sid AND review_version IS NOT DISTINCT FROM (p->>'reviewVersion')::int
      RETURNING review_version INTO v;
    IF NOT FOUND THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  ELSIF op='meetings.finish' THEN
    IF EXISTS(SELECT FROM product_meeting_item WHERE workspace_id=ws AND meeting_id=mid AND decision IS NULL)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    UPDATE product_meeting SET status='finished',finished_at=now() WHERE workspace_id=ws AND id=mid;
  ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  UPDATE product_meeting SET version=version+1 WHERE workspace_id=ws AND id=mid RETURNING * INTO m;
  RETURN meeting_summary(m)||jsonb_build_object('sampleId',sid,'reviewVersion',v,'decision',p->>'decision','note',p->>'note',
    'audit',jsonb_strip_nulls(jsonb_build_object('version',m.version,'sampleId',sid,'decision',p->>'decision','sampleIds',ids)));
EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR numeric_value_out_of_range THEN
  RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
REVOKE ALL ON FUNCTION meeting_actor(text,text),meeting_summary(product_meeting),meeting_run(text,text,text,jsonb) FROM PUBLIC;
