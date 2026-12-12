import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { transaction } from '../packages/database/src/database.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { bindDatabaseWorkspace } from '../packages/database/src/workspace.ts';
import { invitationAdmin, nativeAuth, nativeIdentityDigest } from '../packages/database/src/native-auth.ts';
import { sharedNativeAuth } from '../packages/database/src/shared-native-auth.ts';
import { withIsolatedPg } from './helpers/postgres.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';

const appId = 'wx0d1335302a36aa18';
const openId = 'isolated-invite-openid-0001';
const admin = { userId: 'admin', clientScope: 'web' as const };

async function seed(tx: Parameters<Parameters<typeof transaction>[1]>[0]) {
  await bindDatabaseWorkspace(tx, testWorkspaceId);
  await tx.query("INSERT INTO sys_user(id,name,status) VALUES('admin','Admin','active'),('member','Member','active'),('other','Other','active')");
  await tx.query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES('admin-role','admin','super_admin'),('member-role','member','internal_buyer'),('other-role','other','internal_buyer')");
}

test('invitation admission is atomic, single use, app scoped and revocable', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    const context = { client: 'miniprogram' as const, appId, openId };
    await transaction(pool, async (tx) => {
      await seed(tx);
      await assert.rejects(invitationAdmin(tx, { userId: 'member', clientScope: 'miniprogram' }, 'create', { user_id: 'member' }, testWorkspaceId), /没有此操作权限/);
      const created = await invitationAdmin(tx, admin, 'create', { user_id: 'member' }, testWorkspaceId);
      assert.match(created.code, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(created.user_id, 'member');
      assert.equal((await nativeAuth(tx, 'auth.mpSession', [], context, testWorkspaceId)).code, 'INVITE_REQUIRED');
      assert.equal((await nativeAuth(tx, 'auth.inviteRedeem', ['x'.repeat(43)], context, testWorkspaceId)).code, 'INVITE_INVALID');

      const first = await nativeAuth(tx, 'auth.inviteRedeem', [created.code], context, testWorkspaceId);
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(first.data?.user.id, 'member');
      assert.ok(first.data?.permissions.length);
      assert.equal('access_token' in (first.data ?? {}), false);
      assert.equal('refresh_token' in (first.data ?? {}), false);
      assert.equal((await nativeAuth(tx, 'auth.inviteRedeem', [created.code], context, testWorkspaceId)).code, 'INVITE_USED');
      assert.equal((await nativeAuth(tx, 'auth.mpSession', [], context, testWorkspaceId)).ok, true);

      const identity = await tx.query('SELECT appid,openid,user_id FROM sys_user_identity WHERE user_id=$1', ['member']);
      assert.equal(identity.rows[0].appid, appId);
      assert.equal(identity.rows[0].openid, nativeIdentityDigest(appId, openId));
      const persisted = await tx.query("SELECT count(*)::int AS count FROM sys_user_invite WHERE CAST(row_to_json(sys_user_invite) AS text) LIKE $1", ['%' + created.code + '%']);
      assert.equal(persisted.rows[0].count, 0);
      const audit = await tx.query("SELECT count(*)::int AS count FROM sys_audit_log WHERE CAST(detail AS text) LIKE $1", ['%' + created.code + '%']);
      assert.equal(audit.rows[0].count, 0);

      const conflict = await invitationAdmin(tx, admin, 'create', { user_id: 'other' }, testWorkspaceId);
      assert.equal((await nativeAuth(tx, 'auth.inviteRedeem', [conflict.code], context, testWorkspaceId)).code, 'IDENTITY_CONFLICT');
      assert.equal((await nativeAuth(tx, 'auth.inviteRedeem', [conflict.code], { ...context, appId: 'not-an-app' }, testWorkspaceId)).code, 'UNAUTHORIZED');
    });
  });
});

test('concurrent redemption, expiry, revocation, disable and unbind fail closed', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    const context = { client: 'miniprogram' as const, appId, openId };
    await transaction(pool, (tx) => seed(tx));
    const created = await transaction(pool, (tx) => invitationAdmin(tx, admin, 'create', { user_id: 'member' }, testWorkspaceId));
    const attempts = await Promise.all([
      transaction(pool, (tx) => nativeAuth(tx, 'auth.inviteRedeem', [created.code], context, testWorkspaceId)),
      transaction(pool, (tx) => nativeAuth(tx, 'auth.inviteRedeem', [created.code], context, testWorkspaceId)),
    ]);
    assert.deepEqual(attempts.map((result) => result.ok).sort(), [false, true]);
    assert.equal(attempts.find((result) => !result.ok)?.code, 'INVITE_USED');

    await transaction(pool, async (tx) => {
      await tx.query("UPDATE sys_user SET status='disabled' WHERE id='member'");
      assert.equal((await nativeAuth(tx, 'auth.mpSession', [], context, testWorkspaceId)).code, 'ACCOUNT_DISABLED');
      await tx.query("UPDATE sys_user SET status='active' WHERE id='member'");
      const revoked = await invitationAdmin(tx, admin, 'create', { user_id: 'member' }, testWorkspaceId);
      await invitationAdmin(tx, admin, 'revoke', { id: revoked.id, version: revoked.version }, testWorkspaceId);
      assert.equal((await nativeAuth(tx, 'auth.inviteRedeem', [revoked.code], context, testWorkspaceId)).code, 'INVITE_REVOKED');
      const expired = await invitationAdmin(tx, admin, 'create', { user_id: 'member' }, testWorkspaceId);
      await tx.query('UPDATE sys_user_invite SET expires_at=now()-interval \'1 second\' WHERE id=$1', [expired.id]);
      assert.equal((await nativeAuth(tx, 'auth.inviteRedeem', [expired.code], context, testWorkspaceId)).code, 'INVITE_EXPIRED');
      const current = await tx.query('SELECT version FROM sys_user WHERE id=$1', ['member']);
      await invitationAdmin(tx, admin, 'unbind', { user_id: 'member', version: current.rows[0].version }, testWorkspaceId);
      assert.equal((await nativeAuth(tx, 'auth.mpSession', [], context, testWorkspaceId)).code, 'INVITE_REQUIRED');
    });
  });
});

test('shared native RPC and direct transactions expose the same tokenless session', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    await pool.query(await sharedMigration('116_native_invitations.sql'));
    await transaction(pool, (tx) => seed(tx));
    const created = await transaction(pool, (tx) => invitationAdmin(tx, admin, 'create', { user_id: 'member' }, testWorkspaceId));
    const key = 'isolated-service-key';
    const request: typeof fetch = async (url, options) => {
      assert.equal(url, 'https://combined-pony-d8g6eu28363d20b29.api.tcloudbasegateway.com/v1/rdb/rest/rpc/senche_native_auth_v1');
      const values = JSON.parse(String(options?.body));
      assert.equal(values.workspace, testWorkspaceId);
      assert.equal(values.identity_hash, nativeIdentityDigest(appId, openId));
      assert.equal(String(options?.body).includes(openId), false);
      try {
        const reply = await pool.query('SELECT public.senche_native_auth_v1($1,$2,$3,$4,$5,$6) AS payload', [
          values.workspace, values.operation, values.app_id, values.identity_hash,
          values.union_hash, values.code_digest,
        ]);
        return Response.json(reply.rows[0].payload);
      } catch (cause) {
        const error = cause as { code: string; message: string };
        return Response.json({ code: error.code, message: error.message }, { status: 400 });
      }
    };
    const result = await sharedNativeAuth('auth.inviteRedeem', [created.code], { client: 'miniprogram', appId, openId }, testWorkspaceId, key, request);
    assert.equal(result.ok, true, JSON.stringify(result));
    const session = await sharedNativeAuth('auth.mpSession', [], { client: 'miniprogram', appId, openId }, testWorkspaceId, key, request);
    assert.equal(session.ok, true, JSON.stringify(session));
    assert.equal(session.data?.user.id, 'member');
    assert.equal('access_token' in (session.data ?? {}), false);
    const rows = await pool.query('SELECT redeemed_at IS NOT NULL AS redeemed FROM sys_user_invite WHERE id=$1', [created.id]);
    assert.equal(rows.rows[0].redeemed, true);
    assert.notEqual(randomUUID(), created.id);
  });
});

for (const shared of [false, true]) {
  test(`invitation binding invariants under competing requests (${shared ? 'shared RPC' : 'direct PG'})`,
    { skip: !process.env.PG_TEST_URL }, async () => {
      await withIsolatedPg(async (pool) => {
        await migrate(pool);
        if (shared) {
          await pool.query(await sharedMigration('116_native_invitations.sql'));
          await pool.query(await sharedMigration('118_invitation_binding.sql'));
        }
        await transaction(pool, seed);
        const issue = (user_id: string) =>
          transaction(pool, tx => invitationAdmin(tx, admin, 'create', { user_id }, testWorkspaceId));
        const redeem = async (code: string, openId: string) => {
          const context = { client: 'miniprogram' as const, appId, openId };
          if (!shared) return transaction(pool, tx => nativeAuth(tx, 'auth.inviteRedeem', [code], context, testWorkspaceId));
          return sharedNativeAuth('auth.inviteRedeem', [code], context, testWorkspaceId, 'isolated-service-key', async (_url, options) => {
            const { workspace, operation, app_id, identity_hash, union_hash, code_digest } = JSON.parse(String(options?.body));
            const reply = await pool.query('SELECT public.senche_native_auth_v1($1,$2,$3,$4,$5,$6) AS payload',
              [workspace, operation, app_id, identity_hash, union_hash, code_digest]);
            return Response.json(reply.rows[0].payload);
          });
        };
        const [member, other] = await Promise.all([issue('member'), issue('other')]);
        const sameIdentity = await Promise.all([redeem(member.code, openId), redeem(other.code, openId)]);
        assert.equal(sameIdentity.filter(attempt => attempt.ok).length, 1);
        assert.equal(sameIdentity.find(attempt => !attempt.ok)?.code, 'IDENTITY_CONFLICT');

        const unboundUser = sameIdentity[0].ok ? 'other' : 'member';
        const [first, second] = await Promise.all([issue(unboundUser), issue(unboundUser)]);
        const sameUser = await Promise.all([redeem(first.code, openId + '-a'), redeem(second.code, openId + '-b')]);
        assert.equal(sameUser.filter(attempt => attempt.ok).length, 1);
        assert.equal(sameUser.find(attempt => !attempt.ok)?.code, 'IDENTITY_CONFLICT');

        const pending = await issue(unboundUser);
        const version = (await pool.query('SELECT version FROM senche.sys_user WHERE id=$1', [unboundUser])).rows[0].version;
        const [, duringUnbind] = await Promise.all([
          transaction(pool, tx => invitationAdmin(tx, admin, 'unbind', { user_id: unboundUser, version }, testWorkspaceId)),
          redeem(pending.code, openId + '-new'),
        ]);
        assert.equal(duringUnbind.ok, false);
        assert.ok(['IDENTITY_CONFLICT', 'INVITE_REVOKED'].includes(duringUnbind.code!));
        assert.equal((await redeem(pending.code, openId + '-new')).code, 'INVITE_REVOKED');
        const remaining = await pool.query('SELECT id FROM senche.sys_user_identity WHERE user_id=$1 AND deleted_at IS NULL', [unboundUser]);
        assert.equal(remaining.rowCount, 0);

        const beforeDisable = await issue(unboundUser);
        await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id=$1", [unboundUser]);
        await pool.query("UPDATE senche.sys_user SET status='active' WHERE id=$1", [unboundUser]);
        assert.equal((await redeem(beforeDisable.code, openId + '-new')).code, 'INVITE_REVOKED');

        const once = await issue(unboundUser);
        const sameCode = await Promise.all([redeem(once.code, openId + '-new'), redeem(once.code, openId + '-new')]);
        assert.equal(sameCode.filter(attempt => attempt.ok).length, 1);
        assert.equal(sameCode.find(attempt => !attempt.ok)?.code, 'INVITE_USED');
      });
    });
}
