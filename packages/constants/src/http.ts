export const httpHeader = {
  idempotencyKey: 'X-Idempotency-Key',
  idempotencyKeyLowercase: 'x-idempotency-key',
} as const;

export const sessionCookie = {
  access: 'senche_access',
  refresh: 'senche_refresh',
} as const;

export const environmentKey = {
  cloudbaseApiKey: 'CLOUDBASE_API_KEY',
  phoneBindingSecret: 'SENCHE_PHONE_BINDING_SECRET',
  bridgeSigningKey: 'WX_BRIDGE_SIGNING_KEY',
  adminUrl: 'SENCHE_ADMIN_URL',
  wechatAppId: 'WX_APP_ID',
} as const;
