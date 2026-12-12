CREATE TABLE biz_receipt_batch (
  id text PRIMARY KEY,
  sample_id text REFERENCES biz_sample,
  tracking_number text,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  state text NOT NULL CHECK (state IN ('pending','late','quarantined','confirmed','voided')),
  note text NOT NULL DEFAULT '',
  evidence_files jsonb NOT NULL DEFAULT '[]',
  received_by text NOT NULL REFERENCES sys_user,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_by text REFERENCES sys_user,
  confirmed_at timestamptz,
  original_shelf_id text REFERENCES biz_shelf,
  manufactured_on date,
  expires_on date,
  version integer NOT NULL DEFAULT 1,
  CHECK (sample_id IS NOT NULL OR tracking_number IS NOT NULL),
  CHECK (state <> 'confirmed' OR num_nonnulls(sample_id,confirmed_by,confirmed_at,original_shelf_id)=4)
);
CREATE INDEX biz_receipt_batch_sample ON biz_receipt_batch(sample_id,received_at);
CREATE INDEX biz_receipt_batch_unclaimed ON biz_receipt_batch(tracking_number) WHERE sample_id IS NULL;
CREATE SEQUENCE biz_unit_code_seq;
ALTER TABLE biz_sample ADD COLUMN product_code text UNIQUE, ADD COLUMN qr_code text UNIQUE;
ALTER TABLE biz_sample_unit
  ADD COLUMN receipt_batch_id text REFERENCES biz_receipt_batch,
  ADD COLUMN product_code text UNIQUE,
  ADD COLUMN qr_code text UNIQUE;
CREATE INDEX biz_unit_batch ON biz_sample_unit(receipt_batch_id) WHERE receipt_batch_id IS NOT NULL;

INSERT INTO sys_menu(id,parent_id,name,type,client_scope) VALUES
 ('inbound:receive','sample:list:view','收样登记','action','both'),
 ('inbound:confirm','sample:list:view','确认入库','action','both'),
 ('inbound:claim','sample:list:view','认领包裹','action','both');
INSERT INTO sys_role_menu(id,role_id,menu_id)
SELECT r.id||'/'||m.id,r.id,m.id FROM sys_role r CROSS JOIN sys_menu m
WHERE m.id IN ('inbound:receive','inbound:confirm','inbound:claim')
AND (r.id IN ('super_admin','warehouse_manager','warehouse_operator') OR
     (r.id IN ('external_buyer','internal_buyer') AND m.id='inbound:claim'));

-- Match historical plain receipts by the original receipt time and shelf. A unit
-- cannot prove two receipts. Ambiguous historic groups are sent for review.
CREATE FUNCTION stage_inbound_reconciliation(sid text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
 WITH units AS (
   SELECT *,service_fields->'attributes' a FROM biz_sample_unit WHERE sample_id=sid AND deleted_at IS NULL
 ), original AS (
   SELECT body->>'receivedAt' at_time,body->>'shelfId' shelf,
          CASE WHEN body->>'quantity' ~ '^[0-9]{1,8}$' THEN (body->>'quantity')::int END qty
   FROM gateway_warehouse_fragment WHERE path='["state","receipts"]' AND entry<>'' AND body->>'sampleId'=sid
   UNION ALL
   SELECT s.extra_data#>>'{onsiteWorkflow,receipt,at}',s.extra_data#>>'{onsiteWorkflow,stock,shelfId}',
     CASE WHEN s.extra_data#>>'{onsiteWorkflow,stock,quantity}' ~ '^[0-9]{1,8}$'
       THEN (s.extra_data#>>'{onsiteWorkflow,stock,quantity}')::int END
   FROM biz_sample s WHERE s.id=sid AND jsonb_typeof(s.extra_data#>'{onsiteWorkflow,stock}')='object'
 ), historical_receipts AS (
   SELECT at_time,shelf,sum(qty) qty,count(*) n FROM original GROUP BY at_time,shelf
 ), historical_units AS (
   SELECT a->>'receivedAt' at_time,coalesce(a->>'originalShelfId',shelf_id) shelf,count(*) n,
     count(*) FILTER (WHERE status IN ('stored','consumed','returned','scrapped')) credited
   FROM units WHERE receipt_batch_id IS NULL AND a->>'arrivalId' IS NULL
   GROUP BY a->>'receivedAt',coalesce(a->>'originalShelfId',shelf_id)
 ), original_balance AS (
   SELECT CASE WHEN r.n=1 AND r.qty>=0 THEN least(r.qty,coalesce(u.credited,0)) ELSE 0 END credited,
     r.n IS DISTINCT FROM 1::bigint OR r.qty IS NULL OR r.at_time IS NULL OR r.shelf IS NULL OR
       coalesce(u.n,0)<>r.qty AS review
   FROM historical_receipts r FULL JOIN historical_units u USING(at_time,shelf)
 ), arrivals AS (
   SELECT body->>'id' id, body->>'evidenceRef' evidence, body->>'receivedAt' at_time,
     CASE WHEN body->>'quantity' ~ '^[0-9]{1,8}$' THEN (body->>'quantity')::int END qty
   FROM gateway_warehouse_fragment WHERE path='["state","arrivals"]' AND entry<>'' AND body->>'sampleId'=sid
 ), late_units AS (
   SELECT a->>'arrivalId' id,a->>'receivedAt' at_time,count(*) n,
     count(*) FILTER (WHERE status IN ('stored','consumed','returned','scrapped') AND a->>'shelvedAt' IS NOT NULL
       AND a->>'arrivalKind'='replacement') credited,
     bool_or(status IN ('stored','consumed','returned','scrapped') AND (a->>'shelvedAt' IS NULL OR a->>'arrivalKind' IS DISTINCT FROM 'replacement')) broken
   FROM units WHERE receipt_batch_id IS NULL AND a->>'arrivalId' IS NOT NULL GROUP BY a->>'arrivalId',a->>'receivedAt'
 ), late_balance AS (
   SELECT CASE WHEN r.evidence<>'' AND r.qty>=0 THEN least(r.qty,coalesce(u.credited,0)) ELSE 0 END credited,
     coalesce(r.evidence,'')='' OR r.qty IS NULL OR r.qty<>coalesce(u.n,0) OR coalesce(u.broken,false) AS review
   FROM arrivals r FULL JOIN late_units u USING(id,at_time)
 ), batches AS (
   SELECT b.id,b.quantity,count(u.id) n,count(u.id) FILTER (WHERE u.status IN ('stored','consumed','returned','scrapped')) credited
   FROM biz_receipt_batch b LEFT JOIN units u ON u.receipt_batch_id=b.id
   WHERE b.sample_id=sid AND b.state='confirmed' GROUP BY b.id
 ), totals AS (
   SELECT coalesce((SELECT sum(credited) FROM original_balance),0)+coalesce((SELECT sum(credited) FROM late_balance),0)+
     coalesce((SELECT sum(least(credited,quantity)) FROM batches),0) stocked,
     (SELECT count(*) FROM units WHERE status='stored') available,
     EXISTS(SELECT FROM original_balance WHERE review) OR EXISTS(SELECT FROM late_balance WHERE review)
     OR EXISTS(SELECT FROM batches WHERE n<>quantity)
     OR EXISTS(SELECT FROM biz_sample s WHERE s.id=sid AND (s.extra_data#>>'{onsiteWorkflow,receipt,reviewReason}'<>''
       OR (s.status='stored' AND NOT EXISTS(SELECT FROM original) AND NOT EXISTS(SELECT FROM batches))))
     AS review
 )
 SELECT jsonb_build_object('stockedQuantity',stocked,'currentStockQuantity',available,'needsReview',review,
     'label',CASE WHEN review THEN '待核对' ELSE '已核对' END) FROM totals;
$$;

CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb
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
BEGIN
  CASE operation
    WHEN 'inbound.receipts' THEN permission:='inbound:receive'; allowed:=ARRAY['sampleId','code','trackingNumber','quantity','state','note','evidenceFiles'];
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
    SELECT coalesce(jsonb_agg(CASE WHEN stage_sample_blind(uid) THEN to_jsonb(v)-ARRAY['received_by','confirmed_by','note','evidence_files','tracking_number'] ELSE to_jsonb(v) END ORDER BY v.id),'[]') INTO result FROM (
      SELECT batch.* FROM biz_receipt_batch batch WHERE batch.id>coalesce(input->>'after','') AND (
        (operation='inbound.batches' AND batch.sample_id=sid) OR
        (operation='inbound.unclaimed' AND batch.sample_id IS NULL AND (tracking IS NULL OR batch.tracking_number=tracking)
         AND (batch.received_by=uid OR EXISTS(SELECT FROM stage_sample_grants(uid,'inbound:receive') WHERE data_scope='ALL')
           OR EXISTS(SELECT FROM biz_sample x WHERE x.archived_at IS NULL AND x.tracking_number=batch.tracking_number AND stage_sample_visible(uid,x,permission)))))
      ORDER BY batch.id LIMIT cap) v;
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
        coalesce(input->>'state','pending'),coalesce(input->>'note',''),coalesce(input->'evidenceFiles','[]'),uid) RETURNING * INTO b;
  ELSE
    IF coalesce(input->>'version','') !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    expected:=(input->>'version')::int;
    SELECT * INTO b FROM biz_receipt_batch WHERE id=input->>'receiptBatchId' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT x.* INTO s FROM biz_sample x WHERE x.id=CASE WHEN operation='inbound.claim' THEN sid ELSE b.sample_id END
      AND x.archived_at IS NULL AND stage_sample_visible(uid,x,permission) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF b.version<>expected THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    IF operation='inbound.claim' THEN
      IF b.sample_id IS NOT NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      IF b.tracking_number IS DISTINCT FROM s.tracking_number AND NOT EXISTS(
        SELECT FROM stage_sample_grants(uid,'inbound:receive') WHERE data_scope='ALL')
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      UPDATE biz_receipt_batch SET sample_id=s.id,version=version+1 WHERE id=b.id RETURNING * INTO b;
    ELSE
      IF b.state NOT IN ('pending','late') THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      SELECT * INTO category FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND OR nullif(btrim(category.code_prefix),'') IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      SELECT * INTO shelf FROM biz_shelf WHERE id=input->>'shelfId' AND enabled AND deleted_at IS NULL
        AND warehouse_id=(SELECT workspace_id FROM gateway_workspace WHERE singleton) FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF category.is_food AND NOT (input ? 'manufacturedOn' AND input ? 'expiresOn') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF (input ? 'manufacturedOn')<>(input ? 'expiresOn') OR (input->>'manufacturedOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR (input->>'expiresOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      b.manufactured_on:=(input->>'manufacturedOn')::date;
      b.expires_on:=(input->>'expiresOn')::date;
      IF b.expires_on<b.manufactured_on THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_receipt_batch SET state='confirmed',confirmed_by=uid,confirmed_at=clock_timestamp(),original_shelf_id=shelf.id,
        manufactured_on=b.manufactured_on,expires_on=b.expires_on,version=version+1 WHERE id=b.id RETURNING * INTO b;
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
          'receivedAt',b.received_at,'shelvedAt',b.confirmed_at)) FROM minted;
    END IF;
  END IF;
  RETURN jsonb_build_object('id',b.id,'receiptBatchId',b.id,'sampleId',b.sample_id,'state',b.state,'version',b.version,'quantity',b.quantity);
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb),stage_inbound_reconciliation(text) FROM PUBLIC;
