const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { parseTemplate } = require('../tools/quality/wxml.ts');

type Scope = Record<string, unknown>;
type Node = { kind: string; name: string; value: string; attrs: { name: string; value: string }[]; children: Node[] };
type Tag = { name: string; attrs: Record<string, string>; scope: Scope; content: string };
const template = (path: string): Node[] => parseTemplate(readFileSync(require.resolve(path), 'utf8'));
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
    const contexts = loop
      ? expression(loop, scope).map((item: unknown) => ({ ...scope, [attrs['wx:for-item'] || 'item']: item }))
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
      tags.push(...visibleTags(templates.get(attrs.is) || node.children, context, templates));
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

function screen(role: string, tab = 'library') {
  return visibleTags(home, {
    ...definition.data, access: { meeting: true, create: true, members: role === 'admin', categories: role === 'admin', shelves: role === 'admin', archive: role === 'admin', export: role === 'admin' },
    user: { id: 'user', name: '测试员', role, canWorkbench: role === 'admin', canReceive: role === 'admin' }, tab, loading: false, isCloud: true,
    filtered: [sample], styleRows: [{ id: 'type', count: 1 }], expandedType: 'type', expandedBatches: [sample], pendingReceive: [], myTransit: [], hasFilters: false,
  });
}

const bound = (tags: Tag[], action: string) => tags.some(({ attrs }) =>
  Object.entries(attrs).some(([key, value]) => key.startsWith('bind') && value === action));

for (const role of ['admin', 'buyer']) {
  test(`${role} opens the searchable compact library with role-appropriate actions`, () => {
    const tags = screen(role);
    const cards = tags.filter(({ name }) => name === 'sample-card');
    assert.equal(cards.length, 1);
    assert.ok('compact' in cards[0].attrs, 'library results must use the compact sample card');
    assert.equal(expression(cards[0].attrs.sample, cards[0].scope).id, sample.id);
    assert.equal(cards[0].attrs['bind:open'], 'openLibrarySample');
    const adminView = cards[0].attrs['admin-view'];
    assert.equal(Boolean(adminView && expression(adminView, cards[0].scope)), role === 'admin');
    for (const action of ['openScan', 'search', 'openCategories', 'pickStatus', 'pickRelation', 'toggleStyle', 'addSample']) {
      assert.ok(bound(tags, action), `missing library action: ${action}`);
    }
    for (const action of ['receive', 'showLogs', 'pickArchiveScope']) assert.equal(bound(tags, action), role === 'admin', action);
    for (const action of ['manageUsers', 'unclaimed', 'toggleArchive']) assert.ok(!bound(tags, action), action);
    assert.ok(!bound(tags, 'findCode'), 'inventory overview must stay off the library home');
    assert.equal(screen(role, 'profile').some(tag => tag.attrs.url === '/pages/meeting/index'), role === 'admin');
    const workbench = screen(role, 'workbench');
    assert.equal(bound(workbench, 'findCode'), role === 'admin');
    for (const action of ['manageUsers', 'unclaimed', 'toggleArchive', 'toggleTypes', 'toggleShelves']) assert.ok(!bound(workbench, action), action);
    assert.equal(bound(screen(role, 'profile'), 'manageUsers'), role === 'admin');
    assert.equal(screen(role, 'profile').some(tag => tag.attrs.url === '/pages/sample-export/index'), role === 'admin');
    assert.ok(!workbench.some(tag => tag.attrs.url === '/pages/sample-export/index'));
  });
}

test('administrator library actions open the receiving page, logs, workbench, and profile', () => {
  const tags = screen('admin');
  const page = { ...definition, data: { ...definition.data, user: { canWorkbench: true } }, setData(patch: Scope) { Object.assign(this.data, patch); } };
  let destination = '';
  runtime.wx = { navigateTo({ url }: { url: string }) { destination = url; }, pageScrollTo() {} };
  for (const action of ['receive', 'showLogs'] as const) {
    assert.ok(bound(tags, action), action);
    page[action]();
  }
  assert.equal(destination, '/pages/sample-receive/index');
  assert.equal(page.data.logsVisible, true);
  for (const tab of ['workbench', 'profile']) {
    const control = tags.find(({ attrs, scope }) => attrs.bindtap === 'changeTab' && value(attrs['data-tab'] || '', scope) === tab);
    assert.ok(control, `missing visible ${tab} control`);
    page.changeTab({ currentTarget: { dataset: { tab: value(control.attrs['data-tab'], control.scope) } } });
    assert.equal(page.data.tab, tab);
  }
});

test('non-admin profiles have no workbench control or programmatic entry', () => {
  for (const role of ['internalBuyer', 'buyer', 'warehouse_operator']) {
    const controls = screen(role, 'profile').filter(tag => tag.attrs.bindtap === 'changeTab');
    assert.ok(!controls.some(tag => value(tag.attrs['data-tab'] || '', tag.scope) === 'workbench'));
    const page = { ...definition, data: { ...definition.data, user: { role, canWorkbench: false } }, setData() { assert.fail('unexpected tab change'); } };
    page.changeTab({ currentTarget: { dataset: { tab: 'workbench' } } });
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
    assert.ok(!bound(screen(role, 'workbench'), 'manageUsers'));
  }
  const gate = { ...definition.data, isCloud: true, user: {}, loading: false, accessDenied: true };
  const button = visibleTags(home, gate).find(({ attrs }) => attrs.bindtap === 'openAdmission');
  assert.ok(button);
  const revoked = visibleTags(home, gate);
  assert.ok(!bound(revoked, 'authorizePhone'));
  assert.ok(!bound(revoked, 'openScan'));
  assert.ok(bound(revoked, 'refresh'));
});

test('workbench inventory and tasks are mounted inside their tab and absent from the cloud profile', () => {
  const task = { id: 'task-probe', title: '待办探针', sampleId: 'sample' };
  const type = { id: 'type-probe', name: '库存探针' };
  for (const role of ['buyer', 'admin']) {
    const scope = { ...definition.data, isCloud: true, user: { id: 'member', role, canWorkbench: role === 'admin' }, loading: false,
      types: [type], tasks: [task], pendingReceive: [], myTransit: [] };
    const workbench = visibleTags(home, { ...scope, tab: 'workbench' });
    assert.equal(bound(workbench, 'findCode'), role === 'admin');
    assert.equal(bound(workbench, 'taskOpen'), role === 'admin');
    const profile = visibleTags(home, { ...scope, tab: 'profile' });
    assert.ok(bound(profile, 'showMine') && bound(profile, 'showLogs'));
    assert.ok(!bound(profile, 'findCode') && !bound(profile, 'taskOpen'));
    assert.ok(!profile.some(tag => tag.attrs.class === 'summary'));
  }

  // The native renderer can now remove the entire workbench in one conditional view.
  const shell = home.find(node => node.attrs?.some(attr => attr.value?.includes('sample-page')));
  const tabs = shell!.children.find(node => node.name === 'block' && node.attrs.some(attr => attr.name === ':wx:else'))!;
  const pane = tabs.children.find(node => node.name === 'view' &&
    node.attrs.some(attr => attr.name === ':wx:if' && attr.value === "{{tab === 'workbench' && user.canWorkbench}}"))!;
  assert.ok(pane);
  assert.ok(pane.children.some(node => node.attrs?.some(attr => attr.value === 'summary')));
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
