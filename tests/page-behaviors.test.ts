import assert from 'node:assert/strict';
import test from 'node:test';
import { withAuthGuard, withSubmitLock } from '../apps/miniprogram/behaviors/page.ts';
import { withPagedList } from '../packages/request/src/index.ts';

test('RBAC permission denial takes precedence over legacy administrator fallback', () => {
  const legacy = () => assert.fail('legacy role should not be consulted');
  const access = { hasPerm: () => false };
  assert.equal(withAuthGuard(access, { permissions: [] })('manage', legacy), false);
  assert.equal(withAuthGuard({ ...access, usesRbac: () => true }, {})('manage', legacy), false);
  assert.equal(withAuthGuard(access, {})('manage', true), true);
});

test('submit lock rejects overlapping work and avoids page updates after unload', async () => {
  const page = {
    data: { busy: false }, setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
  };
  let active = true;
  let finish!: () => void;
  const pending = withSubmitLock(page, () => new Promise(resolve => { finish = resolve; }), {}, () => active);
  assert.equal(page.data.busy, true);
  await withSubmitLock(page, async () => assert.fail('duplicate submit'));
  active = false;
  finish();
  await pending;
  assert.equal(page.data.busy, true);
});

test('a paged list stops reading after invalidation and discards partial rows', async () => {
  const seen: number[] = [];
  const result = await withPagedList(async page => {
    seen.push(page);
    return { rows: [page], hasMore: true };
  }, () => seen.length < 2);
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(result, []);
});
