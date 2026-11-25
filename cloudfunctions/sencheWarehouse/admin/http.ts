import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const adminUrl = 'https://senche.space/mini';
const assets = {
  page: ['index.html', 'text/html'],
  style: ['style.css', 'text/css'],
  client: ['client.js', 'text/javascript'],
} as const;
type Event = {
  httpMethod?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  isBase64Encoded?: boolean;
  queryStringParameters?: Record<string, string>;
};
type Command = { action: string; args: unknown[] };
type Result = { ok: boolean; code?: string; message?: string; data?: { token?: string } };
type Invoke = (command: Command, web: { credential: string; revision?: number }) => Promise<Result>;
export function adminHttp(base: string, invoke: Invoke, directory = __dirname) {
  const url = new URL(base);
  const cookieName = 'senche_admin';
  const cookie = (value: string, age: number) =>
    cookieName +
    '=' +
    value +
    '; Path=/mini; HttpOnly; SameSite=Strict; Max-Age=' +
    age +
    (url.protocol === 'https:' ? '; Secure' : '');
  return async (event: Event) => {
    const headers: Record<string, string> = {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    };
    function reply(statusCode: number, body: unknown) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      return { statusCode, headers, body: JSON.stringify(body), isBase64Encoded: false };
    }
    if (event.path !== '/mini' && event.path !== '/mini/') return reply(404, { ok: false });
    if (event.httpMethod === 'GET' || event.httpMethod === 'HEAD') {
      const key = event.queryStringParameters?.asset || 'page';
      if (!Object.hasOwn(assets, key)) return reply(404, { ok: false });
      const [file, mime] = assets[key as keyof typeof assets];
      headers['Content-Type'] = mime + '; charset=utf-8';
      return {
        statusCode: 200,
        headers,
        body: event.httpMethod === 'HEAD' ? '' : readFileSync(join(directory, file), 'utf8'),
        isBase64Encoded: false,
      };
    }
    const incoming = Object.fromEntries(
      Object.entries(event.headers || {}).map(([key, v]) => [key.toLowerCase(), v]),
    );
    if (event.httpMethod !== 'POST') return reply(405, { ok: false });
    if (incoming.origin !== url.origin || incoming['content-type']?.split(';')[0] !== 'application/json')
      return reply(403, { ok: false, message: '请求来源无效' });
    if (typeof event.body !== 'string' || event.body.length > 65536) return reply(413, { ok: false });
    let input;
    try {
      input = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
    } catch {
      return reply(400, { ok: false });
    }
    if (!input || typeof input.action !== 'string' || !Array.isArray(input.args))
      return reply(400, { ok: false });
    const login = input.action === 'webDemoLogin' || input.action === 'webLogin';
    const token =
      login
        ? input.args[0]
        : (incoming.cookie || '').match(/(?:^|;\s*)senche_admin=([a-f0-9]{64})(?:;|$)/)?.[1];
    const result = await invoke(
      { action: input.action, args: login ? [] : input.args },
      { credential: token || '', revision: input.revision },
    );
    if (result.ok && login && result.data?.token) {
      headers['Set-Cookie'] = cookie(result.data.token, 3600);
      return reply(200, { ok: true });
    }
    if (input.action === 'webLogout' || (!login && result.code === 'WEB_SESSION')) headers['Set-Cookie'] = cookie('', 0);
    return reply(
      result.ok ? 200 : ['WEB_SESSION','WEB_PASSWORD'].includes(result.code || '') ? 401 : result.code === 'WEB_ROLE' ? 403 : result.code === 'STALE' ? 409 : 400,
      result,
    );
  };
}
