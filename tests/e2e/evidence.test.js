const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  EvidenceStore,
  sanitizeValue,
  prepareSnapshot,
  diffSnapshots,
  registerRunEntities,
  assertRunIdAbsent,
} = require('./evidence');

function documentWith(state, revision = 7) {
  return {
    revision,
    payload: JSON.stringify({
      members: { ['a'.repeat(64)]: 'admin' },
      state: {
        version: 1.4,
        sequence: 100,
        logSequence: 0,
        userId: 'admin',
        users: [{ id: 'admin', name: '真实姓名', role: 'admin', department: '保密部门', active: true }],
        shelves: [{ id: 'shelf-a', name: 'A-01' }],
        samples: [],
        types: [],
        parcels: [],
        receipts: [],
        units: [],
        exceptions: [],
        logs: [],
        commands: {},
        createRequests: {},
        ...state,
      },
    }),
  };
}

test('sanitization happens recursively with stable per-run hashes and no local paths', () => {
  const raw = {
    openId: 'openid-secret-value',
    ownerName: '真实姓名',
    contact: '13800138000',
    nested: { token: 'token-secret', cookie: 'session=secret' },
    project: '/Users/real-user/private/project',
    failure: 'token=inline-secret; mobile=13900139000',
    quantity: 5,
  };
  const clean = sanitizeValue(raw, 'run-salt');
  const serialized = JSON.stringify(clean);
  for (const secret of ['openid-secret-value', '真实姓名', '13800138000', 'token-secret', 'session=secret', 'real-user', 'inline-secret', '13900139000']) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(clean.quantity, 5);
  assert.equal(clean.project, 'project');
  assert.deepEqual(clean, sanitizeValue(raw, 'run-salt'));
  assert.notDeepEqual(clean, sanitizeValue(raw, 'other-run'));
});

test('snapshot covers archived records but members contain no personal profile fields', () => {
  const snapshot = prepareSnapshot(documentWith({
    samples: [{ id: 'old-sample', name: '历史归档', deleted: true }],
  }), 'salt');
  assert.equal(snapshot.revision, 7);
  assert.equal(snapshot.state.samples[0].id, 'old-sample');
  assert.deepEqual(snapshot.state.users, [{ id: 'admin', role: 'admin', active: true }]);
  assert.equal(snapshot.members['a'.repeat(64)], 'admin');
  assert.equal(JSON.stringify(snapshot).includes('真实姓名'), false);
  assert.equal(JSON.stringify(snapshot).includes('保密部门'), false);
});

test('diff detects pre-existing changes and only accepts explicitly registered run entities', () => {
  const before = prepareSnapshot(documentWith({ samples: [{ id: 'old-sample', supplier: '原厂家', deleted: true }] }), 'salt');
  const changed = prepareSnapshot(documentWith({ samples: [{ id: 'old-sample', supplier: '被改动', deleted: true }] }, 8), 'salt');
  assert.deepEqual(diffSnapshots(before, changed, new Set(['revision'])).unexpectedChanges.map((row) => row.key), ['samples:old-sample']);

  const after = prepareSnapshot(documentWith({
    sequence: 104,
    logSequence: 1,
    samples: [
      { id: 'old-sample', supplier: '原厂家', deleted: true },
      { id: 'sample-101', typeId: 'type-102', parcelId: 'parcel-103', name: 'E2E-run' },
    ],
    types: [{ id: 'type-102' }],
    parcels: [{ id: 'parcel-103' }],
    units: [{ id: 'unit-104', sampleId: 'sample-101' }],
    logs: [{ id: 'log-1', sampleId: 'sample-101' }],
    commands: { 'admin:receive-1': { result: [{ id: 'sample-101' }] } },
    createRequests: { 'admin:create-1': { id: 'sample-101' } },
  }, 8), 'salt');
  const unowned = diffSnapshots(before, after, new Set(['revision'])).unexpectedChanges;
  assert.ok(unowned.length > 0);
  const owned = registerRunEntities(after, { sampleIds: ['sample-101'] });
  assert.deepEqual(diffSnapshots(before, after, owned).unexpectedChanges, []);
});

test('run ID collision is checked before redaction and evidence manifest exists before completion', () => {
  const raw = documentWith({
    samples: [{ id: 'sample-1', name: 'E2E-duplicate-001 样品' }],
    logs: [{ id: 'log-1', sampleId: 'sample-1', sampleName: 'E2E-duplicate-001 样品' }],
  });
  const snapshot = prepareSnapshot(raw, 'salt');
  assert.equal(JSON.stringify(snapshot).includes('E2E-duplicate-001 样品'), false);
  assert.equal(snapshot.state.samples[0].name, snapshot.state.logs[0].sampleName);
  assert.throws(() => assertRunIdAbsent(snapshot, 'E2E-duplicate-001'), /脱敏前/);
  assert.throws(() => assertRunIdAbsent(raw, 'E2E-duplicate-001'), /新的 run ID/);

  const root = fs.mkdtempSync(path.join(process.cwd(), '.e2e-evidence-test-'));
  try {
    const store = new EvidenceStore(root, { runId: 'E2E-local-evidence', fingerprint: 'a'.repeat(64) }, {
      command: ['node', '/Users/real-user/tests/e2e.js'],
      project: 'senche-erp-e2e',
      token: 'must-not-leak',
    });
    store.start();
    const initial = JSON.parse(fs.readFileSync(path.join(store.directory, 'manifest.json'), 'utf8'));
    assert.equal(initial.status, 'running');
    assert.equal(initial.startRevision, null);
    assert.equal(initial.exitCode, null);
    store.updateManifest({ startRevision: 7 });
    store.finish({ status: 'failed', exitCode: 1, failure: 'token=must-not-leak' });
    const final = JSON.parse(fs.readFileSync(path.join(store.directory, 'manifest.json'), 'utf8'));
    assert.equal(final.startRevision, 7);
    assert.equal(final.exitCode, 1);
    assert.equal(final.status, 'failed');
    assert.equal(final.project, 'senche-erp-e2e');
    const persisted = fs.readFileSync(path.join(store.directory, 'manifest.json'), 'utf8');
    assert.equal(persisted.includes('real-user'), false);
    assert.equal(persisted.includes('must-not-leak'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('uninitialized target documents fail with an accurate diagnostic', () => {
  assert.throws(
    () => assertRunIdAbsent({ revision: 0 }, 'E2E-uninitialized-001'),
    /目标文档尚未初始化，E2E 不代为初始化/,
  );
});

test('evidence store refuses to overwrite an existing run directory', () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.e2e-evidence-test-'));
  const target = { runId: 'E2E-duplicate-directory', fingerprint: 'a'.repeat(64) };
  try {
    const original = new EvidenceStore(root, target, { statusDetail: 'original' });
    original.start();
    original.finish({ status: 'failed', exitCode: 1, failure: 'preserve this run' });
    const manifestPath = path.join(original.directory, 'manifest.json');
    const before = fs.readFileSync(manifestPath, 'utf8');

    const duplicate = new EvidenceStore(root, target, { statusDetail: 'replacement' });
    assert.throws(() => duplicate.start(), /证据目录已存在，拒绝覆盖/);
    assert.equal(fs.readFileSync(manifestPath, 'utf8'), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
