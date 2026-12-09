import { createAuthCache } from './store-cache.js';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import { createPool } from '../../../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { approvedDemoWorkspaceId } from '../../../cloudfunctions/sencheWarehouse/postgres/rbac-access.mts';
import { targetEnvironment } from '../../../cloudfunctions/sencheWarehouse/postgres/shared-rpc.mts';

const environment = z.object({
  SENCHE_WORKSPACE_ID:z.string().regex(/^[a-f0-9]{16}$/),
  SENCHE_PUBLIC_ORIGIN:z.url().refine(value => value === new URL(value).origin && value.startsWith('https://')),
  SENCHE_PHONE_BINDING_SECRET:z.string().min(32),
  WX_BRIDGE_SIGNING_KEY:z.string().min(32),
  WX_APP_ID:z.string().regex(/^wx[a-f0-9]{16}$/),
  PORT:z.coerce.number().int().min(1).max(65535).default(9000),
  REDIS_URL:z.url().regex(/^rediss?:\/\//).optional(),
});
export function createRuntime(env:NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env);
  if (!parsed.success) throw new Error('Invalid configuration for ' +
    parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  const cfg = parsed.data;
  const gateway = env.NODE_ENV === 'production' || !!env.CLOUDBASE_ENV_ID;
  if (gateway && (env.CLOUDBASE_ENV_ID !== targetEnvironment || !env.CLOUDBASE_API_KEY ||
      cfg.SENCHE_WORKSPACE_ID !== approvedDemoWorkspaceId || cfg.WX_APP_ID !== 'wx0d1335302a36aa18'))
    throw new Error('Production requires the bound combined-pony gateway, warehouse and WeChat app');
  const shared = gateway ? {apiKey:env.CLOUDBASE_API_KEY!,request:fetch} : undefined;
  const connection = gateway ? undefined : createPool(env);
  return { get pool() {
    if (!connection) throw new Error('A direct database operation was requested in gateway mode');
    return connection;
  }, shared, port:cfg.PORT, workspace:cfg.SENCHE_WORKSPACE_ID,origin:cfg.SENCHE_PUBLIC_ORIGIN,
    phoneSecret:cfg.SENCHE_PHONE_BINDING_SECRET,signingKey:cfg.WX_BRIDGE_SIGNING_KEY,appid:cfg.WX_APP_ID,
    authCache:createAuthCache(cfg.REDIS_URL,cfg.SENCHE_WORKSPACE_ID)};
}
export type Runtime = ReturnType<typeof createRuntime>;
@Injectable()
class Shutdown implements OnApplicationShutdown {
  constructor(@Inject('SENCHE_RUNTIME') private readonly runtime:Runtime) {}
  async onApplicationShutdown() {
    this.runtime.authCache?.close();
    if (!this.runtime.shared) await this.runtime.pool.end();
  }
}
@Global()
@Module({providers:[{provide:'SENCHE_RUNTIME',useFactory:()=>createRuntime(process.env)},Shutdown],exports:['SENCHE_RUNTIME']})
export class RuntimeModule {}
