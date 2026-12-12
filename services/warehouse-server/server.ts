import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { targetEnvironment } from '../../cloudfunctions/sencheWarehouse/postgres/shared-rpc.ts';
import { productionTarget } from '../../packages/constants/src/target.ts';

const rpcBase = 'https://' + targetEnvironment + '.api.tcloudbasegateway.com/v1/rdb/rest/rpc/';

export async function databaseReady(key: string | undefined, request = fetch, service: 'business' | 'probe' = 'business') {
  if (!key) return false;
  try {
    const response = await request(rpcBase + (service === 'probe' ? 'senche_preview_ready_v1' : 'senche_web_ready_v1'), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: '{}', redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    return response.ok && (await response.json())?.ready === true;
  } catch {
    return false;
  }
}

export function warehouseServer(ready: () => Promise<boolean>, admin: (request: Request) => Promise<Response>,
  bridge?: (request: Request) => Promise<Response>) {
  return createServer(async (incoming, outgoing) => {
    try {
      const path = incoming.url ?? '/';
      if (path === '/api/health/live' || path === '/api/health/ready') {
        const allowed = incoming.method === 'GET' || incoming.method === 'HEAD';
        const ok = allowed && (path.endsWith('/live') || await ready());
        outgoing.writeHead(allowed ? (ok ? 200 : 503) : 405, {
          'content-type': 'application/json', 'cache-control': 'no-store',
        });
        outgoing.end(JSON.stringify({ ok }));
        return;
      }
      const bridgeRequest = path === '/api/auth/wechat' && !!bridge;
      if (!bridgeRequest && !/^\/mini\/?(?:\?|$)/.test(path)) {
        outgoing.writeHead(404).end();
        return;
      }
      const headers = new Headers();
      for (const name of ['cookie', 'origin', 'content-type','content-length']) {
        const value = incoming.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD';
      const request = new Request(new URL(productionTarget.adminUrl).origin + path, {
        method: incoming.method, headers,
        ...(hasBody ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}),
      } as RequestInit);
      const result = await (bridgeRequest ? bridge : admin)(request);
      outgoing.writeHead(result.status, Object.fromEntries(result.headers));
      if (result.body) await pipeline(Readable.fromWeb(result.body), outgoing);
      else outgoing.end();
    } catch {
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(500, { 'cache-control':'no-store' }).end();
    }
  });
}
