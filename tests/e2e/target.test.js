const test = require('node:test');
const assert = require('node:assert/strict');
const demo = require('../../config/demo-target.json');
const {
  SHARED_TARGET,
  WRITE_ACK,
  fingerprintTarget,
  resolveTarget,
  verifyRuntimeTarget,
  verifyServerTarget,
  verifyActualTarget,
} = require('./target');

const isolated = {
  functionName: 'sencheWarehouse',
  envId: 'isolated-test-env',
  collection: 'e2e_warehouse',
  document: 'cdpf-8',
};

function config(overrides = {}) {
  const target = { ...isolated, ...overrides.target };
  const fingerprint = fingerprintTarget(target);
  return {
    SENCHE_E2E_FUNCTION: target.functionName,
    SENCHE_E2E_ENV_ID: target.envId,
    SENCHE_E2E_COLLECTION: target.collection,
    SENCHE_E2E_DOCUMENT: target.document,
    SENCHE_E2E_EXPECTED_FINGERPRINT: fingerprint,
    SENCHE_E2E_RUN_ID: 'E2E-local-test-001',
    SENCHE_E2E_WRITE_ACK: WRITE_ACK,
    SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS: JSON.stringify([fingerprint]),
    ...overrides.env,
  };
}

test('explicit isolated target with matching fingerprint and allowlist is accepted', () => {
  const target = resolveTarget(config());
  assert.equal(target.fingerprint, fingerprintTarget(isolated));
  assert.equal(target.runId, 'E2E-local-test-001');
  assert.deepEqual(verifyServerTarget(target, isolated), { ...isolated, fingerprint: target.fingerprint });
});

test('every target, proof and write-confirmation field is mandatory', () => {
  const keys = [
    'SENCHE_E2E_FUNCTION', 'SENCHE_E2E_ENV_ID', 'SENCHE_E2E_COLLECTION',
    'SENCHE_E2E_DOCUMENT', 'SENCHE_E2E_EXPECTED_FINGERPRINT', 'SENCHE_E2E_RUN_ID',
    'SENCHE_E2E_WRITE_ACK', 'SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS',
  ];
  for (const key of keys) {
    assert.throws(() => resolveTarget(config({ env: { [key]: '' } })), new RegExp(key));
  }
});

test('shared production target is rejected even when its fingerprint is allowlisted', () => {
  assert.throws(() => resolveTarget(config({ target: SHARED_TARGET })), /共享业务主目标/);
});

test('wrong fingerprint, unlisted target, invalid run ID and generic acknowledgement are rejected', () => {
  assert.throws(() => resolveTarget(config({ env: { SENCHE_E2E_EXPECTED_FINGERPRINT: '0'.repeat(64) } })), /不一致/);
  assert.throws(() => resolveTarget(config({ env: { SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS: JSON.stringify(['0'.repeat(64)]) } })), /白名单外/);
  assert.throws(() => resolveTarget(config({ env: { SENCHE_E2E_RUN_ID: '../escape' } })), /run ID/);
  assert.throws(() => resolveTarget(config({ env: { SENCHE_E2E_WRITE_ACK: 'yes' } })), /确认值/);
});

test('server response must prove the same non-shared target', () => {
  const declared = resolveTarget(config());
  assert.throws(() => verifyServerTarget(declared, { ...isolated, document: 'other' }), /不一致/);
  assert.throws(() => verifyServerTarget(declared, { ...isolated, envId: '' }), /envId/);
  assert.throws(() => verifyServerTarget(declared, SHARED_TARGET), /共享业务主目标/);
});

test('runtime AppID, environment and function must match before using the server target', async () => {
  const declared = resolveTarget(config());
  const runtime = { state: 'initialized', appId: 'wx-e2e-test', functionName: isolated.functionName, envId: isolated.envId };
  assert.deepEqual(verifyRuntimeTarget(declared, runtime, 'wx-e2e-test'), {
    appId: runtime.appId,
    functionName: runtime.functionName,
    envId: runtime.envId,
  });
  const verified = await verifyActualTarget({
    declared,
    expectedAppId: 'wx-e2e-test',
    readRuntimeTarget: async () => runtime,
    callGetTarget: async (actual) => {
      assert.deepEqual(actual, { appId: runtime.appId, functionName: runtime.functionName, envId: runtime.envId });
      return { ok: true, data: isolated };
    },
  });
  assert.deepEqual(verified.server, { ...isolated, fingerprint: declared.fingerprint });
  assert.throws(() => verifyRuntimeTarget(declared, { ...runtime, appId: 'wx-other' }, 'wx-e2e-test'), /AppID/);
  assert.throws(() => verifyRuntimeTarget(declared, { ...runtime, functionName: 'otherFunction' }, 'wx-e2e-test'), /functionName/);
});

test('demo E2E preflight verifies the requested build and image directory', () => {
  const sourceSha = 'b'.repeat(40);
  assert.throws(() => resolveTarget(config({ target: demo })), /SENCHE_E2E_SOURCE_SHA/);
  const declared = resolveTarget(config({ target: demo, env: { SENCHE_E2E_SOURCE_SHA: sourceSha } }));
  const runtime = { state: 'initialized', ...demo, sourceSha };
  assert.equal(verifyRuntimeTarget(declared, runtime, demo.appId).sourceSha, sourceSha);
  assert.throws(() => verifyRuntimeTarget(declared, { ...runtime, sourceSha: '' }, demo.appId), /演示构建/);
  for (const key of ['appId', 'sourceSha', 'imageDirectory']) {
    assert.throws(() => verifyServerTarget(declared, { ...runtime, [key]: '' }), /不一致/);
  }
  assert.equal(verifyServerTarget(declared, runtime).sourceSha, sourceSha);
});
