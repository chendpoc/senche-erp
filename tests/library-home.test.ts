const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const { parseTemplate } = require('../tools/quality/wxml.ts');

type Scope = Record<string, unknown>;
type Node = { kind: string; name: string; value: string; attrs: { name: string; value: string }[]; children: Node[] };
type Tag = { name: string; attrs: Record<string, string>; scope: Scope; content: string };
const template = (path: string): Node[] => {
  const file = require.resolve(path);
  const nodes = parseTemplate(readFileSync(file, 'utf8')) as Node[];
  const imports = new Map<string, Node[]>();
  for (const node of nodes.filter(item => item.name === 'import')) {
    const source = node.attrs.find(attr => attr.name === 'src')!.value;
    for (const definition of template(resolve(dirname(file), source))) {
      const name = definition.attrs?.find(attr => attr.name === 'name')?.value;
      if (definition.name === 'template' && name) imports.set(name, definition.children);
    }
  }
  const expand = (items: Node[]): Node[] => items.flatMap(node => {
    if (node.name === 'include') {
      const source = node.attrs.find(attr => attr.name === 'src')!.value;
      return template(resolve(dirname(file), source)).filter(child => child.name !== 'template');
    }
    const use = node.name === 'template' && node.attrs.find(attr => attr.name === 'is')?.value;
    if (use && !imports.has(use)) throw new Error('Missing template import in ' + file + ': ' + use);
    return [{ ...node, children: use ? imports.get(use)! : expand(node.children || []) }];
  });
  return expand(nodes);
};
const home = template('../apps/miniprogram/pages/samples/index.wxml');
const card = template('../apps/miniprogram/components/sample-card/index.wxml');
const expression = (binding: string, scope: Scope) => runInNewContext(binding.slice(2, -2), scope);
const value = (binding: string, scope: Scope) => binding.startsWith('{{') ? expression(binding, scope) : binding;

// Follow the WXML branches and lists before inspecting event bindings. Searching the source alone
// matches controls inside the other role's screen and popups that haven't been opened.
function visibleTags(nodes: Node[], scope: Scope, templates = new Map(
  nodes.filter((node) => node.name === 'template').flatMap((node) =>
    node.attrs.filter((attr) => attr.name === 'name').map((attr) => [attr.value, node.children] as const)),
)): Tag[] {
  const tags: Tag[] = [];
  let matched = false;
  for (const node of nodes) {
    if (node.kind !== 'element') continue;
    const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name.replace(/^:/, ''), value]));
    if (node.name === 'template' && attrs.name) continue;
    const loop = attrs['wx:for'];
    const loopValue = loop ? expression(loop, scope) : [];
    const loopRows = Array.isArray(loopValue) ? loopValue
      : typeof loopValue === 'number' ? Array.from({ length: loopValue }) : [];
    if (loop && !Array.isArray(loopValue) && typeof loopValue !== 'number') throw new Error(`Invalid wx:for ${loop}: ${String(loopValue)}`);
    const contexts = loop
      ? loopRows.map((item: unknown) => ({ ...scope, [attrs['wx:for-item'] || 'item']: item }))
      : [scope];
    for (const context of contexts) {
      if ('wx:if' in attrs) matched = false;
      if (('wx:elif' in attrs || 'wx:else' in attrs) && matched) continue;
      const condition = attrs['wx:if'] || attrs['wx:elif'];
      if (condition && !expression(condition, context)) continue;
      matched = true;
      if (node.name === 't-popup' && !expression(attrs.visible, context)) continue;
      const content = node.children.filter((child) => child.kind === 'text').map((child) => child.value).join('');
      tags.push({ name: node.name, attrs, scope: context, content });
      const templateScope = node.name === 'template' && attrs.is && attrs.data
        ? { ...context, ...expression('{{({' + attrs.data.slice(2, -2) + '})}}', context) } : context;
      tags.push(...visibleTags(templates.get(attrs.is) || node.children, templateScope, templates));
    }
  }
  return tags;
}

const sample = { id: 'sample', name: '保温杯', code: 'SP-15', ownerName: '现负责人', submitterName: '最初提交人', quantity: 17 };
const runtime = globalThis as unknown as Record<string, unknown>;
type PageDefinition = {
  data: Scope;
  changeTab(event: { currentTarget: { dataset: { tab: string } } }): void;
  receive(): void;
  showLogs(): void;
  openScan(): void;
  realScan(): void;
  finishCamera(): Promise<void>;
};
let definition: PageDefinition;
runtime.Page = (page: PageDefinition) => { definition = page; };
require('../apps/miniprogram/pages/samples/index.ts');

function screen(role: string, tab = 'library', overrides: Scope = {}) {
  return visibleTags(home, {
    ...definition.data, access: { meeting: role === 'admin', create: true, members: role === 'admin', categories: role === 'admin', shelves: role === 'admin', archive: role === 'admin', export: role === 'admin' },
    user: { id: 'user', name: '测试员', role, canWorkbench: role === 'admin', canReceive: role === 'admin' }, tab, loading: false, isCloud: true,
    filtered: [sample], styleRows: [{ id: 'type', count: 1, selectable: true }], expandedType: 'type', expandedBatches: [sample], pendingReceive: [], myTransit: [], hasFilters: false,
    ...overrides,
  });
}

const bound = (tags: Tag[], action: string) => tags.some(({ attrs }) =>
  Object.entries(attrs).some(([key, value]) => key.startsWith('bind') && value === action));

for (const role of ['admin', 'buyer']) {
  test(`${role} opens borderless sample cells with role-appropriate actions`, () => {
    const tags = screen(role);
    const cells = tags.filter(({ attrs }) => attrs['bind:tap'] === 'openLibrarySample');
    assert.equal(cells.length, 1);
    assert.ok(cells[0].attrs.class.includes('library-cell'), 'library results use borderless cells');
    assert.equal(value(cells[0].attrs['data-id'], cells[0].scope), sample.id);
    assert.equal(cells[0].attrs['bind:tap'], 'openLibrarySample');
    assert.ok(!tags.some(({ name }) => name === 'sample-card'), 'cloud results do not use demo cards');
    for (const action of ['openScan', 'search', 'openCategories', 'toggleStyle', 'addSample', 'appendBatch']) {
      assert.ok(bound(tags, action), `missing library action: ${action}`);
    }
    const filter = screen(role, 'library', { filterVisible: true, categoryVisible: true });
    assert.equal(bound(filter, 'selectDraftArchive'), role === 'admin', 'archive draft permission');
    assert.equal(bound(screen(role, 'profile'), 'showLogs'), true, 'profile logs');
    assert.equal(bound(screen(role, 'profile'), 'manageUsers'), role === 'admin', 'member management');
    for (const action of ['unclaimed', 'toggleArchive']) assert.ok(!bound(tags, action), action);
    assert.ok(!bound(tags, 'findCode'), 'inventory overview must stay off the library home');
    assert.equal(screen(role, 'profile').some(tag => tag.attrs.url === '/pages/meetings/index'), role === 'admin');
    const todo = screen(role, 'todo');
    assert.ok(!bound(todo, 'findCode'));
    for (const action of ['manageUsers', 'unclaimed', 'toggleArchive', 'toggleTypes', 'toggleShelves']) assert.ok(!bound(todo, action), action);
    assert.equal(bound(screen(role, 'profile'), 'manageUsers'), role === 'admin');
    assert.ok(!screen(role, 'profile').some(tag => tag.attrs.url === '/pages/sample-export/index'));
    assert.ok(!todo.some(tag => tag.attrs.url === '/pages/sample-export/index'));
  });
}

test('administrator opens real receipt tasks, logs, and local core tabs', () => {
  const tags = screen('admin');
  const page = { ...definition, data: { ...definition.data, user: { canWorkbench: true },
    todoOverview: { receive: { rows: [{ sampleId: 'sample' }] }, inbound: { rows: [] }, workflow: { rows: [] } } },
  setData(patch: Scope) { Object.assign(this.data, patch); } };
  let destination = '';
  runtime.wx = { navigateTo({ url }: { url: string }) { destination = url; }, pageScrollTo() {} };
  const todo = screen('admin', 'todo', { todoStatus: 'ready', todoOverview: page.data.todoOverview });
  assert.ok(bound(todo, 'openTodoItem'));
  page.openTodoItem({ currentTarget: { dataset: { kind: 'receive', index: 0 } } });
  const profile = screen('admin', 'profile');
  assert.ok(bound(profile, 'showLogs'));
  page.showLogs();
  assert.equal(destination, '/pages/sample-receive/index?id=sample');
  assert.equal(page.data.logsVisible, true);
  const tabbar = tags.find(({ name }) => name === 'erp-tabbar');
  assert.equal(tabbar?.attrs['bind:change'], 'changeMainTab');
  for (const [tab, selected] of [['workbench', 'todo'], ['profile', 'profile']]) {
    page.setTab(tab);
    assert.equal(page.data.tab, selected);
  }
});

test('workbench is only a todo alias and all core users keep the shared todo tab', () => {
  for (const role of ['internalBuyer', 'buyer', 'warehouse_operator']) {
    const controls = screen(role, 'profile').filter(tag => tag.attrs['bind:tap'] === 'changeTab');
    assert.ok(!controls.some(tag => value(tag.attrs['data-tab'] || '', tag.scope) === 'workbench'));
    const page = { ...definition, data: { ...definition.data, user: { role, canWorkbench: false } },
      setData(patch: Scope) { Object.assign(this.data, patch); } };
    page.changeTab({ currentTarget: { dataset: { tab: 'workbench' } } });
    assert.equal(page.data.tab, 'todo');
  }
});

test('library camera ignores repeated taps until cancellation or lookup completion', async () => {
  type Camera = { fail(error: { errMsg: string }): void; success(result: { result: string }): void };
  const cameras: Camera[] = [];
  runtime.wx = { scanCode(options: Camera) { cameras.push(options); } };
  let complete!: () => void;
  let resolvedCode = '';
  const page = {
    ...definition, data: { ...definition.data, loading: false, user: { id: 'member' } },
    libraryHidden: false,
    setData(patch: Scope) { Object.assign(this.data, patch); },
    resolveInput(code: string) {
      resolvedCode = code;
      return new Promise<void>(resolve => { complete = resolve; });
    },
  };
  page.openScan();
  page.realScan();
  page.realScan();
  assert.equal(cameras.length, 1);
  cameras[0].fail({ errMsg: 'scanCode:fail cancel' });
  page.realScan();
  assert.equal(cameras.length, 2);
  page.libraryHidden = true;
  cameras[1].success({ result: 'SP-15' });
  assert.equal(resolvedCode, '');
  page.libraryHidden = false;
  const lookup = page.finishCamera();
  assert.equal(resolvedCode, 'SP-15');
  page.realScan();
  assert.equal(cameras.length, 2);
  complete();
  await lookup;
  page.realScan();
  assert.equal(cameras.length, 3);
});

test('compact cards distinguish original submitter, quantity and archived physical stock by role', () => {
  function cardText(adminView: boolean, deleted: boolean) {
    const tags = visibleTags(card, { sample: { ...sample, deleted }, compact: true, adminView, imageSrc: '', shelfText: '', compactStatus: '已入库' });
    return tags.map(({ content, scope }) => content.replace(/{{[^{}]+}}/g, (binding) => expression(binding, scope))).join(' ');
  }
  assert.match(cardText(true, false), /最初提交人/);
  assert.match(cardText(true, false), /17/);
  assert.doesNotMatch(cardText(true, false), /已归档/);
  assert.match(cardText(true, true), /已归档/);
  assert.match(cardText(false, false), /现负责人/);
  assert.doesNotMatch(cardText(false, true), /最初提交人|已归档/);
});

test('cloud profiles omit the admission shortcut and keep membership management role-specific', () => {
  for (const role of ['buyer', 'admin']) {
    const tags = visibleTags(home, { ...definition.data, isCloud: true, user: { id: 'member', role }, tab: 'profile', loading: false });
    assert.equal(bound(tags, 'authorizePhone'), false);
    assert.equal(bound(tags, 'switchRole'), false);
    assert.ok(bound(tags, 'showMine'));
    assert.ok(bound(tags, 'showLogs'));
    assert.equal(bound(screen(role, 'profile'), 'manageUsers'), role === 'admin');
    assert.ok(!bound(screen(role, 'todo'), 'manageUsers'));
  }
  const gate = { ...definition.data, isCloud: true, user: {}, loading: false, accessDenied: true };
  const button = visibleTags(home, gate).find(({ attrs }) => attrs['bind:tap'] === 'openAdmission');
  assert.ok(button);
  const revoked = visibleTags(home, gate);
  assert.ok(!bound(revoked, 'authorizePhone'));
  assert.ok(!bound(revoked, 'openScan'));
  assert.ok(bound(revoked, 'refresh'));
});

test('real workflow tasks stay inside todo and absent from the cloud profile', () => {
  const task = { id: 'task-probe', title: '待办探针', sampleId: 'sample', sampleName: '样品', sampleCode: 'S-1', bucket: 'approve', bucketLabel: '待审批' };
  for (const role of ['buyer', 'admin']) {
    const todoOverview = {
      receive: { rows: [], total: 0, availability: 'ready' },
      inbound: { rows: [], total: 0, availability: 'ready' },
      workflow: { rows: [task], total: 1, availability: 'ready' },
    };
    const todo = screen(role, 'todo', { todoStatus: 'ready', todoOverview, workflowRows: [task] });
    assert.ok(!bound(todo, 'findCode'));
    assert.equal(bound(todo, 'openTodoItem'), true);
    const profile = screen(role, 'profile');
    assert.ok(bound(profile, 'showMine') && bound(profile, 'showLogs'));
    assert.ok(!bound(profile, 'findCode') && !bound(profile, 'openTodoItem'));
    assert.ok(!profile.some(tag => tag.attrs.class === 'summary'));
  }

  const shell = home.find(node => node.attrs?.some(attr => attr.value?.includes('sample-page')));
  const tabs = shell!.children.find(node => node.name === 'block' && node.attrs.some(attr => attr.name === ':wx:if' && attr.value === '{{user.id && !loading}}'))!;
  const pane = tabs.children.find(node => node.name === 'view' &&
    node.attrs.some(attr => attr.name === ':wx:if' && attr.value === "{{tab === 'todo'}}"))!;
  assert.ok(pane);
  assert.ok(pane.children.some(node => node.attrs?.some(attr => attr.value === 'todo-sections')));
});

test('style lookup separates specifications, selects a specific batch and applies submission, responsibility and history filters', async t => {
  const types = [
    { id: 's', name: '随行杯', code: 'K-1', spec: '350 mL' },
    { id: 'l', name: '随行杯', code: 'K-2', spec: '500 mL' },
  ];
  const first = { ...sample, id: 'a', typeId: 's', typeCode: 'K-1', category: [], code: 'P-01', ownerId: 'other', submitterId: 'me' };
  const second = { ...first, id: 'b', code: 'P-02', ownerId: 'me', submitterId: 'other' };
  const large = { ...second, id: 'c', typeId: 'l', typeCode: 'K-2', code: 'P-03' };
  const archived = { ...first, id: 'd', code: 'P-04', deleted: true };
  const page = { ...definition, data: { ...structuredClone(definition.data), user: { id: 'me', role: 'buyer' },
    types, samples: [first, second, large], archivedSamples: [archived],
    batchGroups: [{ typeId: 's', batchIds: ['a','b','d'] }, { typeId: 'l', batchIds: ['c'] }] },
    setData(patch) { Object.assign(this.data, patch); } };
  const query = value => page.search({ detail: { value } });
  const choose = id => page.toggleStyle({ currentTarget: { dataset: { id } } });
  const selectRelation = value => page.pickRelation({ detail: { value } });
  const summaries = () => page.data.styleRows.map(s => [s.spec, s.count]);
  const batchIds = () => page.data.expandedBatches.map(b => b.id);
  query('随行杯');
  assert.deepEqual(summaries(), [['350 mL', 2], ['500 mL', 1]]);
  query('500 ml');
  assert.deepEqual(summaries(), [['500 mL', 1]]);
  query('P-02');
  choose('s');
  assert.deepEqual(batchIds(), ['a', 'b']);
  const routes = [];
  runtime.wx = { navigateTo({ url }) { routes.push(url); } };
  t.after(() => { delete runtime.wx; });
  for (const id of batchIds()) page.openLibrarySample({ detail: { id } });
  assert.deepEqual(routes, ['/pages/sample-detail/index?id=a', '/pages/sample-detail/index?id=b']);
  query('K-1');
  selectRelation(1);
  assert.deepEqual(batchIds(), ['a']);
  selectRelation(2);
  assert.deepEqual(batchIds(), ['b']);
  selectRelation(0);
  page.pickArchiveScope({ detail: { value: 1 } });
  assert.deepEqual(batchIds(), ['a','b']);
  page.data.user.role = 'admin';
  page.data.access.archive = true;
  page.pickArchiveScope({ detail: { value: 1 } });
  assert.deepEqual(batchIds(), ['d']);
  page.pickArchiveScope({ detail: { value: 2 } });
  assert.deepEqual(batchIds(), ['a','b','d']);
  const api = require('../apps/miniprogram/services/warehouse-api');
  t.mock.method(api, 'getSample', async id => ({ sample: archived, user: page.data.user }));
  await page.openLibrarySample({ detail: { id: 'd' } });
  assert.equal(page.data.quickId, 'd');
  assert.equal(page.data.quickSample.code, 'P-04');
  page.onHide();
  assert.deepEqual(page.data.styleRows, []);
  assert.deepEqual(page.data.expandedBatches, []);
});

test('receipt and inventory partials import their own WXML templates', () => {
  for (const file of ['sample-receive/sheet', 'sample-receive/confirm', 'sample-detail/inventory']) {
    const nodes = template('../apps/miniprogram/pages/' + file + '.wxml');
    assert.ok(nodes.length, file);
  }
});
