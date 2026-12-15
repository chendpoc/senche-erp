CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample, uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; received bigint; pending bigint; isolated bigint; confirmed bigint; legacy bigint:=0;
BEGIN
  SELECT coalesce(sum(quantity),0),
         coalesce(sum(quantity) FILTER (WHERE state IN ('pending','late')),0),
         coalesce(sum(quantity) FILTER (WHERE state='quarantined'),0),
         coalesce(sum(quantity) FILTER (WHERE state='confirmed'),0)
    INTO received,pending,isolated,confirmed
    FROM biz_receipt_batch WHERE sample_id=s.id AND state<>'voided';
  -- Only reconcile old units when there is legacy evidence. Never mint new units on read.
  IF EXISTS (SELECT FROM biz_sample_unit WHERE sample_id=s.id AND receipt_batch_id IS NULL AND deleted_at IS NULL) THEN
    legacy:=greatest(0,(stage_inbound_reconciliation(s.id)->>'stockedQuantity')::bigint-confirmed);
  END IF;
  result:=jsonb_build_object('inventoryStatus',CASE WHEN confirmed+legacy>0 OR s.status='stored'
    THEN 'stored' ELSE 'not_stocked' END,'id',s.id,'name',s.name,'code',s.code,'productCode',s.product_code,'qrCode',s.qr_code,'status',s.status,'categoryId',s.category_id,
    'categoryName',(SELECT c.name FROM biz_category c WHERE c.id=s.category_id),
    'createdAt',s.created_at,'updatedAt',s.updated_at,'expectedQuantity',s.extra_data->'sample_quantity',
    'receivedQuantity',confirmed,
    'deliveryMode',s.delivery_mode,'archivedAt',s.archived_at,'version',s.version,'shelfId',s.shelf_id,'tags',s.tags,
    'verified',s.verified_at IS NOT NULL,'verifiedBy',s.verified_by,'verifiedAt',s.verified_at);
  IF stage_sample_blind(uid) THEN RETURN result; END IF;
  RETURN result || jsonb_build_object('supplierId',s.supplier_id,'supplier',s.supplier,'carrier',s.carrier,
    'trackingNumber',s.tracking_number,'ownerId',s.owner_id,'ownerName',(SELECT u.name FROM sys_user u WHERE u.id=s.owner_id),
    'submitterId',s.extra_data->>'submitterId','submitterName',(SELECT u.name FROM sys_user u WHERE u.id=s.extra_data->>'submitterId'),
    'actualReceivedQuantity',received+legacy,'shortClose',s.extra_data->'shortClose',
    'remainingQuantity',CASE WHEN s.extra_data?'sample_quantity' THEN greatest(0,(s.extra_data->>'sample_quantity')::bigint-received-legacy) END,
    'pendingInboundQuantity',pending,
    'quarantinedQuantity',isolated,'stockedQuantity',confirmed+legacy,
    'stockByShelf',(SELECT coalesce(jsonb_agg(to_jsonb(stock) ORDER BY stock."shelfId"),'[]'::jsonb)
      FROM (SELECT u.shelf_id AS "shelfId", count(*) AS quantity, max(b.received_at) AS "receivedAt"
        FROM biz_sample_unit u LEFT JOIN biz_receipt_batch b ON b.id=u.receipt_batch_id
        WHERE u.sample_id=s.id AND u.status='stored' AND u.deleted_at IS NULL GROUP BY u.shelf_id) stock),
    'material',stage_sample_material(s.extra_data,false));
END $$;
