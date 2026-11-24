/**
 * 跨实例额度与同票租约的离线回归（CDPF-26 接线批次）。
 *
 * 本模块是纯函数：状态由调用方随仓库文档一起 CAS 提交，所以这里只验证判定与折叠本身，
 * 不涉及出站、云函数文档或多实例时序。
 */
import type { LimiterModule, TrackingQuota } from '../cloudfunctions/sencheWarehouse/tracking/types.ts';

const test = require('node:test');
const assert = require('node:assert/strict');
const limiter: LimiterModule = require('../cloudfunctions/sencheWarehouse/tracking/limiter.ts');

const { LIMITS, readTrackingQuota, admitTrackingQuery } = limiter;
const NOW = Date.parse('2026-11-24T10:00:00.000Z');
const empty = (): TrackingQuota => ({ leases: {}, members: {} });

test('坏形状的额度记录按不存在处理，可判定的部分照常保留', () => {
  assert.deepEqual(readTrackingQuota(undefined), empty());
  assert.deepEqual(readTrackingQuota('nope'), empty());
  assert.deepEqual(readTrackingQuota([]), empty());
  const quota = readTrackingQuota({
    leases: { 'parcel-1': { until: NOW + 1000 }, bad: { until: 'later' }, null: null, array: [] },
    members: { 'buyer-1': { from: NOW - 1000, count: 3 }, broken: { from: NOW, count: -1 }, nan: { from: 'x', count: 1 } },
  });
  assert.deepEqual(quota, {
    leases: { 'parcel-1': { until: NOW + 1000 } },
    members: { 'buyer-1': { from: NOW - 1000, count: 3 } },
  });
});

test('放行时同时写入同票租约与成员计数，且不改动传入的额度', () => {
  const quota = empty();
  const result = admitTrackingQuery({ quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(result.admitted, true);
  if (!result.admitted) return;
  assert.deepEqual(result.quota, {
    leases: { 'parcel-1': { until: NOW + LIMITS.ticketCooldownMs } },
    members: { 'buyer-1': { from: NOW, count: 1 } },
  });
  // 纯函数：判定失败要用调用方重读的旧状态重算，不能被上一次判定污染
  assert.deepEqual(quota, empty());
});

test('同票在冷却期内一律拒绝，并给出还要等多少秒', () => {
  const first = admitTrackingQuery({ quota: empty(), ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(first.admitted, true);
  if (!first.admitted) return;
  const again = admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW + 60_000 });
  assert.deepEqual(again, {
    admitted: false,
    retryAfterSeconds: Math.ceil((LIMITS.ticketCooldownMs - 60_000) / 1000),
  });
  // 租约按票而不是按人：同一票换个人查也挡住，供应商侧的间隔是按票算的
  assert.equal(admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-2', now: NOW }).admitted, false);
});

test('冷却到期后同一票可以再查', () => {
  const first = admitTrackingQuery({ quota: empty(), ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(first.admitted, true);
  if (!first.admitted) return;
  const later = NOW + LIMITS.ticketCooldownMs + 1;
  const reopened = admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-1', now: later });
  assert.equal(reopened.admitted, true);
  if (!reopened.admitted) return;
  assert.deepEqual(reopened.quota.leases, { 'parcel-1': { until: later + LIMITS.ticketCooldownMs } });
});

test('成员窗口内超过次数上限后拒绝，窗口滑动后恢复', () => {
  let quota = empty();
  for (let index = 0; index < LIMITS.memberWindowCount; index += 1) {
    const admitted = admitTrackingQuery({ quota, ticket: `parcel-${index}`, member: 'buyer-1', now: NOW });
    assert.equal(admitted.admitted, true, `第 ${index + 1} 次应放行`);
    if (!admitted.admitted) return;
    quota = admitted.quota;
  }
  const blocked = admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-1', now: NOW + 1000 });
  assert.equal(blocked.admitted, false);
  if (blocked.admitted) return;
  assert.equal(blocked.retryAfterSeconds, Math.ceil((LIMITS.memberWindowMs - 1000) / 1000));
  // 别人的窗口不受影响：限流按成员算，一个人打满不挡住同事
  assert.equal(admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-2', now: NOW + 1000 }).admitted, true);
  // 窗口过期后重新从 1 计数
  const afterWindow = admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-1', now: NOW + LIMITS.memberWindowMs });
  assert.equal(afterWindow.admitted, true);
  if (!afterWindow.admitted) return;
  assert.deepEqual(afterWindow.quota.members['buyer-1'], { from: NOW + LIMITS.memberWindowMs, count: 1 });
});

test('被拒绝的调用不占用成员额度，也不延长同票冷却', () => {
  const first = admitTrackingQuery({ quota: empty(), ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(first.admitted, true);
  if (!first.admitted) return;
  const before = JSON.stringify(first.quota);
  admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW + 1000 });
  assert.equal(JSON.stringify(first.quota), before);
});

test('过期条目在下次判定时被清掉，文档不会无限增长', () => {
  const quota: TrackingQuota = {
    leases: { stale: { until: NOW - 1 }, fresh: { until: NOW + 1000 } },
    members: { old: { from: NOW - LIMITS.memberWindowMs, count: 9 }, 'buyer-1': { from: NOW, count: 1 } },
  };
  const admitted = admitTrackingQuery({ quota, ticket: 'parcel-9', member: 'buyer-1', now: NOW });
  assert.equal(admitted.admitted, true);
  if (!admitted.admitted) return;
  assert.deepEqual(Object.keys(admitted.quota.leases).sort(), ['fresh', 'parcel-9']);
  assert.deepEqual(Object.keys(admitted.quota.members), ['buyer-1']);
});

test('租约与成员条目都有上限，超出时丢掉最接近到期的那部分', () => {
  const leases: TrackingQuota['leases'] = {};
  for (let index = 0; index < LIMITS.maxLeases + 5; index += 1) leases[`parcel-${index}`] = { until: NOW + 1000 + index };
  const admitted = admitTrackingQuery({ quota: { leases, members: {} }, ticket: 'fresh', member: 'buyer-1', now: NOW });
  assert.equal(admitted.admitted, true);
  if (!admitted.admitted) return;
  const keys = Object.keys(admitted.quota.leases);
  assert.equal(keys.length, LIMITS.maxLeases);
  assert.ok(keys.includes('fresh'));
  // 先到期的最没有保护价值，先丢它们
  assert.ok(!keys.includes('parcel-0'));
  assert.ok(keys.includes(`parcel-${LIMITS.maxLeases + 4}`));
});
