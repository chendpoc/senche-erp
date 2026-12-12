import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import {
  authenticate,
  dispatchAuth,
  hashPassword,
  phoneNumberFields,
  revokeUserSessions,
} from '../packages/database/src/auth.ts';
import type { AuthContext, AuthResult } from '../packages/database/src/auth.ts';
import { invitationAdmin, nativeAuth } from '../packages/database/src/native-auth.ts';
import { inviteNativeUser } from './helpers/native-fixture.ts';

function success(result: AuthResult | null) {
  assert.ok(result?.ok, JSON.stringify(result));
  return result.data;
}
function rejected(result: { ok: boolean; code?: string; status?: number } | null, code: string, status = 401) {
  assert.ok(result && !result.ok);
  assert.deepEqual([result.code, result.status], [code, status]);
}

test(
  'PostgreSQL native admission, Web login, token rotation and password throttling',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const controlUrl = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: controlUrl.href });
    const database = 'auth_' + randomUUID().replaceAll('-', '');
    await control.query('CREATE DATABASE ' + database);
    controlUrl.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: controlUrl.href });
    const phone = '13800001234';
    const secret = 'auth-test'.repeat(6);
    const openId = 'trusted-openid-auth-fixture';
    const appId = 'wx0d1335302a36aa18';
    const boundWorkspace = '0123456789abcdef';
    const mini = { client: 'miniprogram' as const, appId, workspace: boundWorkspace, openId };
    const web: AuthContext = { client: 'web', phoneSecret: secret, rateKey: 'local-test' };
    const { phoneMasked, phoneHmac } = phoneNumberFields('+86 138-0000-1234', secret);
    assert.equal(
      phoneHmac,
      createHmac('sha256', secret)
        .update('+86' + phone)
        .digest('hex'),
    );
    const call = (action: string, args: unknown[], ctx: AuthContext = web) =>
      transaction(pool, (tx) => dispatchAuth(tx, action, args, ctx));
    const nativeCall = (action: string, args: unknown[] = [], ctx = mini) =>
      transaction(pool, (tx) => nativeAuth(tx, action, args, ctx, boundWorkspace));
    const auth = (token: string) => transaction(pool, (tx) => authenticate(tx, token, 'web'));
    try {
      await migrate(pool);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [boundWorkspace]);
      await pool.query('SELECT senche.require_workspace_v1($1)', [boundWorkspace]);
      await assert.rejects(
        pool.query('SELECT senche.require_workspace_v1($1)', ['0000000000000000']),
        /TARGET/,
      );
      await pool.query("INSERT INTO senche.sys_dept(id,name,parent_id) VALUES ('team','Buyer team','root')");
      rejected(await nativeCall('auth.mpSession'), 'INVITE_REQUIRED');
      const bound = await inviteNativeUser(pool, {
        id: 'native-buyer',
        name: 'Buyer',
        deptId: 'team',
        openId,
        appId,
        workspace: boundWorkspace,
        roleIds: ['internal_buyer'],
      });
      const id = bound.user.id;
      assert.deepEqual(bound.user, { id, name: 'Buyer', dept_id: 'team' });
      assert.ok(bound.permissions.includes('sample:list:view'));
      assert.equal('access_token' in bound, false);
      assert.equal('refresh_token' in bound, false);
      assert.equal((await nativeCall('auth.mpSession')).ok, true);

      const code = (await nativeCall('issueWebLogin')).data!.token!;
      const exchanges = await Promise.all(
        [0, 1].map(() => call('webLogin', [], { ...web, accessToken: String(code) })),
      );
      const winners = exchanges.filter((value) => value?.ok);
      assert.equal(winners.length, 1);
      const webSession = success(winners[0]);
      assert.equal((await auth(String(webSession.access_token))).userId, id);
      const expired = (await nativeCall('issueWebLogin')).data!.token!;
      await pool.query("UPDATE senche.sys_web_login_code SET expires_at=now()-interval '1 second'");
      rejected(await call('webLogin', [], { ...web, accessToken: String(expired) }), 'UNAUTHORIZED');

      const old = String(webSession.access_token);
      const rotations = await Promise.all(
        [0, 1].map(() =>
          call('auth.refresh', [], { ...web, refreshToken: String(webSession.refresh_token) }),
        ),
      );
      const replacements = rotations.filter((value) => value?.ok);
      assert.equal(replacements.length, 1);
      assert.equal(rotations.filter((value) => value && !value.ok && value.status === 401).length, 1);
      await assert.rejects(auth(old), { status: 401 });
      const rotated = success(replacements[0]);
      assert.equal((await auth(String(rotated.access_token))).userId, id);

      const password = 'correct horse warehouse';
      const hash = await hashPassword(password);
      assert.notEqual(hash, await hashPassword(password));
      await pool.query(
        "UPDATE senche.sys_user SET username='buyer',password_hash=$2,phone_hmac=$3,phone_masked=$4 WHERE id=$1",
        [id, hash, phoneHmac, phoneMasked],
      );
      async function puzzle() {
        const data = success(await call('auth.captcha', [], web));
        assert.match(String(data.image), /^data:image\/png;base64,iVBOR/);
        assert.ok(!('answer' in data));
        const answer = '123456';
        const hashed = createHmac('sha256', secret)
          .update('captcha/' + data.challengeId + '/' + answer)
          .digest('hex');
        await pool.query('UPDATE senche.sys_login_challenge SET answer_digest=$1 WHERE id=$2', [
          hashed,
          data.challengeId,
        ]);
        return { challengeId: data.challengeId, answer, account: 'buyer', password };
      }
      const passwordOnly = phoneNumberFields('13900001234', secret);
      await transaction(pool, async (tx) => {
        await tx.query(
          "INSERT INTO sys_user(id,name,status,username,phone_hmac,phone_masked,password_hash) VALUES('web-only','Auditor','active','web-only',$1,$2,$3)",
          [passwordOnly.phoneHmac, passwordOnly.phoneMasked, hash],
        );
        await tx.query(
          "INSERT INTO sys_user_role(id,user_id,role_id) VALUES('web-only/auditor','web-only','auditor')",
        );
      });
      const independent = success(
        await call('auth.passwordLogin', [{ ...(await puzzle()), account: '13900001234' }], web),
      );
      assert.equal((await auth(String(independent.access_token))).userId, 'web-only');
      const login = await puzzle();
      rejected(await call('auth.passwordLogin', [{ ...login, answer: '654321' }], web), 'INVALID_CAPTCHA', 400);
      rejected(await call('auth.passwordLogin', [login], web), 'INVALID_CAPTCHA', 400);
      success(await call('auth.passwordLogin', [await puzzle()], web));
      success(await call('auth.passwordLogin', [{ ...(await puzzle()), account: phone }], web));
      for (let index = 0; index < 9; index++) {
        rejected(
          await call('auth.passwordLogin', [{ ...(await puzzle()), password: 'incorrect' }], web),
          'INVALID_CREDENTIALS',
        );
      }
      rejected(await call('auth.passwordLogin', [await puzzle()], web), 'RATE_LIMIT', 429);

      await pool.query("UPDATE senche.sys_user SET status='disabled',version=version+1 WHERE id=$1", [id]);
      rejected(await nativeCall('auth.mpSession'), 'ACCOUNT_DISABLED');
      await assert.rejects(auth(String(rotated.access_token)), { status: 401 });
      rejected(
        await call('auth.refresh', [], { ...web, refreshToken: String(rotated.refresh_token) }),
        'ACCOUNT_DISABLED',
      );
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id=$1", [id]);
      await transaction(pool, (tx) => revokeUserSessions(tx, id));
      await assert.rejects(auth(String(rotated.access_token)), { status: 401 });
      rejected(
        await call('auth.refresh', [], { ...web, refreshToken: String(rotated.refresh_token) }),
        'UNAUTHORIZED',
      );

      const current = await pool.query('SELECT version FROM senche.sys_user WHERE id=$1', [id]);
      await transaction(pool, (tx) =>
        invitationAdmin(
          tx,
          { userId: 'system-bootstrap', clientScope: 'web' },
          'unbind',
          { user_id: id, version: current.rows[0].version },
          boundWorkspace,
        ),
      );
      rejected(await nativeCall('auth.mpSession'), 'INVITE_REQUIRED');
      const invitation = await transaction(pool, (tx) =>
        invitationAdmin(
          tx,
          { userId: 'system-bootstrap', clientScope: 'web' },
          'create',
          { user_id: id },
          boundWorkspace,
        ),
      );
      const rebound = await nativeCall('auth.inviteRedeem', [invitation.code], {
        ...mini,
        openId: 'replacement-openid-auth-fixture',
      });
      assert.equal(rebound.ok, true, JSON.stringify(rebound));
      assert.deepEqual(rebound.data?.user, bound.user);
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + database);
      await control.end();
    }
  },
);
