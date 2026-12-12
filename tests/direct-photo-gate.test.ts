import test from 'node:test';
import assert from 'node:assert/strict';
import { admittedFixtureDocument } from '../scripts/demo/phone-fixture.cts';
import { createHandler, APP_ID } from '../cloudfunctions/sencheWarehouse/handler.js';
import productionTarget from '../apps/miniprogram/config/target-contract.json' with { type: 'json' };

const admin = 'openid-admin-0000000000000000';
const storage = 'cloud://combined-pony-d8g6eu28363d20b29.bucket/';
const signingKey = 'offline-direct-upload-signing-key-0123456789';
const imageDirectory = 'senche-demo/20261123/';

type HandlerOptions = {
  env: Record<string, string | undefined>;
  demoRelease?: unknown;
  objects: Map<string, Buffer>;
  phoneSecret?: string;
};

// The direct photo channel used to be reachable only from the demo release. It now works for any deployment
// that supplies signing material and opts in, so the gate has to be pinned by a test.
function handlerWith({
  env,
  demoRelease,
  objects,
  phoneSecret = 'offline-test-only-key-not-for-deployment',
}: HandlerOptions) {
  return createHandler({
    allowLegacyEnrollment: false,
    phoneSecret,
    imageDirectory,
    filePrefix: storage,
    env,
    demoRelease,
    download: async (id: string) => objects.get(id),
    upload: async (path: string, bytes: Buffer) => {
      objects.set(storage + path, bytes);
      return storage + path;
    },
    temporaryUrls: async () => [],
    read: async () => structuredClone(admittedFixtureDocument(admin)),
    commit: async () => true,
  } as Parameters<typeof createHandler>[0]);
}

function context(OPENID: string) {
  return { APPID: APP_ID, OPENID, ENV: productionTarget.envId };
}

const scope = { accountId: 'acct', memberId: 'member', id: 'ws' };

test('direct photo upload stays off without the opt-in flag', async () => {
  const objects = new Map<string, Buffer>();
  const handler = handlerWith({ env: { SENCHE_WAREHOUSE_SIGNING_KEY: signingKey }, objects });
  const result = await handler(
    { action: 'reserveSamplePhoto', args: ['create-direct-0000', '', scope] },
    context(admin),
  );
  assert.equal(result.code, 'SETUP', 'a signing key alone must not enable direct upload');
});

test('direct photo upload turns on for a non-demo deployment with a signing key', async () => {
  const objects = new Map<string, Buffer>();
  const handler = handlerWith({
    env: { SENCHE_WAREHOUSE_SIGNING_KEY: signingKey, SENCHE_DIRECT_UPLOAD: '1' },
    objects,
  });
  const result = await handler(
    { action: 'reserveSamplePhoto', args: ['create-direct-0001', '', scope] },
    context(admin),
  );
  // The gate itself is what matters: reaching a grant or a business rejection both prove the channel is
  // enabled, while SETUP means the signing key was ignored.
  assert.notEqual(result.code, 'SETUP', 'direct upload should not report SETUP once a key is configured');
});

test('direct photo upload derives a key from the phone secret when none is dedicated', async () => {
  const objects = new Map<string, Buffer>();
  const handler = handlerWith({ env: { SENCHE_DIRECT_UPLOAD: '1' }, objects });
  const result = await handler(
    { action: 'reserveSamplePhoto', args: ['create-direct-0003', '', scope] },
    context(admin),
  );
  assert.notEqual(result.code, 'SETUP', 'the phone binding secret should be enough to sign photo staging');
});

test('direct photo upload stays disabled when no signing material is available', async () => {
  const objects = new Map<string, Buffer>();
  const handler = handlerWith({ env: { SENCHE_DIRECT_UPLOAD: '1' }, phoneSecret: '', objects });
  const result = await handler(
    { action: 'reserveSamplePhoto', args: ['create-direct-0002', '', scope] },
    context(admin),
  );
  assert.equal(result.code, 'SETUP');
});
