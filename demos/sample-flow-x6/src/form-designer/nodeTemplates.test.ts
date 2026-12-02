import assert from 'node:assert/strict';
import { test } from 'node:test';
import { positions } from '../flow.ts';
import { confirmationForms, confirmationGroups, type ConfirmationDefinition } from '../product.ts';
import { formNumbers, libraryForms, numberedFormTitle, saveNodeTemplate, updateLibrary } from './library.ts';
import { nodeFormIds, nodeForms } from './nodeTemplates.ts';
import { parseSchema } from './schema.ts';

test('each current node references existing valid templates with stable seeded IDs', () => {
  assert.deepEqual(Object.keys(nodeFormIds).sort(), Object.keys(positions).sort());
  const templateIds = new Set(nodeForms.map(form => form.id));
  assert.equal(templateIds.size, nodeForms.length);
  for (const form of nodeForms) {
    assert.ok(parseSchema(form).fields.length > 0, form.id);
  }
  for (const ids of Object.values(nodeFormIds)) {
    assert.ok(ids.length > 0);
    for (const id of ids) assert.ok(templateIds.has(id), id);
  }
  assert.deepEqual(nodeFormIds.quality, ['quality-review']);
  assert.deepEqual(nodeFormIds.inbound, ['sample-receipt']);
  assert.ok(nodeFormIds.retained.includes('testing-cost'));
});

test('detailed information templates mirror the current business fields and required settings', () => {
  assert.equal(nodeFormIds.orderPrepare.length, confirmationGroups.length);
  for (const [index, group] of confirmationGroups.entries()) {
    const definition: ConfirmationDefinition = confirmationForms[group];
    const form = nodeForms.find(entry => entry.id === nodeFormIds.orderPrepare[index]);
    assert.ok(form);
    assert.equal(form.title, definition.label);
    assert.deepEqual(form.fields.map(({ key, label, required, type }) => ({ key, label, required, type })),
      definition.fields.map(({ key, label, required, multiline }) => ({
        key, label, required: Boolean(required), type: multiline ? 'textarea' : 'text',
      })));
  }
});

test('old empty built-in overrides remain viewable and cannot be saved without fields', () => {
  const form = nodeForms.find(entry => entry.id === nodeFormIds.pricing[0])!;
  const empty = { ...form, title: '审核报价', fields: [] };
  const library = { templates: [empty], archivedIds: [] };
  const current = libraryForms(library).find(entry => entry.id === form.id)!;
  assert.equal(current.title, empty.title);
  assert.deepEqual(current.fields, form.fields);
  assert.throws(() => updateLibrary(library, empty, 'save'), /至少需要一个字段/);
});

test('editing at a node preserves shared templates and reuses its own private template', () => {
  const form = nodeForms.find(entry => entry.id === nodeFormIds.pricing[0])!;
  const first = saveNodeTemplate({ templates: [], archivedIds: [] }, {}, 'pricing', form);
  const own = first.library.templates[0];
  assert.notEqual(first.bindings.pricing, form.id);
  assert.equal(first.bindings.pricing, own.id);
  const different = { ...own, title: '改过的表单' };
  const shared = saveNodeTemplate(first.library, { ...first.bindings, review: own.id }, 'review', different);
  assert.equal(shared.bindings.pricing, own.id);
  assert.notEqual(shared.bindings.review, own.id);
  assert.equal(shared.library.templates.find(entry => entry.id === own.id)?.title, own.title);
  const again = saveNodeTemplate(first.library, first.bindings, 'pricing', different);
  assert.equal(again.bindings.pricing, own.id);
  assert.equal(again.library.templates.length, 1);
  assert.equal(again.library.templates[0].title, different.title);
  assert.throws(() => saveNodeTemplate(first.library, first.bindings, 'pricing', { ...different, fields: [] }), /至少添加一个表单项/);
});

test('form numbers follow the full catalog and keep original template names', () => {
  const library = { templates: [], archivedIds: [] };
  const builtIn = libraryForms(library);
  const original = builtIn[0];
  assert.equal(numberedFormTitle(original, formNumbers(builtIn)), `01 ${original.title}`);
  assert.equal(original.id, nodeFormIds.created[0]);
  assert.equal(formNumbers(builtIn).get(nodeFormIds.inbound[0]), '02');

  const custom = { ...original, id: 'custom-numbering-example', title: '新表单' };
  const saved = updateLibrary(library, custom, 'save');
  const archived = updateLibrary(saved, original, 'archive');
  const numbers = formNumbers(libraryForms(saved));
  assert.deepEqual(formNumbers(libraryForms(archived)), numbers);
  assert.deepEqual(formNumbers(libraryForms(updateLibrary(archived, original, 'restore'))), numbers);
  assert.equal(numberedFormTitle(custom, numbers), `${String(builtIn.length + 1)} 新表单`);
  assert.equal(saved.templates[0].title, '新表单');
});
