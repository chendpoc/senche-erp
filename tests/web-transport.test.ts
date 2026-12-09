import assert from 'node:assert/strict';
import test from 'node:test';
import { createTransport } from '../apps/web/src/request/transport.ts';

test('concurrent web writes share one refresh and replay the same revision and request ID', async t => {
  const calls: { action: string; body: string }[] = [];
  let refreshed = false;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = String(options.body);
    const { action } = JSON.parse(body);
    calls.push({ action, body });
    assert.equal(new Headers(options.headers).get('X-Idempotency-Key'), action === 'auth.refresh' ? null : 'write-123');
    if (action === 'auth.refresh') {
      await barrier;
      refreshed = true;
    }
    return Response.json(refreshed ? { ok: true, data: action } : { ok: false, code: 'UNAUTHORIZED' },
      { status: refreshed ? 200 : 401 });
  });
  const send = createTransport(() => assert.fail('unexpected logout'));
  const args = [{ requestId: 'write-123', expectedRevision: 7 }];
  const writes = Promise.all([send('workflow.publish', args, 7), send('workflow.saveDraft', args, 7)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(call => call.action === 'auth.refresh').length, 1);
  release();
  assert.deepEqual(await writes, ['workflow.publish', 'workflow.saveDraft']);
  for (const action of ['workflow.publish', 'workflow.saveDraft']) {
    const attempts = calls.filter(call => call.action === action);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].body, attempts[1].body);
  }
});

test('web transport keeps action-specific 401 and 409 handling and propagates 403', async t => {
  let status = 409;
  let code = 'SCOPE';
  const hits: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    hits.push(JSON.parse(String(options.body)).action);
    return Response.json({ ok: false, code, message: 'denied' }, { status });
  });
  let clears = 0;
  const send = createTransport(() => { clears++; });
  await assert.rejects(send('workflow.saveDraft'), { message: 'denied', status, code });
  assert.equal(clears, 1);
  status = 403;
  code = 'FORBIDDEN';
  await assert.rejects(send('getSnapshot'), { status, code });
  assert.equal(clears, 1);
  status = 401;
  code = 'UNAUTHORIZED';
  await assert.rejects(send('webLogin'), { status, code });
  assert.equal(clears, 1);
  await assert.rejects(send('auth.webProfile'), { status, code });
  assert.equal(clears, 2);
  assert.deepEqual(hits, ['workflow.saveDraft', 'getSnapshot', 'webLogin', 'auth.webProfile']);
});
