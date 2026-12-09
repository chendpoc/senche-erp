import { syncMiniPackages } from '../scripts/sync-mini-packages.ts';
import { formatUtcDate, isCalendarDate } from '../packages/utils/src/calendar.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeListQuery } from '../packages/utils/src/index.ts';

test('list query normalization preserves invalid values for downstream schema validation', () => {
  const input = { page: '001', pageSize: '-2', active: 'true', enabled: 'false', q: 'red' };
  assert.deepEqual(normalizeListQuery(input, 'active'), { ...input, page: 1, active: true });
  assert.deepEqual(normalizeListQuery(input, 'enabled'), { ...input, page: 1, enabled: false });
  assert.equal(input.page, '001');
});

test('calendar validation rejects normalized overflow and respects UTC day boundaries', () => {
  assert.equal(isCalendarDate('2024-02-29'), true);
  for (const date of ['2025-02-29', '2026-13-01', '2026-1-01', '02026-01-01']) {
    assert.equal(isCalendarDate(date), false);
  }
  assert.equal(formatUtcDate(new Date('2026-01-01T00:15:00+08:00')), '2025-12-31');
});

test('WeChat runtime packages match the canonical workspace sources', () => {
  syncMiniPackages(true);
});
