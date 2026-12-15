import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('receipt and confirmation notes appear in the sample workspace timeline once', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (db) => {
    await migrate(db);
    const workspace = '65bfcd63b4754c74';
    await db.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.biz_category(id,name,code_prefix) VALUES ('cat','杯壶','CUP');
      INSERT INTO senche.biz_shelf(id,code,name,warehouse_id) VALUES ('shelf','A-01','A 区 01','${workspace}');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,delivery_mode,extra_data)
        VALUES ('sample','S-1','保温杯','pending','system-bootstrap','cat','courier','{"sample_quantity":2,"submitterId":"system-bootstrap"}');`);
    async function act(operation: string, input: Record<string, unknown>, key?: string, actor = 'system-bootstrap') {
      const result = await db.query(
        'SELECT senche.stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS data',
        [
          workspace,
          actor,
          'web',
          operation,
          input,
          key ?? null,
          key ? createHash('sha256').update(JSON.stringify(input)).digest('hex') : null,
        ],
      );
      return result.rows[0].data;
    }

    await db.query(`INSERT INTO senche.sys_user(id,name,status) VALUES ('buyer','买手','active');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('buyer-role','buyer','internal_buyer');
      UPDATE senche.biz_sample SET owner_id='buyer' WHERE id='sample'`);
    const input = { sampleId: 'sample', quantity: 1, state: 'pending', note: '外包装已复核' };
    const received = await act('inbound.receipts', input, 'receive-once');
    assert.equal(received.audit.note, '外包装已复核');
    assert.deepEqual(await act('inbound.receipts', input, 'receive-once'), received);
    let detail = await act('samples.detail', { id: 'sample', workspace: 'true' });
    assert.equal(detail.timeline.length, 1);
    assert.equal(detail.timeline[0].action, 'inbound.receipts');
    assert.equal(detail.timeline[0].detail.note, '外包装已复核');
    assert.equal(detail.batches.length, 1);

    const batch = { receiptBatchId: received.id, version: received.version };
    await assert.rejects(act('inbound.confirm', batch, 'unchecked'), /INVALID_ARGUMENT/);
    const failed = await act('inbound.inspect', { ...batch, outcome: 'failed', reason: '破损' }, 'fail');
    await assert.rejects(act('inbound.confirm', { ...batch, version: failed.version }, 'failed'), /INVALID_ARGUMENT/);
    await assert.rejects(act('inbound.inspect', { ...batch, version: failed.version, outcome: 'passed', evidenceFiles: ['unknown-upload'] }, 'bad-file'), /FORBIDDEN/);
    const passed = await act('inbound.inspect', { ...batch, version: failed.version, outcome: 'passed' }, 'pass');
    const history = (await act('inbound.batches', { sampleId: 'sample' })).rows[0].inspections;
    assert.deepEqual(history.map((row: { outcome: string }) => row.outcome), ['failed', 'passed']);
    await assert.rejects(act('inbound.confirm', { ...batch, version: passed.version }, 'draft'), /INVALID_ARGUMENT/);
    await db.query(`INSERT INTO senche.sys_user(id,name,dept_id,status) VALUES ('operator','仓管','root','active');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('op','operator','warehouse_operator')`);
    await assert.rejects(act('inbound.submitReview', {sampleId:'sample',version:detail.sample.version},'op-submit','operator'), /FORBIDDEN/);
    await act('inbound.submitReview', { sampleId: 'sample', version: detail.sample.version }, 'submit', 'buyer');
    const first = { ...batch, version: passed.version };
    await assert.rejects(act('inbound.confirm', first, 'default', 'buyer'), /FORBIDDEN/);
    await db.query("UPDATE senche.sys_user_role SET inbound_confirm=true WHERE id='buyer-role'");
    await assert.rejects(act('inbound.confirm', first, 'delegated', 'buyer'), /FORBIDDEN/);
    const pending = await act('samples.detail', { id: 'sample', workspace: 'true' });
    assert.equal(pending.sample.reviewStatus, 'pending');
    const queue = () => act('samples.list', { status: 'review_pending', submitterId: 'system-bootstrap' });
    assert.equal((await queue()).rows[0].id, 'sample');
    assert.equal(pending.sample.currentStockQuantity, 0);
    await db.query(`UPDATE senche.biz_category SET inbound_forms='["price"]' WHERE id='cat'`);
    // Even categories previously configured for price can admit an inspected batch without a quote.
    const other = await act('inbound.receipts', input, 'second');
    const confirmed = await act('inbound.confirm', {
      receiptBatchId: received.id,
      version: passed.version,
    }, 'confirm-once');
    assert.equal(confirmed.audit.shelfId, null);
    detail = await act('samples.detail', { id: 'sample', workspace: 'true' });
    assert.equal(detail.timeline.length, 6);
    assert.equal(detail.timeline[0].action, 'inbound.confirm');
    assert.equal(detail.timeline[0].detail.shelfId, null);
    assert.equal(detail.sample.status, 'stored');
    assert.equal(detail.sample.reviewStatus, 'approved');
    assert.deepEqual((await queue()).rows, []);
    assert.equal(detail.sample.actualReceivedQuantity, 2);
    assert.equal(detail.sample.receivedQuantity, 1);
    assert.equal(detail.sample.currentStockQuantity, 1);
    assert.deepEqual(detail.sample.stockByShelf, []);
    const assign = { ...batch, version: confirmed.version, shelfId: 'shelf' };
    await assert.rejects(act('inbound.assignShelf', { ...assign, shelfId: 'invalid' }, 'bad'), /INVALID_ARGUMENT/);
    await assert.rejects(act('inbound.assignShelf', assign, 'location', 'buyer'), /FORBIDDEN/);
    const assigned = await act('inbound.assignShelf', assign, 'assign');
    assert.deepEqual(await act('inbound.assignShelf', assign, 'assign'), assigned);
    await assert.rejects(act('inbound.assignShelf', assign, 'again'), /CONFLICT_VERSION_MISMATCH/);
    detail = await act('samples.detail', { id: 'sample', workspace: 'true' });
    assert.equal(detail.sample.currentStockQuantity, 1);
    assert.equal(detail.sample.stockByShelf[0].quantity, 1);
    assert.equal(detail.sample.stockByShelf[0].shelfId, 'shelf');
    assert.deepEqual((await db.query('SELECT shelf_id FROM senche.biz_inbound_snapshot')).rows, [{ shelf_id: null }]);
    const bad = await act('inbound.inspect', { receiptBatchId: other.id, version: 1, outcome: 'failed', reason: '破损' }, 'bad-2');
    await act('inbound.inspect', { receiptBatchId: other.id, version: bad.version, outcome: 'closed', reason: '退回' }, 'close');
    await assert.rejects(act('inbound.inspect', { receiptBatchId: other.id, version: 3, outcome: 'passed' }, 'closed'), /INVALID_ARGUMENT/);
    const third = await act('inbound.receipts', input, 'third');
    await db.query(`INSERT INTO senche.biz_material_upload(id,actor_id,object_key,staging_key,mime,bytes,status) VALUES
      ('report','system-bootstrap','report.pdf','report-stage','application/pdf',12,'ready'),
      ('foreign-report','buyer','foreign.pdf','foreign-stage','application/pdf',10,'ready')`);
    const inspection = { receiptBatchId: third.id, version: 1, outcome: 'passed' };
    await assert.rejects(act('inbound.inspect', { ...inspection, evidenceFiles: ['foreign.pdf'] }, 'foreign-report'), /FORBIDDEN/);
    await act('inbound.inspect', { ...inspection, evidenceFiles: ['report.pdf'] }, 'pass-3');
    const batches = (await act('inbound.batches', { sampleId: 'sample' })).rows;
    assert.deepEqual(batches.find((r: { id: string }) => r.id === third.id).inspections[0].evidenceFiles, ['report.pdf']);
    const confirmThird = { receiptBatchId: third.id, version: 2 };
    await assert.rejects(act('inbound.confirm', { receiptBatchId: other.id, version: 3 }, 'closed-confirm'), /CONFLICT_VERSION_MISMATCH/);
    const final = await act('inbound.confirm', confirmThird, 'third-confirm', 'buyer');
    assert.equal(final.audit.firstApproval, false);
    assert.deepEqual(await act('inbound.confirm', confirmThird, 'third-confirm', 'buyer'), final);
    detail = await act('samples.detail', { id: 'sample', workspace: 'true' });
    assert.equal(detail.sample.reviewStatus, 'approved');
    assert.equal(detail.sample.actualReceivedQuantity, 3);
    assert.equal(detail.sample.currentStockQuantity, 2);
    assert.equal(detail.sample.stockByShelf[0].quantity, 1);
    const form = 'inbound.premeeting.submit';
    const list = (actor: string) => act('inbound.premeeting.list', { sampleId: 'sample' }, undefined, actor);
    const risk = { sampleId: 'sample', kind: 'risk', fields: { qualified: false, risk: true } };
    await assert.rejects(act(form, risk, 'missing-risk', 'buyer'), /INVALID_ARGUMENT/);
    const filled = { ...risk, fields: { ...risk.fields, missing: '证照', details: '证照待复核' } };
    await act(form, filled, 'buyer-risk', 'buyer');
    await act(form, filled, 'admin-risk');
    assert.equal((await list('buyer')).rows.length, 1);
    assert.equal((await list('system-bootstrap')).rows.length, 2);
    const quote = { sampleId: 'sample', kind: 'quote', fields: { party: '甲', unitPrice: 2, unit: '件' } };
    await assert.rejects(act(form, quote, 'missing-tax', 'buyer'), /INVALID_ARGUMENT/);
    await act(form, { ...quote, fields: { ...quote.fields, taxIncluded: false } }, 'quote', 'buyer');
    assert.equal((await list('buyer')).rows.find((r: { kind: string }) => r.kind === 'quote').fields.currency, 'CNY');
  });
});
