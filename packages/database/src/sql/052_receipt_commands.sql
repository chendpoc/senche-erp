SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE FUNCTION stage_receipt_history(batch_id text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('revision',revision,'outcome',outcome,'reason',reason,
    'recordedAt',recorded_at,'actorId',actor_id) ORDER BY revision),'[]'::jsonb)
  FROM biz_receipt_inspection WHERE receipt_id=batch_id
$$;
REVOKE ALL ON FUNCTION stage_receipt_history(text) FROM PUBLIC;

ALTER TABLE biz_receipt_batch DROP CONSTRAINT biz_receipt_batch_check1,
  ADD CHECK (state <> 'confirmed' OR num_nonnulls(sample_id,confirmed_by,confirmed_at)=3),
  ADD COLUMN assigned_shelf_id text REFERENCES biz_shelf(id);
ALTER TABLE biz_inbound_snapshot ALTER COLUMN shelf_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION stage_inbound_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  b biz_receipt_batch%ROWTYPE;
  s biz_sample%ROWTYPE;
  category biz_category%ROWTYPE;
  shelf biz_shelf%ROWTYPE;
  sid text:=input->>'sampleId';
  tracking text:=nullif(btrim(input->>'trackingNumber'),'');
  scan text:=input->>'code';
  expected integer;
  candidates text[];
  permission text;
  allowed text[];
  result jsonb;
  cap integer;
  sample_token text;
  last_check biz_receipt_inspection;
  moved integer;
BEGIN
  CASE operation
    WHEN 'inbound.receipts' THEN permission:='inbound:receive'; allowed:=ARRAY['sampleId','code','trackingNumber','quantity','state','note','evidenceFiles'];
    WHEN 'inbound.inspect' THEN permission:='inbound:receive'; allowed:=ARRAY['receiptBatchId','version','outcome','reason'];
    WHEN 'inbound.assignShelf' THEN permission:='sample:location:update'; allowed:=ARRAY['receiptBatchId','version','shelfId'];
    WHEN 'inbound.claim' THEN permission:='inbound:claim'; allowed:=ARRAY['receiptBatchId','sampleId','version'];
    WHEN 'inbound.confirm' THEN permission:='inbound:confirm'; allowed:=ARRAY['receiptBatchId','shelfId','manufacturedOn','expiresOn','version'];
    WHEN 'inbound.unclaimed' THEN permission:='inbound:claim'; allowed:=ARRAY['after','limit','trackingNumber'];
    WHEN 'inbound.batches' THEN permission:='sample:list:view'; allowed:=ARRAY['sampleId','after','limit'];
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-allowed<>'{}'
    OR EXISTS(SELECT FROM jsonb_each(input) kv WHERE
      CASE WHEN kv.key IN ('quantity','version') THEN jsonb_typeof(kv.value)<>'number'
        WHEN kv.key='evidenceFiles' THEN jsonb_typeof(kv.value)<>'array'
        WHEN kv.key='limit' THEN (kv.value#>>'{}') !~ '^[0-9]{1,3}$'
        ELSE jsonb_typeof(kv.value)<>'string' OR length(btrim(kv.value#>>'{}')) NOT BETWEEN 1 AND 500 END)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  IF operation IN ('inbound.batches','inbound.unclaimed') THEN
    cap:=coalesce((input->>'limit')::int,50);
    IF cap NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF operation='inbound.batches' AND NOT EXISTS(
      SELECT FROM biz_sample x WHERE x.id=sid AND stage_sample_visible(uid,x,permission))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF operation='inbound.batches' THEN SELECT * INTO s FROM biz_sample WHERE id=sid; END IF;
    SELECT coalesce(jsonb_agg(CASE WHEN stage_sample_blind(uid) THEN to_jsonb(v)-ARRAY['received_by','confirmed_by','note','evidence_files','tracking_number'] ELSE to_jsonb(v) ||
        CASE WHEN operation='inbound.batches' AND (stage_sample_visible(uid,s,'inbound:receive') OR stage_sample_visible(uid,s,'inbound:confirm'))
          THEN jsonb_build_object('inspections',stage_receipt_history(v.id)) ELSE '{}'::jsonb END END ORDER BY v.id),'[]') INTO result FROM (
      SELECT batch.* FROM biz_receipt_batch batch WHERE batch.id>coalesce(input->>'after','') AND (
        (operation='inbound.batches' AND batch.sample_id=sid) OR
        (operation='inbound.unclaimed' AND batch.sample_id IS NULL AND (tracking IS NULL OR batch.tracking_number=tracking)
         AND (batch.received_by=uid OR EXISTS(SELECT FROM stage_sample_grants(uid,'inbound:receive') WHERE data_scope='ALL')
           OR EXISTS(SELECT FROM biz_sample x WHERE x.archived_at IS NULL AND x.tracking_number=batch.tracking_number AND stage_sample_visible(uid,x,permission)))))
      ORDER BY batch.id LIMIT cap) v;
    IF operation='inbound.batches' AND NOT stage_sample_blind(uid) THEN
      IF stage_sample_visible(uid,s,'inbound:confirm') OR stage_sample_visible(uid,s,'sample:record:update') THEN
        SELECT * INTO category FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL;
        RETURN jsonb_build_object('rows',result,'missingFields',stage_inbound_missing(s,category));
      END IF;
    END IF;
    RETURN jsonb_build_object('rows',result);
  END IF;

  IF operation='inbound.receipts' THEN
    IF input ? 'evidenceFiles' AND (jsonb_array_length(input->'evidenceFiles')>12 OR EXISTS(
      SELECT FROM jsonb_array_elements(input->'evidenceFiles') f WHERE jsonb_typeof(f)<>'string' OR
      length(f#>>'{}') NOT BETWEEN 1 AND 450)) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements_text(input->'evidenceFiles') f(k) WHERE NOT EXISTS (
      SELECT FROM biz_material_upload u WHERE u.actor_id=uid AND u.object_key=f.k AND u.status='ready')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF coalesce(input->>'quantity','') !~ '^[1-9][0-9]{0,4}$' OR (input->>'quantity')::int>10000
      OR coalesce(input->>'state','pending') NOT IN ('pending','quarantined','late') OR num_nonnulls(sid,scan)>1
      OR num_nonnulls(sid,scan,tracking)=0 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF sid IS NULL AND scan IS NULL THEN
      SELECT array_agg(x.id) INTO candidates FROM biz_sample x WHERE x.deleted_at IS NULL
        AND x.archived_at IS NULL AND x.tracking_number=tracking AND stage_sample_visible(uid,x,permission);
      IF cardinality(candidates)>1 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      sid:=candidates[1];
    END IF;
    IF sid IS NOT NULL OR scan IS NOT NULL THEN
      SELECT x.* INTO s FROM biz_sample x WHERE (x.id=sid OR x.code=scan OR x.qr_code=scan OR x.product_code=scan OR EXISTS(
        SELECT FROM gateway_warehouse_fragment f WHERE f.path='["root","sampleQrTokens"]' AND f.entry='/'||x.id
          AND 'SENCHE:SQ1:'||(f.body#>>'{}')=scan)) AND x.archived_at IS NULL
        AND stage_sample_visible(uid,x,permission) FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF tracking IS NOT NULL AND s.tracking_number IS NOT NULL AND tracking<>s.tracking_number THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    INSERT INTO biz_receipt_batch(id,sample_id,tracking_number,quantity,state,note,evidence_files,received_by)
      VALUES(gen_random_uuid()::text,s.id,coalesce(tracking,s.tracking_number),(input->>'quantity')::int,
        CASE WHEN s.extra_data?'shortClose' AND coalesce(input->>'state','pending')='pending' THEN 'late'
          ELSE coalesce(input->>'state','pending') END,coalesce(input->>'note',''),coalesce(input->'evidenceFiles','[]'),uid) RETURNING * INTO b;
  ELSE
    IF coalesce(input->>'version','') !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    expected:=(input->>'version')::int;
    SELECT * INTO b FROM biz_receipt_batch WHERE id=input->>'receiptBatchId' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT x.* INTO s FROM biz_sample x WHERE x.id=CASE WHEN operation='inbound.claim' THEN sid ELSE b.sample_id END
      AND x.archived_at IS NULL AND stage_sample_visible(uid,x,permission) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF b.version<>expected THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    IF operation='inbound.assignShelf' OR (operation='inbound.confirm' AND input?'shelfId') THEN
      SELECT * INTO shelf FROM biz_shelf WHERE id=input->>'shelfId' AND enabled AND deleted_at IS NULL
        AND warehouse_id=(SELECT workspace_id FROM gateway_workspace WHERE singleton) FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    IF operation='inbound.assignShelf' THEN
      IF b.state<>'confirmed' OR coalesce(b.original_shelf_id,b.assigned_shelf_id) IS NOT NULL
        THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      UPDATE biz_sample_unit SET shelf_id=shelf.id,
        service_fields=jsonb_set(service_fields,'{attributes,shelvedAt}',to_jsonb(now())),version=version+1,updated_at=now()
        WHERE receipt_batch_id=b.id AND status='stored' AND deleted_at IS NULL AND shelf_id IS NULL;
      GET DIAGNOSTICS moved=ROW_COUNT;
      IF moved<>b.quantity THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      UPDATE biz_receipt_batch SET assigned_shelf_id=shelf.id,version=version+1 WHERE id=b.id RETURNING * INTO b;
      UPDATE biz_sample SET shelf_id=shelf.id,version=version+1,updated_at=now()
        WHERE id=s.id AND shelf_id IS NULL AND NOT EXISTS(
          SELECT FROM biz_receipt_batch newer WHERE newer.sample_id=s.id AND newer.confirmed_at>b.confirmed_at);
      RETURN jsonb_build_object('id',b.id,'receiptBatchId',b.id,'sampleId',s.id,'version',b.version,
        'state',b.state,'shelfId',shelf.id,'audit',jsonb_build_object('quantity',moved,'shelfId',shelf.id));
    ELSIF operation='inbound.inspect' THEN
      IF stage_sample_blind(uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      SELECT * INTO last_check FROM biz_receipt_inspection WHERE receipt_id=b.id ORDER BY revision DESC LIMIT 1;
      IF b.state NOT IN ('pending','late') OR coalesce(input->>'outcome','') NOT IN ('passed','failed','closed')
        OR (input->>'outcome'<>'passed' AND NOT input?'reason')
        OR (input->>'outcome'='closed' AND last_check.outcome IS DISTINCT FROM 'failed')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      INSERT INTO biz_receipt_inspection(receipt_id,revision,outcome,reason,actor_id)
        VALUES(b.id,coalesce(last_check.revision,0)+1,input->>'outcome',coalesce(input->>'reason',''),uid);
      UPDATE biz_receipt_batch SET version=version+1,state=CASE WHEN input->>'outcome'='closed' THEN 'voided' ELSE state END
        WHERE id=b.id RETURNING * INTO b;
    ELSIF operation='inbound.claim' THEN
      IF b.sample_id IS NOT NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      IF b.tracking_number IS DISTINCT FROM s.tracking_number AND NOT EXISTS(
        SELECT FROM stage_sample_grants(uid,'inbound:receive') WHERE data_scope='ALL')
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      UPDATE biz_receipt_batch SET sample_id=s.id,version=version+1,
        state=CASE WHEN s.extra_data?'shortClose' AND b.state='pending' THEN 'late' ELSE b.state END WHERE id=b.id RETURNING * INTO b;
    ELSE
      IF b.state NOT IN ('pending','late') THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      SELECT * INTO last_check FROM biz_receipt_inspection WHERE receipt_id=b.id ORDER BY revision DESC LIMIT 1;
      IF last_check.outcome IS DISTINCT FROM 'passed' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      SELECT * INTO category FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND OR nullif(btrim(category.code_prefix),'') IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF s.supplier_id IS NOT NULL THEN
        PERFORM FROM biz_supplier WHERE id=s.supplier_id AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      END IF;
      IF cardinality(stage_inbound_missing(s,category))>0 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF (input ? 'manufacturedOn')<>(input ? 'expiresOn') OR (input->>'manufacturedOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR (input->>'expiresOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      b.manufactured_on:=(input->>'manufacturedOn')::date;
      b.expires_on:=(input->>'expiresOn')::date;
      IF b.expires_on<b.manufactured_on THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_receipt_batch SET state='confirmed',confirmed_by=uid,confirmed_at=clock_timestamp(),original_shelf_id=shelf.id,
        manufactured_on=b.manufactured_on,expires_on=b.expires_on,version=version+1 WHERE id=b.id RETURNING * INTO b;
      INSERT INTO biz_inbound_snapshot(receipt_id,sample_id,confirmed_by,confirmed_at,quantity,shelf_id,form_data)
      VALUES(b.id,s.id,uid,b.confirmed_at,b.quantity,shelf.id,jsonb_build_object(
        'formatVersion',1,'inspectionRevision',last_check.revision,'categoryId',category.id,'categoryName',category.name,'ruleVersion',category.version,
        'forms',category.inbound_forms,'sampleVersion',s.version,'name',s.name,'code',s.code,
        'supplierId',s.supplier_id,'supplier',s.supplier,'material',stage_sample_material(s.extra_data,false),
        'manufacturedOn',b.manufactured_on,'expiresOn',b.expires_on));
      IF s.product_code IS NULL THEN
        INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","sampleQrTokens"]','','{"kind":"map"}')
          ON CONFLICT DO NOTHING;
        INSERT INTO gateway_warehouse_fragment(path,entry,body)
          VALUES('["root","sampleQrTokens"]','/'||s.id,to_jsonb(replace(gen_random_uuid()::text,'-','')))
          ON CONFLICT(path,entry) DO UPDATE SET body=CASE WHEN gateway_warehouse_fragment.body#>>'{}' ~ '^[a-f0-9]{32}$'
            THEN gateway_warehouse_fragment.body ELSE excluded.body END RETURNING body#>>'{}' INTO sample_token;
        UPDATE biz_sample SET product_code=coalesce((SELECT code FROM wf_sample_intake_number WHERE sample_id=s.id),
          category.code_prefix||'-'||nextval('biz_unit_code_seq')::text),qr_code='SENCHE:SQ1:'||sample_token,
          version=version+1,updated_at=now() WHERE id=s.id;
      END IF;
      WITH minted AS MATERIALIZED (SELECT category.code_prefix||'-'||nextval('biz_unit_code_seq')::text AS code
        FROM generate_series(1,b.quantity))
      INSERT INTO biz_sample_unit(id,sample_id,shelf_id,status,receipt_batch_id,product_code,qr_code,service_fields)
      SELECT gen_random_uuid()::text,s.id,shelf.id,'stored',b.id,code,'senche://unit/'||code,
        jsonb_build_object('attributes',jsonb_build_object('code',code,'typeId',coalesce(s.extra_data->>'typeId',s.category_id),
          'receivedAt',b.received_at,'shelvedAt',CASE WHEN shelf.id IS NOT NULL THEN b.confirmed_at END)) FROM minted;
    END IF;
  END IF;
  IF b.sample_id IS NOT NULL AND operation IN ('inbound.receipts','inbound.claim') THEN
    INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata)
      SELECT gen_random_uuid()::text,b.sample_id,f.key,jsonb_build_object('kind','receipt','batchId',b.id)
      FROM jsonb_array_elements_text(b.evidence_files) f(key);
  END IF;
  RETURN jsonb_build_object('id',b.id,'receiptBatchId',b.id,'sampleId',b.sample_id,'state',b.state,'version',b.version,'quantity',b.quantity);
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;

CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample, uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; received bigint; pending bigint; isolated bigint; confirmed bigint; legacy bigint:=0;
BEGIN
  SELECT coalesce(sum(quantity),0),
         coalesce(sum(quantity) FILTER (WHERE state IN ('pending','late')),0),
         coalesce(sum(quantity) FILTER (WHERE state='quarantined'),0),
         coalesce(sum(quantity) FILTER (WHERE state='confirmed'),0)
    INTO received,pending,isolated,confirmed
    FROM biz_receipt_batch b WHERE sample_id=s.id AND (state<>'voided' OR EXISTS(
      SELECT FROM biz_receipt_inspection i WHERE i.receipt_id=b.id AND i.outcome='closed'));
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
    'currentStockQuantity',(SELECT count(*) FROM biz_sample_unit u
      WHERE u.sample_id=s.id AND u.status='stored' AND u.deleted_at IS NULL),
    'stockByShelf',(SELECT coalesce(jsonb_agg(to_jsonb(stock) ORDER BY stock."shelfId"),'[]'::jsonb)
      FROM (SELECT u.shelf_id AS "shelfId", count(*) AS quantity, max(b.received_at) AS "receivedAt"
        FROM biz_sample_unit u LEFT JOIN biz_receipt_batch b ON b.id=u.receipt_batch_id
        WHERE u.sample_id=s.id AND u.status='stored' AND u.deleted_at IS NULL AND u.shelf_id IS NOT NULL GROUP BY u.shelf_id) stock),
    'material',stage_sample_material(s.extra_data,false));
END $$;
