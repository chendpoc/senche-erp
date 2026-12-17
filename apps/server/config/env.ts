import { environmentKey, workspaceIdFrom } from '@senche/constants';
import { z } from 'zod';
import { targetEnvironment } from '@senche/database/shared-rpc';

const environment = z.object({
  SENCHE_WORKSPACE_ID: z.string().regex(/^[a-f0-9]{16}$/),
  SENCHE_PUBLIC_ORIGIN: z
    .url()
    .refine(
      (value) =>
        value === new URL(value).origin &&
        (value.startsWith('https://') ||
          (process.env.NODE_ENV !== 'production' &&
            /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(value))),
    ),
  [environmentKey.phoneBindingSecret]: z.string().min(32),
  PORT: z.coerce.number().int().min(1).max(65535).default(9000),
  REDIS_URL: z
    .url()
    .regex(/^rediss?:\/\//)
    .optional(),
  SENCHE_WAREHOUSE_SIGNING_KEY: z.string().min(32).optional(),
});

export function parseEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const parsed = environment.safeParse(env);
  if (!parsed.success)
    throw new Error(
      'Invalid configuration for ' +
        parsed.error.issues.map((issue) => issue.path.join('.')).join(', '),
    );
  const config = { ...parsed.data, SENCHE_WORKSPACE_ID: workspaceIdFrom(env) };
  const gateway = env.NODE_ENV === 'production' || !!env.CLOUDBASE_ENV_ID;
  if (
    gateway &&
    (env.CLOUDBASE_ENV_ID !== targetEnvironment || !env[environmentKey.cloudbaseApiKey])
  ) {
    throw new Error(
      'Production requires the bound combined-pony gateway, warehouse and WeChat app',
    );
  }
  return {
    ...config,
    storageApiKey: env[environmentKey.cloudbaseApiKey],
    gatewayApiKey: gateway ? env[environmentKey.cloudbaseApiKey] : undefined,
  };
}
