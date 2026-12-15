import { createAuthCache } from './store-cache.js';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { NativeStorage } from './native-storage.js';
import { parseEnvironment } from '../config/env.ts';
import { createPool } from '@senche/database/database';

export function createRuntime(env?: NodeJS.ProcessEnv) {
  const cfg = parseEnvironment(env);
  const shared = cfg.gatewayApiKey ? { apiKey: cfg.gatewayApiKey, request: fetch } : undefined;
  const connection = shared ? undefined : createPool(env);
  return {
    get pool() {
      if (!connection) throw new Error('A direct database operation was requested in gateway mode');
      return connection;
    },
    shared,
    ...(cfg.storageApiKey ? { storageApiKey: cfg.storageApiKey } : {}),
    port: cfg.PORT,
    workspace: cfg.SENCHE_WORKSPACE_ID,
    origin: cfg.SENCHE_PUBLIC_ORIGIN,
    phoneSecret: cfg.SENCHE_PHONE_BINDING_SECRET,
    excelSecret: cfg.SENCHE_WAREHOUSE_SIGNING_KEY ?? cfg.SENCHE_PHONE_BINDING_SECRET,
    authCache: createAuthCache(cfg.REDIS_URL, cfg.SENCHE_WORKSPACE_ID),
  };
}
export type Runtime = ReturnType<typeof createRuntime> & { nativeStorage?: NativeStorage };
@Injectable()
class Shutdown implements OnApplicationShutdown {
  constructor(@Inject('SENCHE_RUNTIME') private readonly runtime: Runtime) {}
  async onApplicationShutdown() {
    this.runtime.authCache?.close();
    if (!this.runtime.shared) await this.runtime.pool.end();
  }
}
@Global()
@Module({
  providers: [{ provide: 'SENCHE_RUNTIME', useFactory: createRuntime }, Shutdown],
  exports: ['SENCHE_RUNTIME'],
})
export class RuntimeModule {}
