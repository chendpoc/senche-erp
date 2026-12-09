import { z } from 'zod';

const environment = z.object({
  SENCHE_WORKSPACE_ID:z.string().regex(/^[a-f0-9]{16}$/),
  SENCHE_PUBLIC_ORIGIN:z.url().refine(value => value === new URL(value).origin && value.startsWith('https://')),
  SENCHE_PHONE_BINDING_SECRET:z.string().min(32),
  WX_BRIDGE_SIGNING_KEY:z.string().min(32),
  WX_APP_ID:z.string().regex(/^wx[a-f0-9]{16}$/),
  PORT:z.coerce.number().int().min(1).max(65535).default(9000),
  REDIS_URL:z.url().regex(/^rediss?:\/\//).optional(),
});

const settings=z.object({SENCHE_ATTACHMENT_BUCKET:z.string().regex(/^[a-z0-9-]+-[0-9]+$/),
  SENCHE_ATTACHMENT_REGION:z.string().regex(/^ap-[a-z0-9-]+$/),TENCENTCLOUD_SECRETID:z.string().min(1),
  TENCENTCLOUD_SECRETKEY:z.string().min(1),TENCENTCLOUD_SESSIONTOKEN:z.string().min(1)});

export function parseEnvironment(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env);
  if (!parsed.success) throw new Error('Invalid configuration for ' +
    parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  return parsed.data;
}

// Temporary signing credentials may rotate after startup.
export function uploadEnvironment() {
  return settings.safeParse(process.env);
}
