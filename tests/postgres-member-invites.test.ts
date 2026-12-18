import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { hashPassword } from '../packages/database/src/auth.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';

const token = () => randomBytes(32).toString('hex');
test('成员邀请原子核销、身份冲突、撤权和审计', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    const access = token(),
      hash = await hashPassword(token());
    await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [testWorkspaceId]);
    await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
    await pool.query(
      `INSERT INTO senche.sys_user_access_token(id,user_id,client_scope,token_digest,expires_at)
    VALUES('admin','system-bootstrap','web',$1,now()+interval '10 minutes')`,
      [access],
    );
    const admin = async (operation: string, input: object) =>
      (
        await pool.query('SELECT public.senche_member_admin_v1($1,$2,$3,$4) AS data', [
          testWorkspaceId,
          access,
          operation,
          input,
        ])
      ).rows[0].data;
    const create = (digest: string, maxUses = 1, minutes = 10) =>
      admin('create', {
        digest,
        roles: ['internal_buyer'],
        maxUses,
        minutes,
      });
    const join = async (digest: string, username: string, extra = {}) =>
      (
        await pool.query('SELECT public.senche_member_join_v1($1,$2) AS data', [
          testWorkspaceId,
          {
            client: 'web',
            digest,
            username,
            hash,
            access: token(),
            refresh: token(),
            source: token(),
            ...extra,
          },
        ])
      ).rows[0].data;
    for (const [n, m] of [
      [0, 10],
      [11, 10],
      [1, 1441],
      [1, 0],
      [1.5, 10],
    ])
      await assert.rejects(create(token(), n, m), /INVITE_RANGE/);
    const d = token(),
      i = await create(d, 3, 1440);
    assert.equal(i.digest, undefined);
    const results = await Promise.all(Array.from({ length: 12 }, (_, n) => join(d, 'user' + n)));
    assert.equal(results.filter((r) => r.denied === 'INVITE_EXHAUSTED').length, 9);
    const winners = results.filter((r) => r.user);
    assert.equal(winners.length, 3);
    assert.equal(winners[0].user.dept_id, null);
    assert.equal(winners[0].access[0].role_id, 'internal_buyer');
    const second = token(),
      j = await create(second, 10);
    assert.equal((await join(second, winners[0].user.name)).denied, 'ACCOUNT_EXISTS');
    await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id=$1", [winners[0].user.id]);
    assert.equal((await join(second, winners[0].user.name)).denied, 'ACCOUNT_DISABLED');
    const mini = {
      client: 'miniprogram',
      username: null,
      hash: undefined,
      identity: token(),
      appid: 'wx1234567890123456',
    };
    Object.assign(mini, { source: mini.identity });
    assert.equal((await join(second, '', mini)).user.dept_id, null);
    assert.equal((await join(second, '', mini)).denied, 'ACCOUNT_EXISTS');
    assert.equal((await pool.query('SELECT count(*) FROM senche.sys_mp_allowlist')).rows[0].count, '0');
    assert.equal((await admin('revoke', { id: j.id })).used, 1);
    assert.equal((await join(second, 'another')).denied, 'INVITE_REVOKED');
    const expiry = token(),
      e = await create(expiry);
    await pool.query(
      "UPDATE senche.member_invite SET created_at=now()-interval '1 hour',expires_at=now() WHERE id=$1",
      [e.id],
    );
    assert.equal((await join(expiry, 'another')).denied, 'INVITE_EXPIRED');
    const rows = (await admin('list', {})).rows;
    assert.equal(rows.find((r) => r.id === i.id).state, '已用完');
    assert.equal(
      rows.some((r) => 'digest' in r),
      false,
    );
    const logs = await pool.query(
      "SELECT detail FROM senche.sys_audit_log WHERE action LIKE 'member.invite.%'",
    );
    assert.equal(logs.rowCount, 8);
    for (const value of [mini.identity, d, second, hash])
      assert.ok(!JSON.stringify(logs.rows).includes(value));
    const race = token(),
      wx = token();
    await create(race);
    const mixed = await Promise.all([
      join(race, 'mixed-web'),
      join(race, '', { ...mini, source: wx, identity: wx }),
    ]);
    assert.equal(mixed.filter((r) => r.user).length, 1);
    assert.equal(mixed.filter((r) => r.denied === 'INVITE_EXHAUSTED').length, 1);
    const first = token(),
      other = token();
    await Promise.all([create(first), create(other)]);
    const duplicate = await Promise.all([join(first, 'same-account'), join(other, 'same-account')]);
    assert.equal(duplicate.filter((r) => r.denied === 'ACCOUNT_EXISTS').length, 1);
    assert.equal(
      (
        await pool.query('SELECT sum(used)::int AS count FROM senche.member_invite WHERE digest=ANY($1)', [
          [first, other],
        ])
      ).rows[0].count,
      1,
    );
    const exportCode = token();
    const exportPreset = {
      roles: ['super_admin'],
      sampleExport: true,
      digest: exportCode,
      maxUses: 1,
      minutes: 10,
    };
    await assert.rejects(admin('create', { ...exportPreset, roles: ['internal_buyer', 'warehouse_manager'] }), /INVALID_INPUT/);
    await assert.rejects(admin('create', { ...exportPreset, roles: ['auditor'] }), /INVALID_INPUT/);
    await assert.rejects(admin('create', exportPreset), /FORBIDDEN/);
    await pool.query(
      `UPDATE senche.sys_user SET service_fields='{"attributes":{"sampleExport":true}}' WHERE id='system-bootstrap'`,
    );
    await admin('create', exportPreset);
    assert.ok((await join(exportCode, 'report-user')).access.some((r) => r.id === 'sample:export:xlsx'));
    // A removed member can join again only with a fresh invitation.
    const identity = token();
    const returning = { ...mini, identity, source: identity, union: token() };
    const originalInvite = token();
    await create(originalInvite);
    const original = await join(originalInvite, '', returning);
    await pool.query('UPDATE senche.sys_user SET deleted_at=now() WHERE id=$1', [original.user.id]);
    assert.equal((await pool.query(
      'SELECT count(*)::int AS count FROM senche.sys_user_identity WHERE user_id=$1 AND deleted_at IS NULL',
      [original.user.id],
    )).rows[0].count, 0);
    const principal = () => pool.query('SELECT senche.native_principal_v1($1,$2,$3,$4)', [
      testWorkspaceId, returning.appid, identity, returning.union,
    ]);
    await assert.rejects(principal(), /INVITE_REQUIRED/);
    assert.equal((await join(originalInvite, '', returning)).denied, 'INVITE_EXHAUSTED');
    const fresh = token();
    await create(fresh, 2);
    const attempts = await Promise.all([join(fresh, '', returning), join(fresh, '', returning)]);
    const joined = attempts.find((r) => r.user);
    assert.ok(joined);
    assert.notEqual(joined.user.id, original.user.id);
    assert.equal(attempts.filter((r) => r.denied === 'ACCOUNT_EXISTS').length, 1);
    assert.equal(joined.access[0].role_id, 'internal_buyer');
    await principal();
    await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id=$1", [joined.user.id]);
    await assert.rejects(principal(), /ACCOUNT_DISABLED/);
    assert.equal((await join(fresh, '', returning)).denied, 'ACCOUNT_DISABLED');
    assert.equal((await pool.query(
      'SELECT used FROM senche.member_invite WHERE digest=$1', [fresh],
    )).rows[0].used, 1);
    const last = token();
    await create(last);
    await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id='system-bootstrap'");
    await assert.rejects(join(last, 'another'), /FORBIDDEN/);
  });
});
