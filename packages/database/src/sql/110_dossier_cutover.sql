SET LOCAL search_path=senche,pg_catalog,pg_temp;
-- Keep the old projection for inactive workspaces and avoid resolving old tasks after activation.
ALTER FUNCTION stage_sample_projection(biz_sample,text) RENAME TO dossier_old_projection;
CREATE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; receiving boolean; confirming boolean;
BEGIN
 IF NOT (SELECT enabled FROM dossier_state) THEN RETURN dossier_old_projection(s,uid); END IF;
 result:=stage_before_intake_progress(s,uid)-ARRAY['selectionStage','selectionVersion','selectionLabel','selectionMeetingReady'];
 IF s.archived_at IS NOT NULL OR s.deleted_at IS NOT NULL OR stage_sample_blind(uid,s.id) THEN RETURN result; END IF;
 receiving:=stage_sample_visible(uid,s,'inbound:receive');
 confirming:=stage_sample_visible(uid,s,'inbound:confirm');
 RETURN result||jsonb_build_object('independent',true,'selectionMeetingReady',
   EXISTS(SELECT FROM dossier_record r WHERE r.sid=s.id AND r.round_id IS NOT NULL) AND stage_sample_visible(uid,s,'sample:presentation:view'),
   'intake',jsonb_build_object('ready',true,'forms','[]'::jsonb,'missing','[]'::jsonb,
    'receive',receiving,'confirm',confirming,'edit',stage_sample_visible(uid,s,'sample:record:update'),
    'batches',CASE WHEN receiving OR confirming THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
       'id',b.id,'state',b.state,'quantity',b.quantity,'version',b.version) ORDER BY b.received_at DESC),'[]')
       FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state IN ('pending','late')) ELSE '[]' END,
    'receiptForm',CASE WHEN receiving OR confirming THEN stage_batch_form(s.id,'receipt_form_version_id') END));
END $$;
REVOKE ALL ON FUNCTION stage_sample_projection(biz_sample,text) FROM PUBLIC;
ALTER FUNCTION stage_inbound_missing(biz_sample,biz_category) RENAME TO dossier_old_missing;
CREATE FUNCTION stage_inbound_missing(s biz_sample,c biz_category) RETURNS text[] LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
 SELECT CASE WHEN NOT (SELECT enabled FROM dossier_state) THEN dossier_old_missing(s,c)
   WHEN c.id IS NULL THEN ARRAY['样品分类'] WHEN nullif(btrim(c.code_prefix),'') IS NULL THEN ARRAY['品类编码前缀']
   ELSE '{}'::text[] END
$$;
REVOKE ALL ON FUNCTION stage_inbound_missing(biz_sample,biz_category) FROM PUBLIC;
DO $migration$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef('stage_samples_before_intake_qr(text,text,jsonb)'::regprocedure);
 IF strpos(src,'IF operation=''samples.create'' THEN')=0 THEN RAISE EXCEPTION 'sample binding changed'; END IF;
 EXECUTE replace(src,'IF operation=''samples.create'' THEN','IF operation=''samples.create'' AND NOT (SELECT enabled FROM dossier_state) THEN');
 src:=pg_get_functiondef('stage_inbound_review_v1(text,text,jsonb)'::regprocedure);
 EXECUTE replace(src,'samples.submitReview','inbound.submitReview');
END $migration$;
CREATE FUNCTION dossier_guard_legacy() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
 IF (SELECT enabled FROM dossier_state) AND (TG_TABLE_NAME<>'wf_instance' OR to_jsonb(NEW)->>'sample_id' IS NOT NULL) THEN
   RAISE EXCEPTION 'VERSION_CONFLICT';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dossier_guard_legacy() FROM PUBLIC;
CREATE TRIGGER dossier_instance BEFORE INSERT OR UPDATE ON wf_instance FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
CREATE TRIGGER dossier_submission BEFORE INSERT OR UPDATE ON wf_form_submission FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
CREATE TRIGGER dossier_bound BEFORE INSERT OR UPDATE ON wf_bound_submission FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
CREATE TRIGGER dossier_freeze_wf_definition BEFORE INSERT OR UPDATE OR DELETE ON wf_definition FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
CREATE TRIGGER dossier_freeze_wf_definition_version BEFORE INSERT OR UPDATE OR DELETE ON wf_definition_version FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
CREATE TRIGGER dossier_freeze_wf_form_schema BEFORE INSERT OR UPDATE OR DELETE ON wf_form_schema FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
CREATE TRIGGER dossier_freeze_wf_form_version BEFORE INSERT OR UPDATE OR DELETE ON wf_form_version FOR EACH ROW EXECUTE FUNCTION dossier_guard_legacy();
