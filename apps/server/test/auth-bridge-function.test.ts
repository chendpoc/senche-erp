import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import { issueBridgeAssertion, type BridgeDeps } from '@senche/auth-bridge/index.ts';
import { verifyBridgeAssertion } from '@senche/warehouse/postgres/bridge';

const appid = 'wx0000000000000001';
const signingKey = randomBytes(32).toString('hex');
const openid = 'trusted-wechat-test-member';
const unionid = 'trusted-wechat-test-union';
const jti = '0f4c6d54-9f06-4b3b-9b06-3f4d2a1b6c7d';
const epoch = Math.floor(Date.now() / 1000);

const deps = (overrides: Partial<BridgeDeps> = {}): BridgeDeps => ({
  appid,
  signingKey,
  wxContext: { APPID: appid, OPENID: openid, UNIONID: unionid },
  hmacSha256Base64Url: (data, key) => createHmac('sha256', key).update(data).digest('base64url'),
  uuid: () => jti,
  nowSeconds: () => epoch,
  ...overrides,
});

const issued = async (event: unknown, overrides: Partial<BridgeDeps> = {}) => {
  const result = await issueBridgeAssertion(event, deps(overrides));
  assert.ok('assertion' in result, JSON.stringify(result));
  return result.assertion;
};

test('authBridge issues a session assertion the server verifier accepts', async () => {
  const assertion = await issued({});
  const claims = verifyBridgeAssertion(assertion, appid, signingKey);
  assert.equal(claims.iss, 'wx-cloud-bridge');
  assert.equal(claims.appid, appid);
  assert.equal(claims.openid, openid);
  assert.equal(claims.unionid, unionid);
  assert.equal(claims.operation, 'session');
  assert.equal(claims.phone_e164, undefined);
  assert.equal(claims.jti, jti);
  assert.equal(claims.iat, epoch);
  assert.equal(claims.exp - claims.iat, 60);
});

test('authBridge envelope is byte-identical to the shared HMAC algorithm', async () => {
  const assertion = await issued({});
  const [payload, signature] = assertion.split('.');
  const expected = createHmac('sha256', signingKey)
    .update('senche/wx-bridge/v1.' + payload)
    .digest('base64url');
  assert.equal(signature, expected);
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), {
    appid,
    openid,
    unionid,
    operation: 'session',
    iss: 'wx-cloud-bridge',
    jti,
    iat: epoch,
    exp: epoch + 60,
  });
  assert.throws(
    () => verifyBridgeAssertion(assertion, 'wx0000000000000002', signingKey),
    /UNAUTHORIZED/,
  );
  assert.throws(
    () => verifyBridgeAssertion(assertion, appid, randomBytes(32).toString('hex')),
    /UNAUTHORIZED/,
  );
});

test('authBridge binds getPhoneNumber code to a +86 phone_e164 assertion', async () => {
  let exchanged: string | undefined;
  const assertion = await issued(
    { code: 'one-time-code' },
    {
      getPhoneNumber: async (code) => {
        exchanged = code;
        return { countryCode: '86', purePhoneNumber: '13800001234' };
      },
    },
  );
  assert.equal(exchanged, 'one-time-code');
  const claims = verifyBridgeAssertion(assertion, appid, signingKey);
  assert.equal(claims.operation, 'bind');
  assert.equal(claims.phone_e164, '+8613800001234');
});

test('authBridge rejects caller-supplied identity, phone and workspace fields', async () => {
  let phoneCalls = 0;
  const getPhoneNumber = async () => {
    phoneCalls += 1;
    return { countryCode: '86', purePhoneNumber: '13800001234' };
  };
  const rejected: unknown[] = [
    { openid },
    { unionid },
    { phone: '+8613800001234' },
    { phone_e164: '+8613800001234' },
    { workspace: 'ws-demo' },
    { code: 'fine', openid },
    { code: 123 },
    { code: '' },
    { code: 'x'.repeat(1025) },
    null,
    [],
    'session',
  ];
  for (const event of rejected)
    assert.deepEqual(await issueBridgeAssertion(event, deps({ getPhoneNumber })), {
      code: 'INVALID_INPUT',
    });
  assert.equal(phoneCalls, 0);
});

test('authBridge ignores platform envelope fields and uses only verified native context identity', async () => {
  const assertion = await issued({
    tcbContext: { openid: 'untrusted-envelope-identity' },
    userInfo: { openId: 'untrusted-envelope-identity' },
  });
  const claims = verifyBridgeAssertion(assertion, appid, signingKey);
  assert.equal(claims.openid, openid);
});

test('authBridge accepts only verified native context identity', async () => {
  for (const wxContext of [
    { APPID: 'wx0000000000000002', OPENID: openid, UNIONID: unionid },
    { APPID: appid },
    { APPID: appid, OPENID: 'short' },
  ])
    assert.deepEqual(await issueBridgeAssertion({}, deps({ wxContext })), {
      code: 'UNAUTHORIZED',
    });
  const assertion = await issued({}, { wxContext: { APPID: appid, OPENID: openid } });
  const claims = verifyBridgeAssertion(assertion, appid, signingKey);
  assert.equal(claims.unionid, undefined);
  const malformedUnionAssertion = await issued(
    {},
    {
      wxContext: { APPID: appid, OPENID: openid, UNIONID: 'bad union!' },
    },
  );
  assert.equal(
    verifyBridgeAssertion(malformedUnionAssertion, appid, signingKey).unionid,
    undefined,
  );
});

test('authBridge reports stable setup and phone failures without leaking secrets', async () => {
  assert.deepEqual(await issueBridgeAssertion({}, deps({ signingKey: 'weak' })), {
    code: 'AUTH_SETUP',
  });
  assert.deepEqual(await issueBridgeAssertion({}, deps({ appid: 'not-an-appid' })), {
    code: 'AUTH_SETUP',
  });
  assert.deepEqual(await issueBridgeAssertion({ code: 'c' }, deps()), {
    code: 'AUTH_SETUP',
  });
  const failing = await issueBridgeAssertion(
    { code: 'c' },
    deps({
      getPhoneNumber: async () => {
        throw new Error('wechat upstream exploded');
      },
    }),
  );
  assert.deepEqual(failing, { code: 'PHONE_VERIFY_FAILED' });
  for (const info of [
    { countryCode: '1', purePhoneNumber: '13800001234' },
    { countryCode: '86', purePhoneNumber: '123' },
    {},
    null,
  ])
    assert.deepEqual(
      await issueBridgeAssertion({ code: 'c' }, deps({ getPhoneNumber: async () => info })),
      { code: 'PHONE_UNSUPPORTED' },
    );
  for (const failure of [failing]) {
    assert.ok(!('assertion' in failure));
    assert.ok(!JSON.stringify(failure).includes('13800001234'));
  }
});
