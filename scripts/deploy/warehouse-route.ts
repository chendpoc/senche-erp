import { productionTarget } from '../../packages/constants/src/target.ts';

// Deploy on the existing senche.space zone at /mini*. Other paths fall through to the original site.
const warehouseOrigin = productionTarget.legacyWarehouseOrigin;
const warehouseHost = new URL(productionTarget.adminUrl).hostname;
const previewHost = new URL(productionTarget.previewAdminUrl).hostname;
export default {
  async fetch(request: Request, env?: { WAREHOUSE_PREVIEW_ORIGIN?: string }): Promise<Response> {
    const url = new URL(request.url);
    const preview = url.hostname === previewHost;
    if (!preview && url.hostname !== warehouseHost) return new Response(null, { status: 404 });
    if (url.pathname !== '/mini' && url.pathname !== '/mini/') return preview ? new Response(null, { status: 404 }) : fetch(request);
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, { status: 405 });
    // Keep gateway credentials and unrelated site cookies out of the warehouse request.
    const headers = new Headers();
    for (const name of ['origin', 'content-type']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const cookieHeader = request.headers.get('cookie');
    if (cookieHeader) {
      const sessions: string[] = [];
      for (const raw of cookieHeader.split(';')) {
        const pair = raw.trim();
        const split = pair.indexOf('=');
        const name = split === -1 ? pair : pair.slice(0, split);
        if (name !== 'senche_admin') continue;
        sessions.push(split === -1 ? '' : pair.slice(split + 1));
      }
      // Admit exactly one cookie in either issued shape: legacy token or access.refresh.
      if (
        sessions.length === 1 &&
        /^(?:[a-f0-9]{64}|[a-f0-9]{64}\.[a-f0-9]{64})$/.test(sessions[0])
      )
        headers.set('cookie', 'senche_admin=' + sessions[0]);
    }
    if (
      request.method === 'POST' &&
      (headers.get('origin') !== url.origin ||
        headers.get('content-type')?.split(';')[0] !== 'application/json')
    )
      return new Response(null, { status: 403 });
    // The HTTP service consumes its /mini mount. The function receives the remaining /mini resource.
    let destination = new URL('/mini/mini', warehouseOrigin);
    if (preview) {
      const origin = env?.WAREHOUSE_PREVIEW_ORIGIN;
      if (!origin || !URL.canParse(origin)) return new Response(null, { status: 503 });
      const target = new URL(origin);
      if (target.protocol !== 'https:' || target.origin !== origin) return new Response(null, { status: 503 });
      destination = new URL('/mini', target);
    }
    const asset = url.searchParams.get('asset');
    if (asset) destination.searchParams.set('asset', asset);
    const upstream = await fetch(destination, {
      method: request.method,
      headers,
      body: request.method === 'POST' ? request.body : null,
      redirect: 'manual',
      cache: 'no-store',
    });
    const safe = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    for (const name of ['content-type', 'content-security-policy', 'set-cookie']) {
      const value = upstream.headers.get(name);
      if (value) safe.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: safe });
  },
};
