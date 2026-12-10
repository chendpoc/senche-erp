import assert from 'node:assert/strict';
import test from 'node:test';
import { permissionCode } from '../packages/constants/src/index.ts';
import { download, request } from '../apps/web/src/request/admin-api.ts';
import { session } from '../apps/web/src/admin/session.ts';

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ ok: status < 400, data, ...(status >= 400 ? { code: 'ERROR', message: 'failed' } : {}) }), { status });
}

test('Stage 4 Web API uses same-origin JSON, idempotency and one refresh retry', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  Object.assign(globalThis, { window: { location: { origin: 'https://admin.example.test' } } });
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (calls.length === 1) return response({ code: 'SESSION_REVOKED' }, 401);
    if (calls.length === 2) return response({});
    return response({ id: 'sample-1' });
  };
  try {
    const result = await request<{ id: string }>('samples/sample-1', { method: 'PATCH', body: { version: 1 } });
    assert.equal(result.id, 'sample-1');
    assert.equal(calls.length, 3);
    assert.equal(calls[0].init?.credentials, 'same-origin');
    assert.equal(calls[0].init?.method, 'PATCH');
    assert.equal(new Headers(calls[0].init?.headers).get('origin'), 'https://admin.example.test');
    assert.match(new Headers(calls[0].init?.headers).get('x-idempotency-key') ?? '', /^[a-f0-9-]{36}$/);
    assert.equal(calls[1].url, '/api/auth/refresh');
    assert.equal(
      new Headers(calls[0].init?.headers).get('x-idempotency-key'),
      new Headers(calls[2].init?.headers).get('x-idempotency-key'),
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
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return response({ code: 'SESSION_REVOKED' }, 401);
    if (calls.length === 2) return response({});
    return new Response(new Blob(['workbook']), {
      status: 200,
      headers: { 'Content-Disposition': "attachment; filename*=UTF-8''ledger.xlsx" },
    });
  };
  try {
    await download('excel/ledger', { categoryId: 'cat' }, 'fallback.xlsx');
    assert.deepEqual(calls, ['/api/excel/ledger?categoryId=cat', '/api/auth/refresh', '/api/excel/ledger?categoryId=cat']);
    assert.equal(clicked, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('Stage 4 routes and permissions expose only the approved sample workspace', async () => {
  Object.assign(globalThis, {
    location: { host: 'admin.example.test', pathname: '/', search: '', hash: '' },
    window: {
      location: { host: 'admin.example.test', pathname: '/', search: '', hash: '' },
      history: { state: null, length: 0, replaceState: () => {}, pushState: () => {} },
      addEventListener: () => {}, removeEventListener: () => {},
    },
    document: { title: '', getElementsByTagName: () => [], querySelector: () => null },
  });
  const { routes } = await import('../apps/web/src/admin/router.ts');
  const paths = routes.map(route => route.path);
  for (const path of ['/samples', '/inbound', '/master/:entity', '/access', '/excel', '/audit', '/scan'])
    assert.ok(paths.includes(path), path);
  for (const path of ['/warning', '/loans', '/disposals', '/reversals', '/expiry'])
    assert.equal(paths.includes(path), false, path);
  session.state.profile = {
    userId: 'operator', permissions: [permissionCode.sampleListView, permissionCode.auditLogView],
    menus: [], roleIds: ['warehouse_operator'], clientScope: 'web',
  };
  assert.equal(session.can(permissionCode.sampleListView), true);
  assert.equal(session.can(permissionCode.auditLogView), true);
  assert.equal(session.can(permissionCode.sampleVerify), false);
  assert.equal(session.can([permissionCode.sampleVerify, permissionCode.auditLogView]), true);
  session.state.profile = null;
  Reflect.deleteProperty(globalThis, 'location');
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'document');
});
