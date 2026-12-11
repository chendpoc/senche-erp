import { environmentKey } from '@senche/constants';
import { z } from 'zod';
import { approvedDemoWorkspaceId } from '@senche/warehouse/postgres/rbac-access';
import { targetEnvironment } from '@senche/warehouse/postgres/shared-rpc';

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
  [environmentKey.bridgeSigningKey]: z.string().min(32),
  [environmentKey.wechatAppId]: z.string().regex(/^wx[a-f0-9]{16}$/),
  PORT: z.coerce.number().int().min(1).max(65535).default(9000),
  REDIS_URL: z
    .url()
    .regex(/^rediss?:\/\//)
    .optional(),
  SENCHE_WAREHOUSE_SIGNING_KEY: z.string().min(32).optional(),
});

const settings = z.object({
  SENCHE_ATTACHMENT_BUCKET: z.string().regex(/^[a-z0-9-]+-[0-9]+$/),
  SENCHE_ATTACHMENT_REGION: z.string().regex(/^ap-[a-z0-9-]+$/),
  TENCENTCLOUD_SECRETID: z.string().min(1),
  TENCENTCLOUD_SECRETKEY: z.string().min(1),
  TENCENTCLOUD_SESSIONTOKEN: z.string().min(1).optional(),
});

export function parseEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const parsed = environment.safeParse(env);
  if (!parsed.success)
    throw new Error(
      'Invalid configuration for ' +
        parsed.error.issues.map((issue) => issue.path.join('.')).join(', '),
    );
  const config = parsed.data;
  const gateway = env.NODE_ENV === 'production' || !!env.CLOUDBASE_ENV_ID;
  if (
    gateway &&
    (env.CLOUDBASE_ENV_ID !== targetEnvironment ||
      !env[environmentKey.cloudbaseApiKey] ||
      config.SENCHE_WORKSPACE_ID !== approvedDemoWorkspaceId ||
      config[environmentKey.wechatAppId] !== 'wx0d1335302a36aa18')
  ) {
    throw new Error(
      'Production requires the bound combined-pony gateway, warehouse and WeChat app',
    );
  }
  return { ...config, gatewayApiKey: gateway ? env[environmentKey.cloudbaseApiKey] : undefined };
}

// Temporary signing credentials may rotate after startup.
export function uploadEnvironment(env: NodeJS.ProcessEnv = process.env) {
  return settings.safeParse(env);
}
