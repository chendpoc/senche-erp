import { excelTemplateNodes, formatDatasetEntries } from '../packages/utils/src/sample-view.ts';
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

test('Excel target choices preserve order, repeated nodes and client-specific labels', () => {
  const template = { layout_type: 'list_table', target_node_key: 'N2_WAREHOUSE_IN',
    fields: { node_keys: ['N1_SUBMIT', 'N2_WAREHOUSE_IN'] } };
  assert.deepEqual(excelTemplateNodes(template).map(node => node.name), ['收样入库', 'N1_SUBMIT', '收样入库']);
  assert.equal(excelTemplateNodes(template, { N1_SUBMIT: '买手提报' })[1].name, '买手提报');
  assert.deepEqual(excelTemplateNodes({ ...template, fields: {} }), []);
  assert.deepEqual(excelTemplateNodes({ ...template, layout_type: 'bom' }), []);
});

test('dataset rows preserve value order and wire values when formatted', () => {
  assert.deepEqual(formatDatasetEntries({ a: null, b: [1], c: false, d: 'x' }),
    ['a：null', 'b：[1]', 'c：false', 'd：x']);
});

test('storage-safe phone masks and measured totals retain caller precision', async () => {
  const { maskPhoneDigits } = await import('../packages/utils/src/phone.ts');
  const { nonnegativeNumber, sumMeasuredValues } = await import('../packages/utils/src/numbers.ts');
  assert.equal(maskPhoneDigits('13800001234'), '138****1234');
  assert.deepEqual([0, -1, NaN, Infinity, '0.25', 0.00025].map(nonnegativeNumber), [0, null, null, null, null, 0.00025]);
  assert.equal(sumMeasuredValues([0.00025, 0.125]), 0.12525);
  assert.equal(sumMeasuredValues([1, null]), null);
  assert.equal(sumMeasuredValues([]), 0);
});

test('date-time primitives preserve UTC schedules, Beijing output and host-local wall time', async () => {
  const {
    addUtcDays, formatBeijingDateTime, formatBeijingFileTimestamp, formatLocalDateTime, parseBeijingWallDate,
  } = await import('../packages/utils/src/date-time.ts');
  assert.equal(addUtcDays('2028-02-01', 29), '2028-03-01');
  assert.equal(addUtcDays('2025-02-29', 29), '2025-03-30');
  assert.equal(addUtcDays('not-a-date', 1), null);
  assert.equal(formatLocalDateTime(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02 03:04:05');
  assert.equal(formatBeijingDateTime('2025-12-31T16:15:00Z'), '2026-01-01 00:15:00');
  assert.equal(formatBeijingFileTimestamp('2025-12-31T16:15:00Z'), '20260101001500');
  assert.throws(() => formatBeijingDateTime('invalid'), RangeError);
  assert.equal(parseBeijingWallDate('2026-01-01 00:15:00').toISOString(), '2026-01-01T00:15:00.000Z');
  assert.equal(parseBeijingWallDate('2025-12-31T16:15:00Z').toISOString(), '2026-01-01T00:15:00.000Z');
  assert.equal(Number.isNaN(parseBeijingWallDate('invalid').getTime()), true);
});
