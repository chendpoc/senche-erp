import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';
import { bindDatabaseWorkspace } from '../cloudfunctions/sencheWarehouse/postgres/workspace.mts';
import { demoSession } from '../scripts/demo/postgres.mts';

test('dedicated demo commands provision and operate the same PG warehouse and reject a different workspace', {
  skip: !process.env.PG_TEST_URL,
}, async () => {
  const url = new URL(process.env.PG_TEST_URL!);
  const control = createPool({ DATABASE_URL: url.href });
  const db = 'senche_demo_test_' + randomBytes(8).toString('hex');
  await control.query('CREATE DATABASE ' + db);
  url.pathname = '/' + db;
  const pool = createPool({ DATABASE_URL: url.href });
  const phone = '13800001111';
  const env = {
    ...process.env, SENCHE_DEMO_DATABASE_URL: url.href,
    SENCHE_INITIAL_ADMIN_OPENID: 'fixture-demo-admin-identity', SENCHE_DEMO_PHONE_BINDING_SECRET: 'fixture'.repeat(8),
  };
  const cli = (file: string, args: string[], input = '') => {
    const result = spawnSync(process.execPath, ['scripts/' + file + '.mts', ...args], { env, input, encoding: 'utf8' });
    assert.ok(!result.stdout.includes(phone) && !result.stderr.includes(phone));
    assert.ok(!result.stdout.includes(env.SENCHE_INITIAL_ADMIN_OPENID) && !result.stderr.includes(env.SENCHE_DEMO_DATABASE_URL));
    return result;
  };
  const ok = (file: string, args: string[], input = '') => {
    const result = cli(file, args, input);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  try {
    await migrate(pool);
    const session = demoSession(pool);
    const member = 'system-bootstrap';
    const preview = JSON.parse(ok('demo-phone-bootstrap', [member], phone));
    assert.equal(preview.revision, 0);
    assert.equal(await session.isBound(), false);
    assert.equal(JSON.parse(ok('demo-phone-bootstrap', [member, '--apply', '0'], phone)).result, 'verified');
    assert.equal(await session.isBound(), true);
    assert.equal(JSON.parse(ok('demo-phone-bootstrap', [member], phone)).result, 'already-effective');

    assert.deepEqual(await session.exportAccess(member),{eligible:true,effective:false});
    const args = ['grant', member, 'demo-approval-1'];
    const change = JSON.parse(ok('demo-export-permission', args));
    assert.equal(change.result, 'preview');
    assert.notEqual(cli('demo-export-permission', [...args, '--apply', '1']).status, 0);
    assert.equal(JSON.parse(ok('demo-export-permission', [...args, '--apply', String(change.revision)])).result, 'verified');
    assert.equal(JSON.parse(ok('demo-export-permission', args)).result, 'already-effective');
    assert.deepEqual(await session.exportAccess(member),{eligible:true,effective:true});
    await session.run(async () => {
      const data = JSON.parse((await session.read()).payload);
      assert.equal(data.state.users.find((u: { id: string }) => u.id === member).sampleExport, true);
      assert.equal(data.people.phoneIdentities[member]?.verified === true, false);
      assert.equal(data.state.logs.filter((e: { approvalRef?: string }) => e.approvalRef === 'demo-approval-1').length, 1);
    });
    ok('demo/web-password', ['set'], 'demo-fixture-password-abc');
    ok('demo/web-password', ['off']);
    await transaction(pool, async tx => {
      await assert.rejects(bindDatabaseWorkspace(tx, 'ffffffffffffffff'), /mismatch/);
    });
    const revoke = ['revoke', member, 'demo-approval-2'];
    const pending = JSON.parse(ok('demo-export-permission', revoke));
    assert.equal(JSON.parse(ok('demo-export-permission', [...revoke, '--apply', String(pending.revision)])).result, 'verified');

    assert.deepEqual(await session.exportAccess(member),{eligible:true,effective:false});
    // Exercise the operator's wrong-connection case in this disposable database.
    await transaction(pool, tx => tx.query("UPDATE gateway_workspace SET workspace_id='ffffffffffffffff' WHERE singleton"));
    assert.notEqual(cli('demo-phone-bootstrap', [member, '--apply', '0'], phone).status, 0);
    assert.notEqual(cli('demo-export-permission', [...args, '--apply', String(change.revision)]).status, 0);
    assert.notEqual(cli('demo/web-password', ['set'], 'demo-fixture-password-abc').status, 0);
    await transaction(pool, async tx => {
      assert.equal((await tx.query('SELECT workspace_id FROM gateway_workspace')).rows[0].workspace_id, 'ffffffffffffffff');
      assert.equal((await tx.query("SELECT count(*)::int AS count FROM sys_audit_log WHERE action='授予台账导出'")).rows[0].count, 1);
    });
  } finally {
    await pool.end();
    try { await control.query('DROP DATABASE ' + db); }
    finally { await control.end(); }
  }
});
