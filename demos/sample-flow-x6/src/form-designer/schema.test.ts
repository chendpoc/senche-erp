import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exampleForms, importSchema, moveField, parseSchema, previewErrors, previewName, schemaJson } from './schema.ts';

test('an exported schema round-trips nested details and keeps only design fields', () => {
  const source = { ...exampleForms[2], submissions: [{ vendor: '仅用于试填' }] };
  const parsed = importSchema(schemaJson(source, true));
  assert.notEqual(parsed.id, source.id);
  assert.deepEqual({ ...parsed, id: source.id }, exampleForms[2]);
  assert(!schemaJson(parsed).includes('仅用于试填'));
});

test('invalid keys, types, nested details, number ranges and option values fail import', () => {
  const source = exampleForms[0];
  const [qualification, capacity] = source.fields;
  for (const field of [
    { ...qualification, id: 'constructor' },
    { ...qualification, key: '空 格' },
    { ...qualification, type: 'Unknown' },
    { ...qualification, options: [{ label: '一样', value: 'dup' }, { label: '重复', value: 'dup' }] },
    { ...capacity, min: 20, max: 10 },
  ]) {
    assert.throws(() => parseSchema({ ...source, fields: [field] }));
  }
  assert.throws(() => parseSchema({ ...source, fields: [qualification, { ...capacity, key: qualification.key }] }), /字段键重复/);
  const repeat = exampleForms[2].fields.find((entry) => entry.type === 'repeat')!;
  assert.throws(() => parseSchema({ ...source, fields: [{ ...repeat, columns: [repeat] }] }), /一层/);
  assert.throws(() => importSchema('{"schemaVersion":2}'), /版本/);
});

test('preview rejects empty, out-of-range, unlisted and invalid attachment values', () => {
  const data = new FormData();
  const form = exampleForms[0];
  const [qualification, capacity, date, credentials, attachment] = form.fields;
  data.set(qualification.id, 'not-a-choice');
  data.set(capacity.id, '-1');
  data.set(date.id, '2026-02-31');
  data.set(credentials.id, ' ');
  data.set(attachment.id, 'a string');
  assert.deepEqual(Object.keys(previewErrors(form, data, {})), form.fields.slice(0, 5).map((entry) => entry.id));
  data.set(qualification.id, 'complete');
  data.set(capacity.id, '0');
  data.set(date.id, '2026-02-28');
  data.set(credentials.id, '核验完成');
  data.set(attachment.id, new File(['abc'], 'preview.txt'));
  assert.deepEqual(Object.keys(previewErrors(form, data, {})), []);
  assert(!schemaJson(form).includes('preview.txt'));
});

test('preview validates each repeating row independently and never copies values to the schema', () => {
  const form = exampleForms[2];
  const table = form.fields.find((entry) => entry.type === 'repeat')!;
  const data = new FormData();
  data.set('vendor', '试填检测机构');
  data.set('quotedOn', '2026-12-02');
  assert.deepEqual(Object.keys(previewErrors(form, data, {})), ['items']);
  const rows = { items: ['one', 'two'] };
  for (const column of table.columns) data.set(previewName(column, table, 'one'), '1');
  assert.deepEqual(Object.keys(previewErrors(form, data, rows)), table.columns.map((column) => previewName(column, table, 'two')));
  assert(!schemaJson(form).includes('试填检测机构'));
});

test('drop slots keep the exact chosen insert position in both directions', () => {
  assert.deepEqual(moveField(['a', 'b', 'c', 'd'], 0, 3), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveField(['a', 'b', 'c', 'd'], 3, 1), ['a', 'd', 'b', 'c']);
  assert.deepEqual(moveField(['a', 'b', 'c', 'd'], 2, 3), ['a', 'b', 'c', 'd']);
});

test('template edits keep the same ID and archiving is reversible without changing the schema', async () => {
  const { parseLibrary, updateLibrary } = await import('./library.ts');
  const sample = exampleForms[0];
  const oldStorage = parseLibrary(JSON.stringify([sample]));
  const renamed = { ...sample, title: '品控审核记录' };
  const edited = updateLibrary(oldStorage, renamed, 'save');
  assert.deepEqual(edited.templates, [renamed]);
  const archived = updateLibrary(edited, renamed, 'archive');
  assert.deepEqual(parseLibrary(JSON.stringify(archived)), { templates: [renamed], archivedIds: [renamed.id] });
  assert.throws(() => updateLibrary(archived, sample, 'save'), /已归档/);
  assert.deepEqual(updateLibrary(archived, renamed, 'restore'), edited);
  assert.throws(() => updateLibrary(edited, { ...sample, title: ' ' }, 'archive'), /表单名称/);
});

test('the same exported JSON renders a portable business payload with typed keys', async () => {
  const { createRequire } = await import('node:module');
  const { buildFormSubmission } = await import('./schema.ts');
  const fixture = createRequire(import.meta.url)('../../../../tests/fixtures/workflow-testing-cost.ts');
  const schema = parseSchema(JSON.parse(schemaJson(fixture)));
  assert.deepEqual(schema, exampleForms[2]);
  const input = { vendor: ' 某检测机构 ', quotedOn: '2026-12-02', items: [
    { scope: '外观', standard: '验收标准', price: '85.50' },
  ], other: 'unknown' };
  const { submission } = buildFormSubmission(schema, input);
  assert.deepEqual(JSON.parse(JSON.stringify(submission)), {
    schemaVersion: 1, formId: 'testing-cost',
    values: { vendor: '某检测机构', quotedOn: '2026-12-02', items: [{ scope: '外观', standard: '验收标准', price: 85.5 }] },
    attachments: [],
  });
  assert.equal(buildFormSubmission(schema, { ...input, items: [{ ...input.items[0], price: '-1' }] }).errors?.['items.0.price'], '不能小于 0。');
  const attachment = { name: '资质.pdf', size: 20, tempFilePath: 'wxfile://tmp_preview' };
  const prepared = buildFormSubmission(exampleForms[0], { qualification: 'complete', capacity: 0, credentials: '齐全', attachments: attachment });
  assert.equal(prepared.submission?.values.capacity, 0);
  assert.equal(prepared.submission?.values.attachments, undefined);
  assert.deepEqual(prepared.submission?.attachments, [{ fieldPath: 'attachments', file: attachment }]);
});
