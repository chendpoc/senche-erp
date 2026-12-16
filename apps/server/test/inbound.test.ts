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
      const claimed = await command('owner', 'claim', claim);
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
      const projection = async () =>
        (
          await client.query(
            "SELECT stage_sample_projection(s,$1) AS data FROM biz_sample s WHERE id='sample'",
            [admin],
          )
        ).rows[0].data;
      const pending = await projection();
      assert.equal(pending.inventoryStatus, 'not_stocked');
      assert.equal(pending.receivedQuantity, 0);
      assert.equal(pending.actualReceivedQuantity, 6);
      assert.equal(pending.pendingInboundQuantity, 3);
      assert.equal(pending.quarantinedQuantity, 3);
      const inspected = async (id: string, version: number) => {
        const result = await command(admin, 'inspect', {
          receiptBatchId: id,
          version,
          outcome: 'passed',
        });
        return { receiptBatchId: id, version: result.version, shelfId: 'shelf' };
      };
      await command(admin, 'submitReview', { sampleId: 'sample', version: pending.version });
      const base = await inspected(receipt.id, claimed.version);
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
      const stored = await projection();
      assert.equal(stored.inventoryStatus, 'stored');
      assert.equal(stored.receivedQuantity, 2);
      assert.equal(stored.actualReceivedQuantity, 6);
      assert.equal(stored.stockedQuantity, 2);
      assert.equal(stored.pendingInboundQuantity, 1);
      const original = (
        await client.query("SELECT product_code,qr_code FROM biz_sample WHERE id='sample'")
      ).rows[0];
      assert.match(original.product_code, /^FO-/);
      assert.equal(original.qr_code, 'SENCHE:SQ1:' + oldToken);
      await assert.rejects(command(admin, 'confirm', { ...base, ...dates }), /CONFLICT/);
      await command(admin, 'confirm', { ...(await inspected(late.id, late.version)), ...dates });
      assert.deepEqual(
        (await client.query("SELECT product_code,qr_code FROM biz_sample WHERE id='sample'"))
          .rows[0],
        original,
      );
      await client.query(
        "INSERT INTO biz_shelf(id,code,name,warehouse_id) VALUES ('shelf2','S2','Shelf 2','65bfcd63b4754c74')",
      );
      const update = async (input: Record<string, unknown>) =>
        (
          await client.query('SELECT stage_sample_update_v1($1,$2) data', [
            admin,
            { id: 'sample', ...input },
          ])
        ).rows[0].data;
      const units = (
        await client.query("SELECT stage_samples_v1($1,'samples.detail',$2) data", [
          admin,
          { id: 'sample', fromShelfId: 'shelf' },
        ])
      ).rows[0].data;
      assert.equal(units.length, 3);
      const unitId = (
        await client.query('SELECT id FROM biz_sample_unit WHERE receipt_batch_id=$1', [late.id])
      ).rows[0].id;
      const movement = {
        version: (await projection()).version,
        move: { fromShelfId: 'shelf', shelfId: 'shelf2', unitIds: [unitId] },
      };
      await assert.rejects(
        update({ ...movement, move: { ...movement.move, unitIds: [unitId, 'wrong'] } }),
        /CONFLICT/,
      );
      assert.deepEqual((await update(movement)).audit.unitIds, [unitId]);
      await assert.rejects(update(movement), /CONFLICT/);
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
      const payload = await inspected(extra.id, extra.version);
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
      const edit = await update({ version: (await projection()).version, quantity: 100 });
      assert.equal(edit.audit.after.quantity, 100);
      await client.query(`INSERT INTO biz_sample(id,code,status,name,owner_id,category_id,extra_data)
        VALUES('hundred','S100','pending','Split receipts','owner','cat','{"sample_quantity":100,"product_parameters":"A"}')`);
      const summary = async () =>
        (
          await client.query(
            "SELECT stage_sample_projection(s,$1) AS data FROM biz_sample s WHERE id='hundred'",
            [admin],
          )
        ).rows[0].data;
      const receive = async (quantity: number) =>
        command(admin, 'receipts', { sampleId: 'hundred', quantity });
      const confirm = async (batch: { id: string; version: number }) =>
        command(admin, 'confirm', await inspected(batch.id, batch.version));
      const first = await receive(30),
        second = await receive(50);
      const registered = await summary();
      assert.equal(registered.actualReceivedQuantity, 80);
      assert.equal(registered.remainingQuantity, 20);
      assert.equal(registered.receivedQuantity, 0);
      assert.deepEqual(registered.stockByShelf, []);
      await command(admin, 'submitReview', { sampleId: 'hundred', version: registered.version });
      await confirm(first);
      assert.equal((await summary()).pendingInboundQuantity, 50);
      await confirm(second);
      const before = await summary();
      const closure = {
        id: 'hundred',
        version: before.version,
        shortClose: { actualReceivedQuantity: 80, reason: '本批结束' },
      };
      await update(closure);
      await assert.rejects(update(closure), /CONFLICT/);
      const supplement = await receive(5);
      assert.equal(supplement.state, 'late');
      assert.equal((await summary()).stockByShelf[0].quantity, 80);
      await confirm(supplement);
      const after = await summary();
      assert.equal(after.shortClose.gap, 20);
      assert.equal(after.actualReceivedQuantity, 85);
      assert.equal(after.stockByShelf[0].quantity, 85);
      assert.equal(after.receivedQuantity, 85);
    } finally {
      client.release();
    }
  },
);
