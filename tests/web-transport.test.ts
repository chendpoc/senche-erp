import assert from 'node:assert/strict';
import test from 'node:test';

function mockWindow() {
  Object.assign(globalThis, { window: { location: { origin: 'https://admin.example.test' } } });
}

test('concurrent admin writes share one refresh and replay the same body and request ID', { timeout: 10_000 }, async (t) => {
  const calls: { action: string; request: Request }[] = [];
  let refreshed = false;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const firstRequestsAndRefresh = new Promise<void>((resolve) => { started = resolve; });
  t.after(release);
  mockWindow();
  const { request } = await import('../apps/web/src/request/admin-api.ts');
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const outgoing = new Request(input, init);
    const action = new URL(outgoing.url).pathname.split('/').at(-1)!;
    calls.push({ action, request: outgoing });
    if (['publish', 'draft', 'refresh'].every((expected) =>
      calls.some((call) => call.action === expected))) started();
    assert.equal(
      outgoing.headers.get('x-idempotency-key'),
      action === 'refresh' ? outgoing.headers.get('x-idempotency-key') : 'write-123',
    );
    if (action === 'refresh') {
      await barrier;
      refreshed = true;
    }
    return Response.json(refreshed ? { ok: true, data: action } : { ok: false, code: 'UNAUTHORIZED' }, {
      status: refreshed ? 200 : 401,
    });
  });
  const body = { requestId: 'write-123', expectedRevision: 7 };
  const options = { method: 'POST' as const, body, idempotencyKey: 'write-123' };
  const writes = Promise.all([
    request<string>('workflow/publish', options),
    request<string>('workflow/draft', options),
  ]);
  // WebCrypto completion can fall on either side of an event-loop turn.
  await firstRequestsAndRefresh;
  await new Promise((resolve) => setImmediate(resolve));
  const initialRefreshCount = calls.filter((call) => call.action === 'refresh').length;
  release();
  assert.deepEqual(await writes, ['publish', 'draft']);
  assert.equal(initialRefreshCount, 1);
  assert.equal(calls.filter((call) => call.action === 'refresh').length, 1);
  for (const action of ['publish', 'draft']) {
    const attempts = calls.filter((call) => call.action === action);
    assert.equal(attempts.length, 2);
    assert.equal(await attempts[0].request.clone().text(), await attempts[1].request.clone().text());
    assert.equal(
      attempts[0].request.headers.get('x-idempotency-key'),
      attempts[1].request.headers.get('x-idempotency-key'),
    );
  }
});

test('admin transport clears only unauthorized sessions and propagates forbidden responses', async (t) => {
  let status = 409;
  const hits: string[] = [];
  let cleared = 0;
  mockWindow();
  const [{ request }, { onUnauthorized }] = await Promise.all([
    import('../apps/web/src/request/admin-api.ts'),
    import('../apps/web/src/admin/request.ts'),
  ]);
  onUnauthorized(() => {
    cleared++;
  });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const outgoing = new Request(input, init);
    hits.push(new URL(outgoing.url).pathname);
    return Response.json({ ok: false, code: 'FORBIDDEN', message: 'denied' }, { status });
  });
  await assert.rejects(request('workflow/draft', { method: 'POST', body: {} }), {
    message: 'denied',
    status,
  });
  assert.equal(cleared, 0);
  status = 403;
  await assert.rejects(request('samples'), { status });
  assert.equal(cleared, 0);
  status = 401;
  await assert.rejects(request('auth/me', { retry: false }), { status });
  assert.equal(cleared, 1);
  assert.deepEqual(hits, ['/api/workflow/draft', '/api/samples', '/api/auth/me']);
});

test('image attachments use the preview callback while office documents download', async (t) => {
  mockWindow();
  const { download } = await import('../apps/web/src/request/admin-api.ts');
  let mime = 'image/png';
  t.mock.method(globalThis, 'fetch', async () => new Response('file', {
    headers: { 'Content-Type': mime, 'Content-Disposition': "attachment; filename*=UTF-8''proof.png" },
  }));
  const previews: string[] = [];
  const preview = (blob: Blob, name: string) => { previews.push(blob.type + ':' + name); };
  await download('attachments/download', { key: 'proof' }, '附件', preview);
  assert.deepEqual(previews, ['image/png:proof.png']);
  let downloaded = false;
  Object.assign(globalThis, { document: { createElement: () => ({ click() { downloaded = true; } }) } });
  t.after(() => Reflect.deleteProperty(globalThis, 'document'));
  mime = 'application/pdf';
  await download('attachments/download', { key: 'report' }, '附件', preview);
  assert.equal(downloaded, true);
  assert.equal(previews.length, 1);
});
