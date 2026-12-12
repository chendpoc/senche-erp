import { environmentKey, productionTarget } from '@senche/constants';

export const runtimeEnvironment = (): NodeJS.ProcessEnv => process.env;
export const cloudInitOptions = (env: unknown) => ({ env, region: 'ap-shanghai' });
export function runtimeFunctionName(env: NodeJS.ProcessEnv, manifest?: unknown, workspaceId = '') {
  const name = env.SCF_FUNCTIONNAME || env.FUNCTION_NAME;
  if (name || env.TCB_ENV !== productionTarget.envId) return name;

  // CloudBase V2 exposes TCB_ENV but does not guarantee the SCF function-name variables.
  const release = checkProductionRelease(manifest, workspaceId, undefined);
  return release.ok ? release.data.functionName : undefined;
}

// Deployment identity is captured at startup. Credentials and operation gates are read at their point of use.
export const cloudSettings = {
  get cloudEnvironment() { return process.env.TCB_ENV || process.env.SCF_NAMESPACE; },
  get phoneSecret() { return process.env[environmentKey.phoneBindingSecret]; },
  get storagePrefix() { return process.env.SENCHE_STORAGE_PREFIX; },
  get warehouseSigningKey() { return process.env.SENCHE_WAREHOUSE_SIGNING_KEY; },
  get adminUrl() { return process.env[environmentKey.adminUrl]; },
  get onsiteActivation() { return process.env.SENCHE_ONSITE_ACTIVATION === '1'; },
  get cloudRunWebLogin() { return process.env.SENCHE_CLOUDRUN_WEB_LOGIN === '1'; },
  get cloudBaseApiKey() { return process.env[environmentKey.cloudbaseApiKey]; },
};

export function checkProductionRelease(value: unknown, workspaceId: string, requestedSha: unknown) {
  const manifest = value as Record<string, unknown> | undefined;
  if (manifest?.mode !== 'production' || manifest.appId !== productionTarget.appId ||
      manifest.envId !== productionTarget.envId || manifest.functionName !== productionTarget.functionName ||
      manifest.workspaceId !== workspaceId || typeof manifest.sourceSha !== 'string' ||
      !/^[a-f0-9]{40}$/.test(manifest.sourceSha)) {
    return { ok: false as const, status: 503, code: 'SETUP', message: '仓库云函数缺少有效的发布清单' };
  }
  if (requestedSha !== undefined && requestedSha !== manifest.sourceSha) {
    return { ok: false as const, status: 403, code: 'TARGET', message: '小程序与仓库云函数的发布版本不一致' };
  }
  return { ok: true as const, data: {
    mode: 'production', appId: productionTarget.appId, envId: productionTarget.envId,
    functionName: productionTarget.functionName, workspaceId, sourceSha: manifest.sourceSha,
  } };
}
