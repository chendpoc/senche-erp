import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool } from '@senche/database/database';
import { migrate } from '@senche/database/migrate';

test(
  'receipt ownership, late shelf confirmation, quarantine and per-batch reconciliation',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async (t) => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'inbound_' + randomUUID().replaceAll('-', '');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    t.after(async () => {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    });
    await migrate(pool);
    const client = await pool.connect();
    try {
      await client.query("SET search_path=senche,public; SET senche.client_scope='web'");
      await client.query(`UPDATE sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO gateway_workspace(workspace_id) VALUES ('65bfcd63b4754c74');
      INSERT INTO sys_user(id,name,status) VALUES ('owner','Owner','active'),('stranger','Other','active');
      INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('r1','owner','external_buyer'),('r2','stranger','external_buyer');
      INSERT INTO biz_category(id,name,is_food,code_prefix) VALUES ('cat','Food',true,'FO');
      INSERT INTO biz_shelf(id,code,name,warehouse_id) VALUES ('shelf','S','Shelf','65bfcd63b4754c74');`);
      const command = async (actor: string, op: string, input: Record<string, unknown>) =>
        (
          await client.query('SELECT stage_inbound_v1($1,$2,$3) data', [
            actor,
            'inbound.' + op,
            input,
          ])
        ).rows[0].data;
      const admin = 'system-bootstrap';
      const receipt = await command(admin, 'receipts', { trackingNumber: 'TR1', quantity: 2 });
      assert.equal(receipt.sampleId, null);
      await client.query(`INSERT INTO biz_sample(id,code,status,name,owner_id,category_id,tracking_number) VALUES
      ('sample','S1','pending','Sample','owner','cat','TR1');`);
      const oldToken = 'f'.repeat(32);
      await client.query(
        `INSERT INTO gateway_warehouse_fragment(path,entry,body)
      VALUES ('["root","sampleQrTokens"]','/sample',to_jsonb($1::text))`,
        [oldToken],
      );
      const claim = { receiptBatchId: receipt.id, sampleId: 'sample', version: 1 };
      await assert.rejects(command('stranger', 'claim', claim), /FORBIDDEN/);
      assert.equal((await command('stranger', 'unclaimed', {})).rows.length, 0);
      assert.equal((await command('owner', 'unclaimed', {})).rows.length, 1);
      await command('owner', 'claim', claim);
      const late = await command(admin, 'receipts', { code: 'S1', quantity: 1, state: 'late' });
      const isolated = await command(admin, 'receipts', {
        sampleId: 'sample',
        quantity: 3,
        state: 'quarantined',
      });
      const recon = async () =>
        (await client.query("SELECT stage_inbound_reconciliation('sample') AS summary")).rows[0]
          .summary;
      assert.equal((await recon()).stockedQuantity, 0);
      const stock = async () =>
        (
          await client.query(
            "SELECT stage_sample_projection(s,$1)->'stockByShelf' AS stock FROM biz_sample s WHERE id='sample'",
            [admin],
          )
        ).rows[0].stock;
      assert.deepEqual(await stock(), []);
      const base = { receiptBatchId: receipt.id, version: 2, shelfId: 'shelf' };
      await assert.rejects(
        command(admin, 'confirm', {
          ...base,
          manufacturedOn: '2026-12-01',
          expiresOn: '2025-12-01',
        }),
        /INVALID_ARGUMENT/,
      );
      const dates = { manufacturedOn: '2026-12-01', expiresOn: '2027-12-01' };
      await assert.rejects(
        command(admin, 'confirm', { ...base, ...dates, receiptBatchId: isolated.id, version: 1 }),
        /CONFLICT/,
      );
      await command(admin, 'confirm', base);
      const original = (
        await client.query("SELECT product_code,qr_code FROM biz_sample WHERE id='sample'")
      ).rows[0];
      assert.match(original.product_code, /^FO-/);
      assert.equal(original.qr_code, 'SENCHE:SQ1:' + oldToken);
      await assert.rejects(command(admin, 'confirm', { ...base, ...dates }), /CONFLICT/);
      await command(admin, 'confirm', { ...base, ...dates, receiptBatchId: late.id, version: 1 });
      assert.deepEqual(
        (await client.query("SELECT product_code,qr_code FROM biz_sample WHERE id='sample'"))
          .rows[0],
        original,
      );
      await client.query(
        "INSERT INTO biz_shelf(id,code,name,warehouse_id) VALUES ('shelf2','S2','Shelf 2','65bfcd63b4754c74')",
      );
      await client.query("UPDATE biz_sample_unit SET shelf_id='shelf2' WHERE receipt_batch_id=$1", [
        late.id,
      ]);
      assert.deepEqual(
        (await stock()).map((row: { shelfId: string; quantity: number }) => [
          row.shelfId,
          row.quantity,
        ]),
        [
          ['shelf', 2],
          ['shelf2', 1],
        ],
      );
      assert.deepEqual(await recon(), {
        stockedQuantity: 3,
        currentStockQuantity: 3,
        needsReview: false,
        label: '已核对',
      });
      await client.query("UPDATE biz_sample_unit SET status='scrapped' WHERE receipt_batch_id=$1", [
        late.id,
      ]);
      assert.deepEqual(await recon(), {
        stockedQuantity: 3,
        currentStockQuantity: 2,
        needsReview: false,
        label: '已核对',
      });
      assert.equal((await stock()).length, 1);
      await client.query("UPDATE biz_sample_unit SET status='voided' WHERE receipt_batch_id=$1", [
        late.id,
      ]);
      assert.equal((await recon()).stockedQuantity, 2);
      await client.query(
        "INSERT INTO biz_sample_unit(id,sample_id,status) VALUES('legacy','sample','stored')",
      );
      assert.equal((await recon()).needsReview, true);
      // Fields here are those written by mintUnit, shelveLateUnit and the
      // warehouse snapshot codec. An unmatched old unit cannot create credit.
      await client.query(`DELETE FROM biz_sample_unit WHERE id='legacy';
      INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES
        ('["state","receipts"]','r1','{"id":"r1","sampleId":"sample","receivedAt":"t1","shelfId":"shelf","quantity":1}'),
        ('["state","arrivals"]','a1','{"id":"a1","sampleId":"sample","receivedAt":"t2","evidenceRef":"proof","quantity":3}');
      INSERT INTO biz_sample_unit(id,sample_id,shelf_id,status,service_fields) VALUES
        ('old','sample','shelf','returned','{"attributes":{"receivedAt":"t1"}}'),
        ('ap','sample',null,'pendingShelf','{"attributes":{"arrivalId":"a1","arrivalKind":"replacement","receivedAt":"t2"}}'),
        ('ax','sample',null,'quarantined','{"attributes":{"arrivalId":"a1","arrivalKind":"excess","receivedAt":"t2"}}'),
        ('ar','sample','shelf','scrapped','{"attributes":{"arrivalId":"a1","arrivalKind":"replacement","receivedAt":"t2","shelvedAt":"t3"}}');`);
      assert.deepEqual(await recon(), {
        stockedQuantity: 4,
        currentStockQuantity: 2,
        needsReview: false,
        label: '已核对',
      });
      await client.query(
        "INSERT INTO biz_sample_unit(id,sample_id,shelf_id,status,service_fields) SELECT 'extra',sample_id,shelf_id,status,service_fields FROM biz_sample_unit WHERE id='old'",
      );
      assert.equal((await recon()).stockedQuantity, 4);
      assert.equal((await recon()).needsReview, true);
      await client.query("DELETE FROM biz_sample_unit WHERE id IN ('old','extra','ar')");
      assert.equal((await recon()).stockedQuantity, 2);
      assert.equal((await recon()).needsReview, true);
      // Rules are rechecked after registration; only a successful confirmation freezes the form.
      const extra = await command(admin, 'receipts', { sampleId: 'sample', quantity: 1 });
      const payload = { receiptBatchId: extra.id, version: extra.version, shelfId: 'shelf' };
      await client.query("SELECT stage_master_v1($1,'master.categories.update',$2)", [
        admin,
        { id: 'cat', version: 1, inboundForms: ['spec'] },
      ]);
      const preview = await command(admin, 'batches', { sampleId: 'sample' });
      assert.deepEqual(preview.missingFields, ['产品规格参数']);
      await assert.rejects(command(admin, 'confirm', payload), /INVALID_ARGUMENT/);
      const snapshot = async () =>
        (
          await client.query('SELECT form_data FROM biz_inbound_snapshot WHERE receipt_id=$1', [
            extra.id,
          ])
        ).rows;
      assert.equal((await snapshot()).length, 0);
      await client.query(
        "UPDATE biz_sample SET extra_data=extra_data||jsonb_build_object('product_parameters','A') WHERE id='sample'",
      );
      await command(admin, 'confirm', payload);
      await assert.rejects(command(admin, 'confirm', payload), /CONFLICT/);
      await client.query(
        "UPDATE biz_sample SET extra_data=extra_data||jsonb_build_object('product_parameters','B') WHERE id='sample'",
      );
      const frozen = await snapshot();
      assert.equal(frozen.length, 1);
      assert.equal(frozen[0].form_data.material.parameters, 'A');
      assert.equal(frozen[0].form_data.ruleVersion, 2);
    } finally {
      client.release();
    }
  },
);
