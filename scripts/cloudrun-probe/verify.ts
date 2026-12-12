import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { productionTarget } from '../../packages/constants/src/target.ts';

const target = productionTarget.envId;
const endpoint = 'https://' + target + '.api.tcloudbasegateway.com/v1/rdb/rest/rpc/';
type ProbeOperation = 'read' | 'rollback' | 'commit' | 'clean';
type RpcBody = {
  code?: string;
  message?: string;
  ready?: boolean;
  present?: boolean;
  committedAt?: string | null;
  created?: boolean;
  rolledBack?: boolean;
  clean?: boolean;
};
export async function verify(key: string, request: typeof fetch = fetch) {
  async function rpc(name: string, args: { run_id?: string; operation?: ProbeOperation }) {
    const response = await request(endpoint + name, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    const body = await response.json() as RpcBody;
    if (!response.ok) {
      if (name === 'senche_preview_probe_v1' && args.operation === 'rollback' &&
          ['P0001','DATABASE_P0001'].includes(body.code ?? '') && body.message === 'PROBE_ROLLBACK') {
        return { rolledBack: true };
      }
      throw new Error('Unexpected gateway status ' + response.status + ' during ' + (args.operation ?? 'readiness'));
    }
    return body;
  }

  const runId = randomUUID();
  const probe = (operation: ProbeOperation) => rpc('senche_preview_probe_v1', { run_id: runId, operation });
  assert.deepEqual(await rpc('senche_preview_ready_v1', {}), { ready: true });
  const start = performance.now();
  try {
    assert.deepEqual(await probe('read'), { present: false, committedAt: null });
    assert.deepEqual(await probe('rollback'), { rolledBack: true });
    assert.deepEqual(await probe('read'), { present: false, committedAt: null });
    // Settle the entire batch before cleanup, including when one call fails.
    const batch = await Promise.allSettled(Array.from({ length: 10 }, () => probe('commit')));
    const receipts = batch.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    assert.equal(receipts.filter(receipt => receipt.created === true).length, 1);
    assert.equal(receipts.filter(receipt => receipt.created === false).length, 9);
    const committedAt = receipts[0].committedAt;
    assert.equal(typeof committedAt, 'string');
    assert.ok(receipts.every(receipt => receipt.committedAt === committedAt));
    assert.deepEqual(await probe('read'), { present: true, committedAt });
    assert.deepEqual(await probe('commit'), { created: false, committedAt });
  } finally {
    assert.deepEqual(await probe('clean'), { clean: true });
    assert.deepEqual(await probe('read'), { present: false, committedAt: null });
  }
  return { target, runId, concurrentRequests: 10, elapsedMs: Math.round(performance.now() - start), verified: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.CLOUDBASE_API_KEY;
  if (!key || process.argv[2] !== target || process.env.SENCHE_PROBE_MODE !== 'preview') {
    throw new Error('Run in preview with CLOUDBASE_API_KEY, SENCHE_PROBE_MODE=preview and the target environment argument.');
  }
  console.log(JSON.stringify(await verify(key)));
}
