SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Read the latest preparation decision, including withdrawals, without loading form history.
CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT stage_inventory_projection(s,uid) || jsonb_build_object('reviewStatus',s.review_status)
    || CASE WHEN s.archived_at IS NULL AND s.review_status='approved' AND NOT stage_sample_blind(uid)
      AND EXISTS (SELECT FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state='confirmed')
      AND EXISTS (SELECT FROM stage_sample_grants(uid,'sample:presentation:view')
                  WHERE role_id IN ('super_admin','warehouse_manager'))
      AND stage_sample_visible(uid,s,'sample:presentation:view')
      AND stage_sample_visible(uid,s,'sample:list:view')
    THEN jsonb_build_object('preparationStatus',coalesce((
      SELECT e.status FROM preparation_event e WHERE e.sample_id=s.id ORDER BY e.id DESC LIMIT 1
    ),'unselected')) ELSE '{}'::jsonb END
$$;
REVOKE ALL ON FUNCTION stage_sample_projection(biz_sample,text) FROM PUBLIC;
