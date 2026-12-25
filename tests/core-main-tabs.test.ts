const test = require('node:test');
const assert = require('node:assert/strict');

interface MiniRuntime {
  Page: (definition: unknown) => void;
  Component: (definition: unknown) => void;
  wx: unknown;
}

interface TodoRow {
  id?: string;
  sampleId: string;
  receiptBatchId?: string;
  nodeKey?: string;
  taskId?: string;
  formVersionId?: string;
}

interface TodoSectionView {
  rows: TodoRow[];
  total: number | null;
  availability: string;
}

interface SamplesPageDefinition {
  data: {
    tab: string;
    navbarTitle: string;
    relationIndex: number;
    user: { id?: string };
    todoOverview: { receive: TodoSectionView; inbound: TodoSectionView; workflow: TodoSectionView };
    workflowRows: TodoRow[];
    todoStatus: string;
    todoCount: number | null;
    [key: string]: unknown;
  };
  onLoad(options: { tab?: string }): void;
  setTab(tab: string): void;
  showSubmitted(): void;
  showMine(): void;
  openTodoItem(event: { currentTarget: { dataset: { kind: string; index: number } } }): void;
  loadTodo(): Promise<void>;
}

interface TabbarDefinition {
  methods: {
    handleTabTap(event: { currentTarget: { dataset: { value: string } } }): void;
  };
  properties: {
    expanded: { value: boolean };
    meetingVisible: { value: boolean };
    supplierVisible: { value: boolean };
  };
}

const runtime = globalThis as unknown as MiniRuntime;

function instantiate<T extends { data: object }>(definition: T) {
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch: Record<string, unknown>) { Object.assign(this.data, patch); },
  };
}

test('samples accepts only core tabs and keeps workbench as a todo alias', () => {
  let definition: SamplesPageDefinition | undefined;
  runtime.Page = value => { definition = value as SamplesPageDefinition; };
  runtime.wx = { pageScrollTo() {} };
  const path = require.resolve('../apps/miniprogram/pages/samples/index.ts');
  delete require.cache[path];
  require(path);
  const page = instantiate(definition!);
  page.onLoad({ tab: 'todo' });
  assert.equal(page.data.tab, 'todo');
  assert.equal(page.data.navbarTitle, '待办');
  page.onLoad({ tab: 'invalid' });
  assert.equal(page.data.tab, 'library');
  page.setTab('workbench');
  assert.equal(page.data.tab, 'todo');
  page.setTab('profile');
  assert.equal(page.data.tab, 'profile');
  page.showSubmitted();
  assert.equal(page.data.tab, 'library');
  assert.equal(page.data.relationIndex, 1);
  page.setTab('profile');
  page.showMine();
  assert.equal(page.data.tab, 'library');
  assert.equal(page.data.relationIndex, 2);
});

test('todo navigation includes real receipt and workflow parameters', () => {
  let definition: SamplesPageDefinition | undefined;
  runtime.Page = value => { definition = value as SamplesPageDefinition; };
  const path = require.resolve('../apps/miniprogram/pages/samples/index.ts');
  delete require.cache[path];
  require(path);
  const page = instantiate(definition!);
  const routes: string[] = [];
  runtime.wx = { navigateTo: ({ url }) => routes.push(url) };
  page.data.todoOverview.receive.rows = [{ sampleId: 'sample receive' }];
  page.data.todoOverview.inbound.rows = [{ sampleId: 'sample/inbound', receiptBatchId: 'receipt 1' }];
  page.data.workflowRows = [{ sampleId: 'sample', nodeKey: 'N1', taskId: 'task 1', formVersionId: 'form/1' }];
  page.openTodoItem({ currentTarget: { dataset: { kind: 'receive', index: 0 } } });
  page.openTodoItem({ currentTarget: { dataset: { kind: 'inbound', index: 0 } } });
  page.openTodoItem({ currentTarget: { dataset: { kind: 'workflow', index: 0 } } });
  assert.deepEqual(routes, [
    '/pages/sample-receive/index?id=sample%20receive',
    '/pages/sample-receive/index?id=sample%2Finbound&receiptId=receipt%201',
    '/pages/sample-form/index?id=sample&nodeKey=N1&taskId=task%201&formVersionId=form%2F1',
  ]);
});

test('todo reads ignore stale replies and never turn failures into a complete empty state', async t => {
  let definition: SamplesPageDefinition | undefined;
  runtime.Page = value => { definition = value as SamplesPageDefinition; };
  const path = require.resolve('../apps/miniprogram/pages/samples/index.ts');
  delete require.cache[path];
  require(path);
  const page = instantiate(definition!);
  page.data.tab = 'todo';
  page.data.user = { id: 'member' };
  const todoApi = require('../apps/miniprogram/services/todo-api');
  const section = rows => ({ rows, total: rows.length, availability: 'ready' });
  const overview = (id: string) => ({
    receive: section([{ id, sampleId: id }]),
    inbound: section([]),
    workflow: section([]),
    badgeTotal: 1,
  });
  const slow = Promise.withResolvers();
  let call = 0;
  const mock = t.mock.method(todoApi, 'getTodoOverview', async () => {
    call += 1;
    return call === 1 ? slow.promise : overview('current');
  });
  const first = page.loadTodo();
  const second = page.loadTodo();
  await second;
  slow.resolve(overview('outdated'));
  await first;
  assert.equal(page.data.todoOverview.receive.rows[0].id, 'current');
  assert.equal(page.data.todoStatus, 'ready');
  mock.mock.mockImplementation(async () => { throw new Error('offline'); });
  await page.loadTodo();
  assert.equal(page.data.todoStatus, 'error');
  assert.equal(page.data.todoOverview.receive.rows.length, 0);
  assert.equal(page.data.todoCount, null);
});

test('my-tasks deep link relaunches the shared todo pane', () => {
  let definition: { data: { error: string }; onLoad(): void } | undefined;
  runtime.Page = value => { definition = value as { data: { error: string }; onLoad(): void }; };
  let route = '';
  runtime.wx = { reLaunch: ({ url }) => { route = url; } };
  const path = require.resolve('../apps/miniprogram/pages/my-tasks/index.ts');
  delete require.cache[path];
  require(path);
  instantiate(definition!).onLoad();
  assert.equal(route, '/pages/samples/index?tab=todo');
});

test('erp tabbar switches locally only when requested and keeps expanded defaults', () => {
  let definition: TabbarDefinition | undefined;
  runtime.Component = value => { definition = value as TabbarDefinition; };
  const path = require.resolve('../apps/miniprogram/components/erp-tabbar/index.ts');
  delete require.cache[path];
  require(path);
  const events: string[] = [];
  const routes: string[] = [];
  runtime.wx = { reLaunch: ({ url }) => routes.push(url) };
  const component = {
    data: { active: 'library', local: true },
    triggerEvent: (_name, detail) => events.push(detail.value),
  };
  definition!.methods.handleTabTap.call(component, { currentTarget: { dataset: { value: 'todo' } } });
  assert.deepEqual(events, ['todo']);
  assert.deepEqual(routes, []);
  for (const value of ['meeting', 'supplier']) {
    definition!.methods.handleTabTap.call(component, { currentTarget: { dataset: { value } } });
  }
  assert.deepEqual(events, ['todo']);
  assert.deepEqual(routes, ['/pages/meetings/index', '/pages/suppliers/index']);
  routes.length = 0;
  component.data.local = false;
  definition!.methods.handleTabTap.call(component, { currentTarget: { dataset: { value: 'meeting' } } });
  assert.deepEqual(routes, ['/pages/meetings/index']);
  assert.equal(definition!.properties.expanded.value, false);
  assert.equal(definition!.properties.meetingVisible.value, true);
  assert.equal(definition!.properties.supplierVisible.value, true);
});
