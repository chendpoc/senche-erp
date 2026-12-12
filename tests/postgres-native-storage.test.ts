import assert from 'node:assert/strict';
import test from 'node:test';
import { transaction } from '../packages/database/src/database.ts';
import { writeFingerprint } from '../packages/database/src/stage-write.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { bindDatabaseWorkspace } from '../packages/database/src/workspace.ts';
import { withIsolatedPg } from './helpers/postgres.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';

async function call(tx: Parameters<Parameters<typeof transaction>[1]>[0], actor: string, operation: string, input: Record<string, unknown>, key: string | null = null) {
  await tx.query('SAVEPOINT call_operation');
  try {
    const result = await tx.query<{ data: Record<string, unknown> }>(
      'SELECT stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS data',
      [testWorkspaceId, actor, 'web', operation, input, key, key ? writeFingerprint(input) : null],
    );
    await tx.query('RELEASE SAVEPOINT call_operation');
    return result.rows[0].data;
  } catch (error) {
    await tx.query('ROLLBACK TO SAVEPOINT call_operation');
    await tx.query('RELEASE SAVEPOINT call_operation');
    throw error;
  }
}

test('native upload states enforce readiness, ownership and failed-upload invisibility', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    await transaction(pool, async (tx) => {
      await bindDatabaseWorkspace(tx, testWorkspaceId);
      await tx.query("INSERT INTO sys_user(id,name,status) VALUES('owner','Owner','active'),('other','Other','active')");
      await tx.query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES('owner-role','owner','internal_buyer'),('other-role','other','internal_buyer')");
      await assert.rejects(call(tx, 'owner', 'uploads.allocate',
        { mime: 'image/png', bytes: 8, sample_id: null }, 'legacy-upload'), /INVALID_ARGUMENT/);
      const legacyRows = await tx.query("SELECT count(*)::int AS count FROM biz_material_upload WHERE actor_id='owner'");
      assert.equal(legacyRows.rows[0].count, 0);
      const allocated = await call(tx, 'owner', 'uploads.allocate', { mime: 'image/png', bytes: 8, content_digest: 'f'.repeat(64) }, 'upload-one');
      assert.equal(allocated.status, 'pending');
      const replay = await call(tx, 'owner', 'uploads.allocate', { mime: 'image/png', bytes: 8, content_digest: 'f'.repeat(64) }, 'upload-one');
      assert.equal(replay.id, allocated.id);
      assert.equal(replay.object_key, undefined);
      await assert.rejects(call(tx, 'owner', 'uploads.allocate', {
        mime: 'image/png', bytes: 8, content_digest: 'a'.repeat(64),
      }, 'upload-one'), /IDEMPOTENCY_CONFLICT/);
      await assert.rejects(call(tx, 'owner', 'uploads.download', { object_key: allocated.object_key }), /FORBIDDEN/);

      const fileId = 'cloud://isolated-env/material/one.png';
      const completed = await call(tx, 'owner', 'uploads.complete', { object_key: allocated.object_key, file_id: fileId }, 'complete-one');
      assert.equal(completed.status, 'ready');
      assert.equal(completed.object_key, fileId);
      assert.deepEqual(await call(tx, 'owner', 'uploads.allocate',
        { mime: 'image/png', bytes: 8, content_digest: 'f'.repeat(64) }, 'upload-one'), completed);
      await assert.rejects(call(tx, 'owner', 'uploads.abort', { object_key: allocated.object_key }, 'abort-ready'), /NOT_FOUND/);
      const downloaded = await call(tx, 'owner', 'uploads.download', { object_key: fileId });
      assert.equal(downloaded.object_key, fileId);
      await assert.rejects(call(tx, 'other', 'uploads.download', { object_key: fileId }), /FORBIDDEN/);
      const stored = await tx.query('SELECT status,file_id,staging_key FROM biz_material_upload WHERE object_key=$1', [fileId]);
      assert.deepEqual(stored.rows[0], { status: 'ready', file_id: fileId, staging_key: allocated.object_key });

      const failed = await call(tx, 'owner', 'uploads.allocate', { mime: 'application/pdf', bytes: 8, content_digest: 'f'.repeat(64) }, 'upload-two');
      await call(tx, 'owner', 'uploads.abort', { object_key: failed.object_key }, 'abort-two');
      const retried = await call(tx, 'owner', 'uploads.allocate',
        { mime: 'application/pdf', bytes: 8, content_digest: 'f'.repeat(64) }, 'upload-two');
      assert.notEqual(retried.object_key, failed.object_key);
      await tx.query("UPDATE biz_material_upload SET created_at=clock_timestamp()-interval '3 minutes' WHERE id=$1", [retried.id]);
      const reclaimed = await call(tx, 'owner', 'uploads.allocate',
        { mime: 'application/pdf', bytes: 8, content_digest: 'f'.repeat(64) }, 'upload-two');
      assert.notEqual(reclaimed.object_key, retried.object_key);
      await assert.rejects(call(tx, 'owner', 'uploads.complete', {
        object_key: retried.object_key, file_id: 'cloud://fixtures/stale',
      }, 'complete-expired'), /NOT_FOUND/);
      await assert.rejects(call(tx, 'owner', 'uploads.download', { object_key: failed.object_key }), /FORBIDDEN/);
      await assert.rejects(call(tx, 'owner', 'uploads.complete', { object_key: failed.object_key, file_id: 'cloud://isolated-env/material/two.pdf' }, 'complete-two'), /NOT_FOUND/);

      await tx.query("INSERT INTO biz_sample(id,code,name,status,owner_id) VALUES('own','OWN','Own','open','owner'),('other-sample','OTHER','Other','open','other')");
      await assert.rejects(call(tx, 'owner', 'uploads.allocate', { mime: 'image/png', bytes: 8, content_digest: 'f'.repeat(64), sample_id: 'other-sample' }, 'cross-object'), /FORBIDDEN/);
      const linked = await call(tx, 'owner', 'uploads.allocate', { mime: 'image/png', bytes: 8, content_digest: 'f'.repeat(64), sample_id: 'own' }, 'linked-upload');
      assert.equal(linked.sample_id, 'own');
      const linkedFile = 'cloud://isolated-env/material/linked.png';
      await call(tx, 'owner', 'uploads.complete', { object_key: linked.object_key, file_id: linkedFile }, 'linked-complete');
      await tx.query("INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata) VALUES('linked-attachment','own',$1,'{}')", [linkedFile]);
      await tx.query('SAVEPOINT cross_attachment');
      await assert.rejects(tx.query("INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata) VALUES('cross-attachment','other-sample',$1,'{}')", [linkedFile]), /FORBIDDEN/);
      await tx.query('ROLLBACK TO SAVEPOINT cross_attachment');
      await tx.query('RELEASE SAVEPOINT cross_attachment');
      await tx.query("UPDATE biz_sample SET owner_id='other' WHERE id='own'");
      await assert.rejects(call(tx, 'owner', 'uploads.allocate', { mime: 'image/png', bytes: 8, content_digest: 'f'.repeat(64), sample_id: 'own' }, 'linked-upload'), /FORBIDDEN/);
      await assert.rejects(call(tx, 'owner', 'uploads.download', { object_key: linkedFile }), /FORBIDDEN/);
    });
  });
});
