import type { adminHttp } from '../../cloudfunctions/sencheWarehouse/admin/http.ts';

type AdminHttp = typeof adminHttp;
type AdminInvoke = Parameters<AdminHttp>[1];
type AdminEvent = Parameters<ReturnType<AdminHttp>>[0];

// Matches the largest JSON request accepted by adminHttp (Excel preview).
const maxBodyBytes = 5_600_000;

async function readAdminBody(request: Request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString('utf8');
      size += value.byteLength;
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export function createAdminHandler({ adminHttp, base, invoke, directory }: {
  adminHttp: AdminHttp;
  base: string;
  invoke: AdminInvoke;
  directory: string;
}) {
  const handle = adminHttp(base, invoke, directory);
  const publicOrigin = new URL(base).origin;
  return async function handleRequest(request: Request) {
    const url = new URL(request.url);
    const headers = Object.fromEntries(
      ['origin', 'cookie', 'content-type'].map((name) => [name, request.headers.get(name) ?? '']),
    );
    const event: AdminEvent = {
      path: url.pathname,
      httpMethod: request.method,
      headers,
      queryStringParameters: { asset: url.searchParams.get('asset') ?? '' },
    };
    if ((event.path === '/mini' || event.path === '/mini/') && request.method === 'POST'
        && headers.origin === publicOrigin && headers['content-type'].split(';')[0] === 'application/json') {
      // An absent body on this path makes adminHttp return its standard 413 response.
      if (Number(request.headers.get('content-length')) <= maxBodyBytes) {
        event.body = await readAdminBody(request);
      }
    }
    const reply = await handle(event);
    return new Response(request.method === 'HEAD' ? null : reply.body, {
      status: reply.statusCode,
      headers: reply.headers,
    });
  };
}
