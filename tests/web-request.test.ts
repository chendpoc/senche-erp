import assert from 'node:assert/strict';
import test from 'node:test';

test('web writes share pending work and retain operation ids across unknown-result retries', async (t) => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const calls: { url: string; key?: string }[] = [];
  let failNext = false;
  globalThis.window = { location: { origin: 'https://web.example.test' } } as Window & typeof globalThis;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const request = input instanceof Request ? input : new Request(input, init);
    const key = request.headers.get('x-idempotency-key') ?? undefined;
    calls.push({ url, key });
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    if (failNext) return Response.json({ ok: false, code: 'UNAVAILABLE', message: 'unknown' }, { status: 503, headers: { 'X-Request-Id': 'trace-503' } });
    return Response.json({ ok: true, data: { id: 'sample-1' } });
  };
  t.after(() => {
    if (previousWindow) globalThis.window = previousWindow;
    else Reflect.deleteProperty(globalThis, 'window');
    globalThis.fetch = previousFetch;
  });
  const { request } = await import('../apps/web/src/admin/request.ts');
  const first = await Promise.all([
    request<{ id: string }>('samples', { method: 'post', data: { name: 'one' } }),
    request<{ id: string }>('samples', { method: 'post', data: { name: 'one' } }),
  ]);
  assert.equal(calls.length, 1, JSON.stringify(calls));
  assert.equal(first[0].id, 'sample-1');

  failNext = true;
  await assert.rejects(request('samples', { method: 'post', data: { name: 'two' } }), {
    status: 503, code: 'UNAVAILABLE', traceId: 'trace-503', message: 'unknown（排查编号 trace-503）',
  });
  failNext = false;
  await request('samples', { method: 'post', data: { name: 'two' } });
  assert.equal(calls.length, 3);
  assert.equal(calls[1].key, calls[2].key);
  await request('samples', { method: 'post', data: { name: 'changed' } });
  assert.notEqual(calls[2].key, calls[3].key);
});
