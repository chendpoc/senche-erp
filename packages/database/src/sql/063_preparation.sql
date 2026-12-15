SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE TABLE preparation_event (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, sample_id text NOT NULL REFERENCES biz_sample,
 status text NOT NULL CHECK(status IN ('preparing','ready','reselect','eliminated')),
 action text NOT NULL, actor_id text NOT NULL REFERENCES sys_user, at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX preparation_event_sample ON preparation_event(sample_id,id DESC);
CREATE TABLE preparation_form (
 sample_id text NOT NULL REFERENCES biz_sample, kind text NOT NULL CHECK(kind IN ('bom','design','risk')),
 revision integer NOT NULL, content text NOT NULL, actor_id text NOT NULL REFERENCES sys_user,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(sample_id,kind,revision)
);
CREATE TABLE preparation_review (
 sample_id text NOT NULL, kind text NOT NULL, revision integer NOT NULL,
 result text NOT NULL CHECK(result IN ('passed','rejected')), actor_id text NOT NULL REFERENCES sys_user,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(sample_id,kind,revision),
 FOREIGN KEY(sample_id,kind,revision) REFERENCES preparation_form
);

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_before_preparation;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE s biz_sample; current_status text; next_status text; action text:=input->>'action'; form_kind text:=input->>'kind';
 manager boolean; editor boolean; reviewer boolean; risk_manager boolean; can_select boolean; ready boolean;
 latest int; visible_revision int; history jsonb; events jsonb;
BEGIN
 IF operation NOT IN ('inbound.preparation.list','inbound.preparation.save') THEN
   RETURN stage_inbound_before_preparation(uid,operation,input);
 END IF;
 IF operation='inbound.preparation.save' THEN
   SELECT x.* INTO s FROM biz_sample x WHERE x.id=input->>'sampleId' AND stage_sample_visible(uid,x,'sample:list:view') FOR UPDATE;
 ELSE
   SELECT x.* INTO s FROM biz_sample x WHERE x.id=input->>'sampleId' AND stage_sample_visible(uid,x,'sample:list:view');
 END IF;
 IF s.id IS NULL OR stage_sample_blind(uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
 manager:=EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
   WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND ur.role_id IN ('super_admin','warehouse_manager'));
 IF NOT manager AND NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
   WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND ur.role_id='internal_buyer') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
 risk_manager:=manager AND stage_sample_visible(uid,s,'warehouse:supplier:manage');
 editor:=stage_sample_visible(uid,s,'sample:record:update') AND s.archived_at IS NULL;
 reviewer:=stage_sample_visible(uid,s,'workflow:node:approve') AND s.archived_at IS NULL;
 SELECT e.status INTO current_status FROM preparation_event e WHERE e.sample_id=s.id ORDER BY id DESC LIMIT 1;
 current_status:=coalesce(current_status,'unselected');
 can_select:=reviewer AND current_status IN ('unselected','reselect') AND s.review_status='approved'
   AND EXISTS(SELECT FROM biz_receipt_batch WHERE sample_id=s.id AND state='confirmed');
 SELECT count(*)=3 AND coalesce(bool_and(r.result IS NOT DISTINCT FROM 'passed'),false) INTO ready
 FROM (SELECT DISTINCT ON(kind) * FROM preparation_form WHERE sample_id=s.id ORDER BY kind,revision DESC) f
 LEFT JOIN preparation_review r USING(sample_id,kind,revision);
 IF operation='inbound.preparation.list' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('kind',f.kind,'revision',f.revision,'content',f.content,'actorId',f.actor_id,
     'at',f.at,'result',coalesce(r.result,'pending'),'reviewerId',r.actor_id,'reviewedAt',r.at) ORDER BY f.kind,f.revision DESC),'[]')
     INTO history FROM preparation_form f LEFT JOIN preparation_review r USING(sample_id,kind,revision)
     WHERE f.sample_id=s.id AND (f.kind<>'risk' OR risk_manager OR f.actor_id=uid);
   SELECT coalesce(jsonb_agg(jsonb_build_object('action',e.action,'actorId',e.actor_id,'at',e.at) ORDER BY e.id DESC),'[]')
     INTO events FROM preparation_event e WHERE e.sample_id=s.id;
   RETURN jsonb_build_object('status',current_status,'canSelect',can_select,'canDecide',manager AND reviewer AND current_status='preparing',
     'canReady',manager AND reviewer AND current_status='preparing' AND ready,'canEdit',editor AND current_status='preparing',
     'canReview',reviewer AND current_status='preparing','forms',history,'events',events);
 END IF;
 IF action='select' THEN
   IF NOT can_select THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
   next_status:='preparing';
 ELSIF action IN ('ready','reselect','eliminate') THEN
   IF NOT manager OR NOT reviewer THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
   IF current_status<>'preparing' OR (action='ready' AND NOT ready) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
   next_status:=CASE action WHEN 'ready' THEN 'ready' WHEN 'reselect' THEN 'reselect' ELSE 'eliminated' END;
 ELSIF action IN ('submit','review') THEN
   IF current_status<>'preparing' OR form_kind IS NULL OR form_kind NOT IN ('bom','design','risk')
     OR coalesce(input->>'revision','') !~ '^[0-9]{1,9}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
   SELECT coalesce(max(f.revision),0),coalesce(max(f.revision) FILTER(WHERE form_kind<>'risk' OR risk_manager OR f.actor_id=uid),0)
     INTO latest,visible_revision FROM preparation_form f WHERE f.sample_id=s.id AND f.kind=form_kind;
   IF visible_revision<>(input->>'revision')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
   IF action='submit' THEN
     IF NOT editor THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
     IF jsonb_typeof(input->'content') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
     INSERT INTO preparation_form(sample_id,kind,revision,content,actor_id) VALUES(s.id,form_kind,latest+1,input->>'content',uid);
   ELSE
     IF NOT reviewer THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
     IF latest=0 OR visible_revision<>latest OR coalesce(input->>'result','') NOT IN ('passed','rejected')
       THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
     INSERT INTO preparation_review(sample_id,kind,revision,result,actor_id) VALUES(s.id,form_kind,latest,input->>'result',uid)
       ON CONFLICT DO NOTHING;
     IF NOT FOUND THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
   END IF;
 ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
 END IF;
 IF next_status IS NOT NULL THEN
   INSERT INTO preparation_event(sample_id,status,action,actor_id) VALUES(s.id,next_status,action,uid);
 END IF;
 RETURN jsonb_build_object('sampleId',s.id);
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
