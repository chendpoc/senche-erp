-- Server-side quick-query filters preserve the existing authorization and pagination.
SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION stage_sample_list_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  page_size integer:=coalesce((input->>'pageSize')::integer,50);
  page_no integer:=coalesce((input->>'page')::integer,1);
  rows_found jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation NOT IN ('samples.list','samples.pool') OR jsonb_typeof(input) IS DISTINCT FROM 'object'
    OR input-ARRAY['categoryId','supplierId','minPrice','maxPrice','page','pageSize','keyword','status','ownerId','submitterId','from','to','stageLabel','inventoryStatus','shelfId','exactCode']<>'{}'
    OR page_size NOT BETWEEN 1 AND 200 OR page_no NOT BETWEEN 1 AND 100000
    OR length(btrim(coalesce(input->>'keyword','')))>128
    OR length(coalesce(input->>'stageLabel',''))>200
    OR length(coalesce(input->>'exactCode',''))>160
    OR (input ? 'inventoryStatus' AND input->>'inventoryStatus' NOT IN ('not_stocked','stored'))
    OR (input ? 'status' AND input->>'status' NOT IN ('review_pending','pending','transit','stored','sealed','onsite'))
    OR coalesce(input->>'from','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    OR coalesce(input->>'to','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    OR (input ? 'from' AND input ? 'to' AND (input->>'from')::date>(input->>'to')::date)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF stage_sample_blind(uid) AND input ?| ARRAY['supplierId','minPrice','maxPrice','ownerId','submitterId'] THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT coalesce(jsonb_agg(stage_sample_projection(q,uid) ORDER BY (q).updated_at DESC,(q).id),'[]') INTO rows_found
    FROM (SELECT s AS q FROM biz_sample s WHERE (stage_sample_visible(uid,s,'sample:list:view')
      OR (operation='samples.pool' AND s.deleted_at IS NOT NULL AND stage_sample_visible(uid,s,'sample:record:delete')))
      AND ((operation='samples.pool')=(s.archived_at IS NOT NULL))
      AND (input->>'categoryId' IS NULL OR s.category_id=input->>'categoryId')
      AND (input->>'supplierId' IS NULL OR s.supplier_id=input->>'supplierId')
      AND (input->>'shelfId' IS NULL OR EXISTS(SELECT FROM biz_sample_unit u
        WHERE u.sample_id=s.id AND u.shelf_id=input->>'shelfId' AND u.status='stored' AND u.deleted_at IS NULL)
        AND NOT stage_sample_blind(uid,s.id))
      AND (input->>'inventoryStatus' IS NULL OR stage_sample_projection(s,uid)->>'inventoryStatus'=input->>'inventoryStatus')
      AND (input->>'stageLabel' IS NULL OR (SELECT CASE WHEN left(input->>'stageLabel',8)='meeting:' THEN 'meeting:'||(p->>'meetingOutcome') ELSE coalesce(p->>'selectionLabel',p#>>'{intake,label}',
        CASE p->>'preparationStatus' WHEN 'unselected' THEN '待初筛' WHEN 'preparing' THEN '初筛通过 · 准备中'
          WHEN 'ready' THEN '待上会' WHEN 'reselect' THEN '待重新初筛' WHEN 'eliminated' THEN '选品淘汰' END,
        CASE p->>'reviewStatus' WHEN 'draft' THEN '草稿' WHEN 'pending' THEN '待审核' WHEN 'approved' THEN '审核通过' END) END
        FROM (SELECT stage_sample_projection(s,uid) p) projected)=input->>'stageLabel')
      AND (input->>'exactCode' IS NULL OR lower(input->>'exactCode') IN (lower(s.code),lower(s.product_code),lower(s.qr_code))
        OR EXISTS(SELECT FROM biz_sample_unit u WHERE u.sample_id=s.id AND u.deleted_at IS NULL
          AND lower(input->>'exactCode') IN (lower(u.product_code),lower(u.qr_code))))
      AND (input->>'ownerId' IS NULL OR s.owner_id=input->>'ownerId')
      AND (input->>'submitterId' IS NULL OR s.extra_data->>'submitterId'=input->>'submitterId')
      AND (input->>'status' IS NULL OR (input->>'status'='review_pending' AND s.review_status='pending')
        OR (input->>'status'<>'review_pending' AND (CASE
        WHEN EXISTS(SELECT FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
          WHERE i.sample_id=s.id AND i.deleted_at IS NULL AND i.configured_flow AND v.definition_id='standard-sample-v21')
          THEN CASE WHEN EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state='confirmed')
            THEN 'stored' WHEN s.delivery_mode='onsite' THEN 'onsite' ELSE coalesce(s.warehouse_status,'pending') END
        WHEN s.delivery_mode='onsite' AND s.status NOT IN ('stored','sealed')
        THEN 'onsite' ELSE s.status END)=input->>'status'))
      AND (input->>'keyword' IS NULL OR btrim(input->>'keyword')=''
        OR strpos(lower(s.name),lower(btrim(input->>'keyword')))>0
        OR strpos(lower(s.code),lower(btrim(input->>'keyword')))>0
        OR strpos(lower(coalesce(s.product_code,'')),lower(btrim(input->>'keyword')))>0
        OR (NOT stage_sample_blind(uid,s.id) AND (
          strpos(lower(coalesce(s.brand,'')),lower(btrim(input->>'keyword')))>0
          OR strpos(lower(coalesce(s.supplier,'')),lower(btrim(input->>'keyword')))>0
          OR ((s.owner_id=uid OR stage_sample_visible(uid,s,'inbound:receive'))
            AND strpos(lower(coalesce(s.tracking_number,'')),lower(btrim(input->>'keyword')))>0)))
        OR EXISTS(SELECT FROM biz_sample_unit u WHERE u.sample_id=s.id AND u.deleted_at IS NULL
          AND strpos(lower(coalesce(u.product_code,'')),lower(btrim(input->>'keyword')))>0))
      AND (input->>'from' IS NULL OR (s.updated_at AT TIME ZONE 'Asia/Shanghai')::date>=(input->>'from')::date)
      AND (input->>'to' IS NULL OR (s.updated_at AT TIME ZONE 'Asia/Shanghai')::date<=(input->>'to')::date)
      AND (input->>'minPrice' IS NULL OR (CASE WHEN jsonb_typeof(s.extra_data->'buyer_quoted_price')='number'
        THEN (s.extra_data->>'buyer_quoted_price')::numeric END)>=(input->>'minPrice')::numeric)
      AND (input->>'maxPrice' IS NULL OR (CASE WHEN jsonb_typeof(s.extra_data->'buyer_quoted_price')='number'
        THEN (s.extra_data->>'buyer_quoted_price')::numeric END)<=(input->>'maxPrice')::numeric)
      ORDER BY s.updated_at DESC,s.id LIMIT page_size OFFSET (page_no-1)*page_size) found;
  RETURN jsonb_build_object('rows',rows_found,'page',page_no,'pageSize',page_size,'blind',stage_sample_blind(uid));
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN
  RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
