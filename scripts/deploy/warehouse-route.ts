// Deploy on the existing senche.space zone at /mini*. Other paths fall through to the original site.
const warehouseOrigin = 'https://cloud1-d1gwqdgc1e2160a77-1501872177.ap-shanghai.app.tcloudbase.com';
export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname !== 'senche.space') return new Response(null, { status: 404 });
    if (url.pathname !== '/mini' && url.pathname !== '/mini/') return fetch(request);
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, { status: 405 });
    // Keep gateway credentials and unrelated site cookies out of the warehouse request.
    const headers = new Headers();
    for (const name of ['origin', 'content-type']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const session = request.headers.get('cookie')?.match(/(?:^|;\s*)(senche_admin=[a-f0-9]{64})(?:;|$)/);
    if (session) headers.set('cookie', session[1]);
    if (
      request.method === 'POST' &&
      (headers.get('origin') !== url.origin ||
        headers.get('content-type')?.split(';')[0] !== 'application/json')
    )
      return new Response(null, { status: 403 });
    // The HTTP service consumes its /mini mount. The function receives the remaining /mini resource.
    const destination = new URL('/mini/mini', warehouseOrigin);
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
