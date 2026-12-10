import { errorCode } from '@senche/constants';
import { Redis } from 'ioredis';
import type { AuthCache } from '@senche/warehouse/postgres/auth';
import { AuthError } from '@senche/warehouse/postgres/auth';

// Redis is optional for ephemeral state. The transactional bridge proof, web
// login code, business receipt and user session stay in the primary database.
export function createAuthCache(
  url: string | undefined,
  workspace: string,
): (AuthCache & { close(): void }) | undefined {
  if (!url) return undefined;
  const redis = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1500,
    commandTimeout: 2500,
    keyPrefix: 'senche:' + workspace + ':auth:',
  });
  // ioredis otherwise prints unhandled socket errors and connection details.
  redis.on('error', () => {});
  async function request<T>(call: () => Promise<T>) {
    try {
      return await call();
    } catch {
      throw new AuthError(errorCode.unavailable, '登录服务暂时不可用', 503);
    }
  }
  return {
    async attempts(bucket, seconds) {
      const count = await request(() =>
        redis.eval(
          "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
          1,
          'rate:' + bucket,
          seconds,
        ),
      );
      return Number(count);
    },
    async putChallenge(id, source, digest) {
      await request(() => redis.set('challenge:' + source + ':' + id, digest, 'EX', 120));
    },
    async takeChallenge(id, source) {
      const key = 'challenge:' + source + ':' + id;
      const value = await request(() =>
        redis.eval(
          "local v=redis.call('GET',KEYS[1]); if v then redis.call('DEL',KEYS[1]) end; return v",
          1,
          key,
        ),
      );
      return typeof value === 'string' ? value : undefined;
    },
    close() {
      redis.disconnect();
    },
  };
}
