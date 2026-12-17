import { errorCode } from '@senche/constants';
import { Redis } from 'ioredis';
import type { AuthCache } from '@senche/database/auth';
import { AuthError } from '@senche/database/auth';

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
    close() {
      redis.disconnect();
    },
  };
}
