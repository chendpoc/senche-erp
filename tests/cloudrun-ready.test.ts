import assert from 'node:assert/strict';
import test from 'node:test';
import { databaseReady, warehouseServer } from '../services/warehouse-server/server.mts';

test('cloud readiness requires an authenticated positive response from the web business RPC', async () => {
  assert.equal(await databaseReady(undefined, () => { throw new Error('unexpected call'); }), false);
  const key = 'preview-test';
  for (const [reply, expected] of [[true, true], [false, false], ['true', false]] as const) {
    assert.equal(await databaseReady(key, async (endpoint, options) => {
      assert.equal(new URL(String(endpoint)).pathname, '/v1/rdb/rest/rpc/senche_web_ready_v1');
      assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + key);
      assert.equal(options?.redirect, 'error');
      return Response.json({ ready: reply });
    }), expected);
  }
  assert.equal(await databaseReady(key, async () => Response.json({ ready: true }, {status:403})), false);
});

test('health endpoints distinguish liveness and readiness without exposing cloud context', async () => {
  const server = warehouseServer(async () => false, async () => new Response('unused'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = 'http://127.0.0.1:' + address.port;
    assert.equal((await fetch(origin + '/api/health/live')).status, 200);
    const response = await fetch(origin + '/api/health/ready', { headers: { 'x-cloudbase-context': 'test-only' } });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false });
    assert.equal((await fetch(origin + '/api/health/live', { method:'POST' })).status, 405);
  } finally {
    await new Promise<void>((resolve,reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
