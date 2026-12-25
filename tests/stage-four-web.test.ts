import assert from 'node:assert/strict';
import test from 'node:test';
import { permissionCode } from '../packages/constants/src/index.ts';

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ ok: status < 400, data, ...(status >= 400 ? { code: 'ERROR', message: 'failed' } : {}) }), { status });
}

test('Stage 4 Web API uses same-origin JSON, idempotency and one refresh retry', async () => {
  const calls: { url: string; request: Request }[] = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  Object.assign(globalThis, { window: { location: { origin: 'https://admin.example.test' } } });
  const { request } = await import('../apps/web/src/request/admin-api.ts');
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push({ url: request.url, request });
    if (calls.length === 1) return response({ code: 'SESSION_REVOKED' }, 401);
    if (calls.length === 2) return response({});
    return response({ id: 'sample-1' });
  };
  try {
    const result = await request<{ id: string }>('samples/sample-1', { method: 'PATCH', body: { version: 1 } });
    assert.equal(result.id, 'sample-1');
    assert.equal(calls.length, 3);
    assert.equal(calls[0].request.credentials, 'include');
    assert.equal(calls[0].request.method, 'PATCH');
    assert.equal(calls[0].request.headers.get('origin'), 'https://admin.example.test');
    assert.match(calls[0].request.headers.get('x-idempotency-key') ?? '', /^[a-f0-9-]{36}$/);
    assert.equal(calls[1].url, 'https://admin.example.test/api/auth/refresh');
    assert.equal(
      calls[0].request.headers.get('x-idempotency-key'),
      calls[2].request.headers.get('x-idempotency-key'),
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test('Stage 4 downloads refresh an expired session before opening the workbook', async () => {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  let clicked = false;
  Object.assign(globalThis, {
    window: { location: { origin: 'https://admin.example.test' } },
    document: { createElement: () => ({ click: () => { clicked = true; } }) },
  });
  const { download } = await import('../apps/web/src/request/admin-api.ts');
  globalThis.fetch = async (input) => {
    calls.push(input instanceof Request ? input.url : String(input));
    if (calls.length === 1) return response({ code: 'SESSION_REVOKED' }, 401);
    if (calls.length === 2) return response({});
    return new Response(new Blob(['workbook']), {
      status: 200,
      headers: { 'Content-Disposition': "attachment; filename*=UTF-8''ledger.xlsx" },
    });
  };
  try {
    await download('excel/ledger', { categoryId: 'cat' }, 'fallback.xlsx');
    assert.deepEqual(calls, [
      '/api/excel/ledger?categoryId=cat',
      'https://admin.example.test/api/auth/refresh',
      '/api/excel/ledger?categoryId=cat',
    ]);
    assert.equal(clicked, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('Stage 4 template routes and permissions expose only the approved sample workspace', async () => {
  const [{ default: routes, authorizedRoutes }, { session }, { masterEntityFromPath }] = await Promise.all([
    import('../apps/web/src/admin/router/routes/modules/index.ts'),
    import('../apps/web/src/admin/session.ts'),
    import('../apps/web/src/admin/pages/master.ts'),
  ]);
  const paths = routes.flatMap(route=>[route.path,...(route.children??[]).map(child=>child.path)]);
  assert.deepEqual(routes.filter(route=>!route.meta?.hideInMenu).map(route=>route.meta?.title),
    ['供应商管理','样品管理','货架与分类管理','样品属性','组织与权限','操作审计日志']);
  for(const path of ['/samples','/inbound','/master','/access','/excel','/audit','/scan','/forms','/flows']) assert.ok(paths.includes(path),path);
  const attributes = routes.find(route => route.path === '/configuration')!.children!;
  assert.deepEqual(attributes.filter(r => !r.meta?.hideInMenu).map(r => r.path), ['/excel']);
  for (const path of ['/forms','/flows']) assert.equal(attributes.find(r => r.path===path)?.redirect, '/excel');
  const permitted=authorizedRoutes(routes,(p)=>!p||p===permissionCode.warehouseShelfManage);
  assert.deepEqual(permitted.map(r=>r.name),['Master']);
  assert.deepEqual(permitted[0].children?.filter(r=>!r.meta?.hideInMenu).map(r=>r.name),['MasterShelves']);
  assert.deepEqual(authorizedRoutes(routes,p=>!p),[]);
  const sampleGroup = routes.find((route) => route.path === '/samples');
  assert.equal(sampleGroup?.meta?.title, '样品管理');
  assert.deepEqual(sampleGroup?.children?.map((route) => route.path), ['', 'detail', ':id']);
  assert.deepEqual(
    sampleGroup?.children?.map((route) => route.meta?.title),
    ['样品列表', '样品详情', '样品详情'],
  );
  assert.equal(sampleGroup?.children?.[2].meta?.hideInMenu, true);
  assert.equal(sampleGroup?.children?.[2].meta?.activeMenu, 'Samples');
  for (const entity of ['categories', 'shelves', 'suppliers'])
    assert.equal(masterEntityFromPath('/master/' + entity), entity);
  for (const path of ['/warning', '/loans', '/disposals', '/reversals', '/expiry'])
    assert.equal(paths.includes(path), false, path);
  session.state.profile = {
    userId: 'operator',
    permissions: [permissionCode.sampleListView, permissionCode.auditLogView],
    menus: [],
    roleIds: ['warehouse_operator'],
    clientScope: 'web',
  };
  assert.equal(session.can(permissionCode.sampleListView), true);
  assert.equal(session.can(permissionCode.auditLogView), true);
  assert.equal(session.can(permissionCode.sampleVerify), false);
  assert.equal(session.can([permissionCode.sampleVerify, permissionCode.auditLogView]), true);
  session.state.profile = null;
});


test('Stage 4 downloads clear the session when the retried response is still unauthorized', async () => {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  Object.assign(globalThis, { window: { location: { origin: 'https://admin.example.test' } } });
  const [{ download }, { session }] = await Promise.all([
    import('../apps/web/src/request/admin-api.ts'),
    import('../apps/web/src/admin/session.ts'),
  ]);
  session.state.profile = {
    userId: 'operator',
    permissions: [],
    menus: [],
    roleIds: [],
    clientScope: 'web',
  };
  globalThis.fetch = async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    if (calls.length === 2) return response({});
    return response({ code: 'SESSION_REVOKED' }, 401);
  };
  try {
    await assert.rejects(download('excel/ledger', {}, 'fallback.xlsx'), (error: unknown) => {
      assert.equal((error as { status: number }).status, 401);
      return true;
    });
    assert.equal(calls.length, 3);
    assert.equal(session.state.profile, null);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    session.state.profile = null;
  }
});
