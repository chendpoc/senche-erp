import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { checkTarget, planPermission, verifyPermission } from '../scripts/demo-export-permission.mts';

const doc = { _id: 'demo-20261123', revision: 3, payload: JSON.stringify({
  members: { ['a'.repeat(64)]: 'a', ['b'.repeat(64)]: 'b' }, state: {
    users: [{ id: 'a', role: 'admin', name: '合成甲', active: true }, { id: 'b', role: 'buyer', name: '合成乙', active: true }],
    logSequence: 9, logs: [], samples: [{ id: 'kept' }],
  },
}) };

test('owner-approved export changes one bound admin and atomically records the change once', () => {
  const grant = planPermission(doc, 'a', 'grant', 'approval-A')!;
  const next = { ...doc, ...grant };
  const state = JSON.parse(grant.payload).state;
  assert.equal(next.revision, 4);
  assert.equal(state.users[0].sampleExport, true);
  assert.deepEqual(state.users[1], JSON.parse(doc.payload).state.users[1]);
  assert.deepEqual(state.samples, [{ id: 'kept' }]);
  assert.deepEqual(state.logs[0].changes, [{ field: '台账导出', before: '关闭', after: '开启' }]);
  assert.equal(planPermission(next, 'a', 'grant', 'approval-A'), null);
  assert.throws(() => planPermission(next, 'a', 'revoke', 'approval-A'));
  const revoke = planPermission(next, 'a', 'revoke', 'approval-B')!;
  assert.equal(JSON.parse(revoke.payload).state.users[0].sampleExport, undefined);
  assert.throws(() => planPermission({ ...doc, ...revoke }, 'a', 'grant', 'approval-A'));
});

test('invalid, unbound, disabled, and ambiguous grant targets are refused', () => {
  assert.throws(() => planPermission(doc, 'b', 'grant', 'approval-A'));
  assert.throws(() => planPermission({ ...doc, _id: 'main' }, 'a', 'grant', 'approval-A'));
  for (const mutate of [
    (p) => { delete p.members['a'.repeat(64)]; }, (p) => { p.members.other = 'a'; },
    (p) => { p.state.users[0].active = false; }, (p) => { p.state.users.push(p.state.users[0]); },
  ]) {
    const data = JSON.parse(doc.payload);
    mutate(data);
    assert.throws(() => planPermission({ ...doc, payload: JSON.stringify(data) }, 'a', 'grant', 'approval-A'));
  }
});


test('a substituted environment or application cannot address an identically named warehouse', () => {
  const target = JSON.parse(readFileSync(new URL('../config/demo-target.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => checkTarget(target));
  for (const key of Object.keys(target)) assert.throws(() => checkTarget({ ...target, [key]: 'other' }));
});

test('confirmation requires both the requested state and its audit at the applied revision', () => {
  const granted = { ...doc, ...planPermission(doc, 'a', 'grant', 'approval-real')! };
  assert.equal(verifyPermission(doc, 4, 'a', 'grant', 'approval-real'), false);
  assert.equal(verifyPermission(granted, 5, 'a', 'grant', 'approval-real'), false);
  assert.equal(verifyPermission(granted, 4, 'a', 'grant', 'different-approval'), false);
  assert.equal(verifyPermission(granted, 4, 'a', 'grant', 'approval-real'), true);
  const data = JSON.parse(doc.payload);
  data.members = { malformed: 'a' };
  assert.throws(() => planPermission({ ...doc, payload: JSON.stringify(data) }, 'a', 'grant', 'approval-real'));
});
