-- Group live units by their current shelf, not the original receipt location.
CREATE INDEX IF NOT EXISTS biz_sample_unit_current_stock ON biz_sample_unit(sample_id,shelf_id)
  WHERE status='stored' AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample, uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  result:=jsonb_build_object('id',s.id,'name',s.name,'code',s.code,'productCode',s.product_code,'qrCode',s.qr_code,'status',s.status,'categoryId',s.category_id,
    'deliveryMode',s.delivery_mode,'archivedAt',s.archived_at,'version',s.version,'shelfId',s.shelf_id,'tags',s.tags,
    'verified',s.verified_at IS NOT NULL,'verifiedBy',s.verified_by,'verifiedAt',s.verified_at);
  IF stage_sample_blind(uid) THEN RETURN result; END IF;
  RETURN result || jsonb_build_object('supplierId',s.supplier_id,'supplier',s.supplier,'carrier',s.carrier,
    'trackingNumber',s.tracking_number,'ownerId',s.owner_id,'ownerName',(SELECT u.name FROM sys_user u WHERE u.id=s.owner_id),
    'submitterId',s.extra_data->>'submitterId','submitterName',(SELECT u.name FROM sys_user u WHERE u.id=s.extra_data->>'submitterId'),
    'receivedQuantity',(SELECT coalesce(sum(b.quantity),0) FROM biz_receipt_batch b
      WHERE b.sample_id=s.id AND b.state='confirmed'),
    'stockByShelf',(SELECT coalesce(jsonb_agg(to_jsonb(stock) ORDER BY stock."shelfId"),'[]'::jsonb)
      FROM (SELECT u.shelf_id AS "shelfId", count(*) AS quantity, max(b.received_at) AS "receivedAt"
        FROM biz_sample_unit u LEFT JOIN biz_receipt_batch b ON b.id=u.receipt_batch_id
        WHERE u.sample_id=s.id AND u.status='stored' AND u.deleted_at IS NULL GROUP BY u.shelf_id) stock),
    'material',stage_sample_material(s.extra_data,false));
END $$;
