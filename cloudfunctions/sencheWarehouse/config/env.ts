import { environmentKey } from '@senche/constants';

export const runtimeEnvironment = (): NodeJS.ProcessEnv => process.env;
export const cloudInitOptions = (env: unknown, credentials: NodeJS.ProcessEnv = process.env) => ({
  env,
  region: 'ap-shanghai',
  ...(credentials.SENCHE_TENCENTCLOUD_SECRETID && credentials.SENCHE_TENCENTCLOUD_SECRETKEY ? {
    secretId: credentials.SENCHE_TENCENTCLOUD_SECRETID,
    secretKey: credentials.SENCHE_TENCENTCLOUD_SECRETKEY,
    ...(credentials.SENCHE_TENCENTCLOUD_SESSIONTOKEN ? { sessionToken: credentials.SENCHE_TENCENTCLOUD_SESSIONTOKEN } : {}),
  } : {}),
});
export const runtimeFunctionName = (env: NodeJS.ProcessEnv, demoRelease?: { functionName: string }) =>
  env.SCF_FUNCTIONNAME || env.FUNCTION_NAME || demoRelease?.functionName;

// Deployment identity is captured at startup. Credentials and operation gates are read at their point of use.
export const cloudSettings = {
  get functionName() { return process.env.SCF_FUNCTIONNAME || process.env.FUNCTION_NAME; },
  get cloudEnvironment() { return process.env.TCB_ENV || process.env.SCF_NAMESPACE; },
  get phoneSecret() { return process.env[environmentKey.phoneBindingSecret]; },
  get storagePrefix() { return process.env.SENCHE_STORAGE_PREFIX; },
  get warehouseSigningKey() { return process.env.SENCHE_WAREHOUSE_SIGNING_KEY; },
  get adminUrl() { return process.env[environmentKey.adminUrl]; },
  get onsiteActivation() { return process.env.SENCHE_ONSITE_ACTIVATION === '1'; },
  get cloudRunWebLogin() { return process.env.SENCHE_CLOUDRUN_WEB_LOGIN === '1'; },
  get cloudRunAuthBridge() { return process.env.SENCHE_CLOUDRUN_AUTH_BRIDGE === '1'; },
  get cloudRunOrigin() { return process.env.SENCHE_CLOUDRUN_ORIGIN; },
  get cloudBaseApiKey() { return process.env[environmentKey.cloudbaseApiKey]; },
  get wechatAppSecret() { return process.env.SENCHE_WX_APP_SECRET; },
  get bridgeSigningKey() { return process.env[environmentKey.bridgeSigningKey] || process.env.SENCHE_WX_BRIDGE_SIGNING_KEY; },
};
