import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';
import { createRepositories, RepositoryError } from '../cloudfunctions/sencheWarehouse/postgres/repositories.mts';

const url = process.env.PG_TEST_URL;
test('repositories enforce row versions, rollback, stable paging, and immutable published versions', { skip: !url }, async () => {
  const pool = createPool({ DATABASE_URL: url });
  const id = randomUUID();
  const sampleId = 'sample-' + id;
  try {
    await migrate(pool);
    const sample = await transaction(pool, async tx => {
      const { samples, users } = createRepositories(tx);
      await users.users.create({ id, name: 'Operator', status: 'active' });
      return samples.samples.create({ id: sampleId, code: id, name: 'Sample', owner_id: id, status: 'pending' });
    });

    await assert.rejects(transaction(pool, async tx => {
      await createRepositories(tx).samples.samples.create({
        id: 'duplicate-' + id, code: id, name: 'Duplicate', status: 'pending',
      });
    }), { code: 'CONFLICT_UNIQUE' });

    await assert.rejects(transaction(pool, async tx => {
      await createRepositories(tx).samples.units.create({ id, sample_id: 'missing-' + id, status: 'stored' });
    }), { code: 'REFERENCE_CONSTRAINT' });

    const writes = ['A', 'B'].map(brand => transaction(pool, async tx =>
      createRepositories(tx).samples.samples.update(sample.id, sample.version, { brand })));
    const results = await Promise.allSettled(writes);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const failed = results.find(r => r.status === 'rejected');
    assert.ok(failed?.reason instanceof RepositoryError);
    assert.equal(failed.reason.code, 'CONFLICT_VERSION_MISMATCH');

    await assert.rejects(transaction(pool, async tx => {
      const { samples } = createRepositories(tx);
      await samples.shelves.create({ id, code: id, name: 'A-01' });
      await samples.units.create({ id, shelf_id: id, sample_id: sample.id, status: 'stored' });
      await samples.samples.update(sample.id, sample.version, { name: 'Stale' });
    }), { code: 'CONFLICT_VERSION_MISMATCH' });

    await transaction(pool, async tx => {
      const { samples, workflow, excel, rbac, allowlist } = createRepositories(tx);
      assert.equal(await samples.shelves.get(id), null);
      assert.equal(await samples.units.get(id), null);
      assert.equal((await samples.samples.get(sample.id))?.version, 2);
      for (const suffix of ['2', '3']) {
        await samples.samples.create({ id: sampleId + suffix, code: id + suffix, owner_id: id, name: 'Sample', status: 'pending' });
      }
      const list = (page: number) => samples.samples.list({ page, pageSize: 2, filters: { owner_id: id }, sort: { field: 'name', direction: 'asc' } });
      const first = await list(1);
      const second = await list(2);
      assert.equal(first.hasMore, true);
      assert.equal(second.hasMore, false);
      assert.deepEqual([...first.rows, ...second.rows].map(row => row.id), [sampleId, sampleId + '2', sampleId + '3']);
      await assert.rejects(samples.samples.list({ filters: { unknown: true } } as never), { code: 'INVALID_REPOSITORY_INPUT' });
      await assert.rejects(samples.samples.update(sampleId, 2, { version: 99 } as never), { code: 'INVALID_REPOSITORY_INPUT' });
      await samples.samples.archive(sampleId, 2);
      assert.equal(await samples.samples.get(sampleId), null);
      assert.ok(await rbac.roles.get('super_admin'));
      const template = await excel.templates.create({ id, name: 'Import', fields: ['name', 'code'] });
      assert.deepEqual(template.fields, ['name', 'code']);
      await assert.rejects(allowlist.entries.create({ id, phone_hmac: '13800000000', phone_masked: '138****0000' }),
        { code: 'INVALID_REPOSITORY_INPUT' });
      await workflow.definitions.create({ id, name: 'Warehouse' });
      await workflow.definitionVersions.create({ id, definition_id: id, number: 1, snapshot: { nodes: [] } });
      assert.deepEqual((await workflow.definitionVersions.get(id))?.snapshot, { nodes: [] });
    });
    await assert.rejects(transaction(pool, async tx => {
      await tx.query('UPDATE wf_definition_version SET snapshot=$1 WHERE id=$2', [{ edited: true }, id]);
    }), /immutable/i);
  } finally {
    await pool.end();
  }
});
