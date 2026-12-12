import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';

const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url));

test('inbound receive keeps one submit through refresh and retries an unknown result with the same key', { timeout: 10000 }, async (t) => {
  const keys: (string | string[] | undefined)[] = [];
  let signalRefresh!: () => void;
  const refreshStarted = new Promise<void>((resolve) => { signalRefresh = resolve; });
  let signalDuplicate!: () => void;
  const duplicateStarted = new Promise<void>((resolve) => { signalDuplicate = resolve; });
  const refreshReplies: (() => void)[] = [];
  let holdRefresh = true;
  const server = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    req.resume();
    if (req.method === 'POST') {
      keys.push(req.headers['x-idempotency-key']);
      if (keys.length > 2) signalDuplicate();
      if (keys.length === 1) reply(503, { ok: false, message: '结果未知' });
      else reply(200, { ok: true, data: { id: 'receipt' } });
      return;
    }
    const respond = () => reply(200, { ok: true, data: { rows: [] } });
    if (!holdRefresh) return respond();
    refreshReplies.push(respond);
    signalRefresh();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  Object.assign(globalThis, { window: { location: { origin: 'http://127.0.0.1:' + address.port } } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    server.closeAllConnections();
    server.close();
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
  let page!: { submitReceive(): Promise<void>; receive: { trackingNumber: string } };
  await renderToString(createSSRApp({
    setup() {
      page = (inbound.setup as () => typeof page)();
      return () => null;
    },
  }));
  page.receive.trackingNumber = 'TRACK-1';
  await page.submitReceive();
  const retry = page.submitReceive();
  await refreshStarted;
  const duplicate = page.submitReceive();
  try {
    const outcome = await Promise.race([
      duplicate.then(() => 'ignored'),
      duplicateStarted.then(() => 'sent'),
    ]);
    assert.equal(outcome, 'ignored');
    assert.ok(keys[0]);
    assert.equal(keys[1], keys[0]);
  } finally {
    holdRefresh = false;
    refreshReplies.forEach((reply) => reply());
  }
  await retry;
  assert.equal(keys.length, 2);
});
