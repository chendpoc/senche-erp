import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('meetings isolate rosters, retry safely and require complete review', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async db => {
    await migrate(db);
    await db.query(`
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('admin','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING;
      INSERT INTO senche.biz_sample(id,code,name,status,extra_data) VALUES
        ('d1','a','试样','pending','{"sample_quantity":3}'),('d2','b','试样2','draft','{}')`);
    let seq = 0;
    const call = async (op: string, body = {}, key = 'request-' + ++seq, ws = 'ws') =>
      (await db.query("SELECT senche.stage_material_v1($1,'system-bootstrap','miniprogram',$2,$3,$4,CASE WHEN $4::text IS NULL THEN NULL ELSE repeat('a',64) END) AS answer",
        [ws, op, body, /\.(list|get)$/.test(op) ? null : key])).rows[0].answer;
    assert.equal((await call('workbench.todo.list')).receive[0].remainingQuantity, 3);
    const draft = { name: '产品会', scheduledAt: '2027-01-01 12:00', ownerId: 'system-bootstrap' };
    const { id } = await call('meetings.create', draft, 'first');
    assert.equal((await call('meetings.create', draft, 'first')).id, id);
    const other = await call('meetings.create', draft);
    assert.equal((await call('meetings.list', { pageSize: 1 })).hasMore, true);
    await assert.rejects(call('meetings.get', { id }, 'read', 'other'), /NOT_FOUND|FORBIDDEN/);
    await assert.rejects(call('meetings.start', { id, version: 1 }), /INVALID_ARGUMENT/);
    assert.equal((await call('meetings.candidates.list', { id })).rows.length, 2);
    const add = { id, version: 1, sampleIds: ['d1', 'd2'] };
    assert.equal((await call('meetings.add', add)).totalCount, 2);
    await assert.rejects(call('meetings.add', add), /VERSION_CONFLICT/);
    assert.equal((await call('meetings.get', { id: other.id })).rows.length, 0);
    await call('meetings.reorder', { id, version: 2, sampleIds: ['d2', 'd1'] });
    assert.equal((await call('meetings.get', { id })).rows[0].sampleId, 'd2');
    await call('meetings.start', { id, version: 3 });
    await assert.rejects(call('meetings.clear', { id, version: 4 }), /VERSION_CONFLICT/);
    const review = { id, version: 4, sampleId: 'd1', decision: 'selected' };
    await call('meetings.review', review);
    await assert.rejects(call('meetings.review', { ...review, version: 5 }), /VERSION_CONFLICT/);
    await assert.rejects(call('meetings.finish', { id, version: 5 }), /INVALID_ARGUMENT/);
    await call('meetings.review', { ...review, version: 5, sampleId: 'd2' });
    assert.equal((await call('meetings.finish', { id, version: 6 })).status, 'finished');
    assert.equal((await call('meetings.get', { id })).reviewedCount, 2);
    await call('meetings.cancel', { id: other.id, version: 1 });
    assert.equal((await call('meetings.list')).total, 1);
    await db.query("UPDATE senche.sys_user_role SET deleted_at=now() WHERE user_id='system-bootstrap'");
    await assert.rejects(call('meetings.create', draft, 'first'), /FORBIDDEN/);
  });
});
