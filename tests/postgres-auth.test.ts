import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import {
  authenticate,
  dispatchAuth,
  hashPassword,
  phoneNumberFields,
  revokeUserSessions,
} from '../cloudfunctions/sencheWarehouse/postgres/auth.ts';
import type { AuthContext, AuthResult } from '../cloudfunctions/sencheWarehouse/postgres/auth.ts';

function success(result: AuthResult | null) {
  assert.ok(result?.ok, JSON.stringify(result));
  return result.data;
}
function rejected(result: AuthResult | null, code: string, status = 401) {
  assert.ok(result && !result.ok);
  assert.deepEqual([result.code, result.status], [code, status]);
}
test(
  'PostgreSQL admission, one-time login, token rotation and password throttling',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const controlUrl = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: controlUrl.href });
    const database = 'auth_' + randomUUID().replaceAll('-', '');
    await control.query('CREATE DATABASE ' + database);
    controlUrl.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: controlUrl.href });
    const phone = '13800001234',
      secret = 'auth-test'.repeat(6);
    const openId = 'trusted-openid',
      identity = createHash('sha256').update(openId).digest('hex');
    const mini: AuthContext = {
      client: 'miniprogram',
      openId,
      unionId: 'trusted-unionid',
      phoneSecret: secret,
      getPhoneNumber: async (code) => {
        assert.equal(code, 'one-time');
        return { countryCode: 86, purePhoneNumber: phone };
      },
    };
    const web: AuthContext = { client: 'web', phoneSecret: secret, rateKey: 'local-test' };
    const { phoneMasked, phoneHmac } = phoneNumberFields('+86 138-0000-1234', secret);
    assert.equal(
      phoneHmac,
      createHmac('sha256', secret)
        .update('+86' + phone)
        .digest('hex'),
    );
    const call = (action: string, args: unknown[], ctx: AuthContext = mini) =>
      transaction(pool, (tx) => dispatchAuth(tx, action, args, ctx));
    const bind = () => call('auth.mpBindPhone', [{ code: 'one-time' }]);
    const auth = (token: string, client: 'web' | 'miniprogram' = 'miniprogram', wx = identity) =>
      transaction(pool, (tx) => authenticate(tx, token, client, wx));
    try {
      await migrate(pool);
      const boundWorkspace = '0123456789abcdef';
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [boundWorkspace]);
      await pool.query('SELECT senche.require_workspace_v1($1)', [boundWorkspace]);
      await assert.rejects(
        pool.query('SELECT senche.require_workspace_v1($1)', ['0000000000000000']),
        /TARGET/,
      );
      rejected(await call('auth.mpSession', []), 'PHONE_REQUIRED');
      rejected(await bind(), 'ALLOWLIST_NOT_FOUND');
      await transaction(pool, async (tx) => {
        await tx.query("INSERT INTO sys_dept(id,name,parent_id) VALUES ('team','Buyer team','root')");
        await tx.query(
          `INSERT INTO sys_mp_allowlist(id,phone_hmac,phone_masked,dept_id,preset_name,expires_at)
       VALUES('allow',$1,$2,'team','Buyer',now()-interval '1 hour')`,
          [phoneHmac, phoneMasked],
        );
        await tx.query(
          "INSERT INTO sys_mp_allowlist_role(id,allowlist_id,role_id) VALUES('preset','allow','internal_buyer')",
        );
      });
      rejected(await bind(), 'ALLOWLIST_EXPIRED');
      await pool.query('UPDATE senche.sys_mp_allowlist SET expires_at=NULL,active=false');
      rejected(await bind(), 'ACCOUNT_DISABLED');
      await pool.query('UPDATE senche.sys_mp_allowlist SET active=true');

      const bindings = await Promise.all([bind(), bind()]);
      const bound = success(bindings[0]);
      assert.deepEqual(success(bindings[1]).user, bound.user);
      assert.equal(
        (await pool.query('SELECT count(*)::int AS count FROM senche.sys_user_identity')).rows[0].count,
        1,
      );
      const id = (bound.user as { id: string }).id;
      assert.deepEqual(bound.user, { id, name: 'Buyer', dept_id: 'team' });
      assert.ok((bound.permissions as string[]).includes('sample:list:view'));
      assert.equal((await auth(String(bound.access_token))).userId, id);
      await assert.rejects(auth(String(bound.access_token), 'miniprogram', 'other-identity'), { status: 401 });
      assert.equal(
        (await pool.query('SELECT bind_status FROM senche.sys_mp_allowlist')).rows[0].bind_status,
        'bound',
      );
      rejected(
        await call('auth.mpBindPhone', [{ code: 'one-time' }], { ...mini, openId: 'other-wx' }),
        'IDENTITY_CONFLICT',
        409,
      );
      success(await call('auth.mpSession', []));

      const old = String(bound.access_token);
      const rotations = await Promise.all(
        [0, 1].map(() => call('auth.refresh', [{ refresh_token: bound.refresh_token }])),
      );
      const replacements = rotations.filter((v) => v?.ok);
      assert.equal(replacements.length, 1);
      assert.equal(rotations.filter((v) => v && !v.ok && v.status === 401).length, 1);
      await assert.rejects(auth(old), { status: 401 });
      const rotated = success(replacements[0]);
      const code = success(
        await call('issueWebLogin', [], { ...mini, accessToken: String(rotated.access_token) }),
      ).token;
      const exchanges = await Promise.all(
        [0, 1].map(() => call('webLogin', [], { ...web, accessToken: String(code) })),
      );
      const winners = exchanges.filter((v) => v?.ok);
      assert.equal(winners.length, 1);
      const webSession = success(winners[0]);
      assert.equal((await auth(String(webSession.access_token), 'web')).userId, id);
      const expired = success(
        await call('issueWebLogin', [], { ...mini, accessToken: String(rotated.access_token) }),
      ).token;
      await pool.query("UPDATE senche.sys_web_login_code SET expires_at=now()-interval '1 second'");
      rejected(await call('webLogin', [], { ...web, accessToken: String(expired) }), 'UNAUTHORIZED');

      const password = 'correct horse warehouse';
      const hash = await hashPassword(password);
      assert.notEqual(hash, await hashPassword(password));
      await pool.query("UPDATE senche.sys_user SET username='buyer',password_hash=$2 WHERE id=$1", [id, hash]);
      async function puzzle() {
        const data = success(await call('auth.captcha', [], web));
        assert.match(String(data.image), /^data:image\/png;base64,iVBOR/);
        assert.ok(!('answer' in data));
        // Pick a known solution on the server side so this test also exercises the real one-use verifier.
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
      assert.equal((await auth(String(independent.access_token), 'web')).userId, 'web-only');
      const login = await puzzle();
      rejected(await call('auth.passwordLogin', [{ ...login, answer: '654321' }], web), 'INVALID_CAPTCHA', 400);
      rejected(await call('auth.passwordLogin', [login], web), 'INVALID_CAPTCHA', 400);
      success(await call('auth.passwordLogin', [await puzzle()], web));
      success(await call('auth.passwordLogin', [{ ...(await puzzle()), account: phone }], web));
      for (let i = 0; i < 9; i++)
        rejected(
          await call('auth.passwordLogin', [{ ...(await puzzle()), password: 'incorrect' }], web),
          'INVALID_CREDENTIALS',
        );
      rejected(await call('auth.passwordLogin', [await puzzle()], web), 'RATE_LIMIT', 429);
      await pool.query('UPDATE senche.sys_mp_allowlist SET active=false');
      await assert.rejects(auth(String(rotated.access_token)), { status: 401 });
      await assert.rejects(auth(String(webSession.access_token), 'web'), { status: 401 });
      rejected(await call('auth.refresh', [{ refresh_token: rotated.refresh_token }]), 'ACCOUNT_DISABLED');
      await pool.query('UPDATE senche.sys_mp_allowlist SET active=true');
      await transaction(pool, (tx) => revokeUserSessions(tx, id));
      await assert.rejects(auth(String(rotated.access_token)), { status: 401 });
      rejected(
        await call('auth.refresh', [], { ...web, refreshToken: String(webSession.refresh_token) }),
        'UNAUTHORIZED',
      );
      await transaction(pool, async (tx) => {
        await tx.query(
          'UPDATE sys_mp_allowlist SET reserved_user_id=bound_user_id,bound_user_id=NULL,version=version+1',
        );
        await tx.query('UPDATE sys_user_identity SET deleted_at=now(),version=version+1');
        await tx.query(
          "UPDATE sys_user SET service_fields=service_fields-'proof',version=version+1 WHERE id=$1",
          [id],
        );
      });
      rejected(await call('auth.mpSession', []), 'PHONE_REQUIRED');
      const rebound = success(
        await call('auth.mpBindPhone', [{ code: 'one-time' }], {
          ...mini,
          openId: 'replacement',
          unionId: 'replacement-union',
        }),
      );
      assert.deepEqual(rebound.user, bound.user);
      assert.deepEqual(
        (await pool.query('SELECT bound_user_id,reserved_user_id FROM senche.sys_mp_allowlist')).rows,
        [{ bound_user_id: id, reserved_user_id: null }],
      );
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + database);
      await control.end();
    }
  },
);
