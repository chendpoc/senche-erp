import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';

const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url));

test('收样入口只选择已建档样品并进入详情登记，不再请求认领接口', async (t) => {
  const calls: string[] = [];
  Object.assign(globalThis, { window: { location: { origin: 'https://admin.example.test' } } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(new URL(request.url).pathname);
    assert.equal(request.method, 'GET');
    return Response.json({ ok: true, data: { rows: [], total: 0 } });
  });
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'ant-design-vue' && context.parentURL?.endsWith('/pages/inbound.ts')) {
        return {
          url: 'data:text/javascript,export const message={error(){},success(){}}',
          shortCircuit: true,
        };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { createSSRApp } = webRequire('vue');
  const { renderToString } = webRequire('vue/server-renderer');
  const { default: inbound } = await import('../apps/web/src/admin/pages/inbound.ts');
  let page!: { load(): Promise<void>; receive: { sampleId?: string }; confirm: { manufacturedOn: string; expiresOn: string }; dateBlocker: { value: string } };
  await renderToString(createSSRApp({
    setup() {
      page = (inbound.setup as () => typeof page)();
      return () => null;
    },
  }));
  await page.load();
  assert.ok(calls.includes('/api/samples'));
  assert.ok(calls.includes('/api/master/shelves/lookup'));
  assert.ok(calls.every((path) => !path.includes('unclaimed') && !path.includes('claim')));
  assert.equal('submitReceive' in page, false);
  assert.equal('claim' in page, false);
  page.confirm.manufacturedOn = '2026-12-21';
  assert.match(page.dateBlocker.value, /同时填写/);
  page.confirm.expiresOn = '2026-12-20';
  assert.match(page.dateBlocker.value, /不能早于/);
  page.confirm.expiresOn = '2026-12-21';
  assert.equal(page.dateBlocker.value, '');
  const template = readFileSync(new URL('../apps/web/src/admin/pages/inbound.ts', import.meta.url), 'utf8');
  assert.match(template, /v-if="receive.sampleId"[^\n]+hash:'#receive'/);
});
