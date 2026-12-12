import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as cloudConfig from '../cloudfunctions/sencheWarehouse/config/env.ts';
import { productionTarget } from '../packages/constants/src/target.ts';

const { cloudInitOptions, runtimeFunctionName } = cloudConfig;

test('cloud SDK initialization pins the approved Shanghai region', () => {
  assert.deepEqual(cloudInitOptions('current-env', {}), { env: 'current-env', region: 'ap-shanghai' });
  assert.deepEqual(cloudInitOptions('current-env'), { env: 'current-env', region: 'ap-shanghai' });
});

test('runtime function identity prefers the platform function name', () => {
  assert.equal(runtimeFunctionName({ SCF_FUNCTIONNAME: 'sencheWarehouse' }), 'sencheWarehouse');
  assert.equal(runtimeFunctionName({ FUNCTION_NAME: 'sencheWarehouse' }), 'sencheWarehouse');
  assert.equal(runtimeFunctionName({}), undefined);
});

const workspaceId = '65bfcd63b4754c74';
const release = {
  appId: productionTarget.appId, envId: productionTarget.envId, functionName: productionTarget.functionName,
  workspaceId, sourceSha: 'a'.repeat(40), mode: 'production',
};
const entrySource = readFileSync(new URL('../cloudfunctions/sencheWarehouse/index.js', import.meta.url), 'utf8');

function entry(functionName: string | undefined, wxContext: { APPID: string; ENV: string }, manifest?: unknown, platformEnv?: string) {
  const initializations: unknown[] = [];
  const actions: string[] = [];
  const exports: { main?: (event: Record<string, unknown>) => Promise<unknown> } = {};
  const modules: Record<string, unknown> = {
    './config/env.ts': cloudConfig,
    './production-release.json': manifest,
    'wx-server-sdk': {
      DYNAMIC_CURRENT_ENV: 'dynamic', getWXContext: () => wxContext,
      init: (options: unknown) => initializations.push(options),
    },
    'node:https': {},
    '@senche/constants': { productionTarget },
    './handler': {
      createHandler: () => () => assert.fail('the request must not reach the legacy handler'),
      configuredTarget: () => ({ functionName: productionTarget.functionName }), WORKSPACE_ID: workspaceId,
    },
    './onsite-platform.ts': { createOnsitePlatform: () => null },
    './membership': {},
    './storage/photo.ts': {},
    '@senche/database/database': {},
    '@senche/database/gateway': { createGateway: () => ({ run: (operation: () => unknown) => operation() }) },
    '@senche/database/shared-native-auth': {
      sharedNativeAuth: (action: string) => {
        actions.push(action);
        return { ok: true };
      },
    },
    '@senche/database/shared-create': {},
    '@senche/database/shared-warehouse-read': {},
    '@senche/database/shared-mini-stage': {},
    '@senche/database/shared-native-photo': {},
    '@senche/database/bff': {},
    './cloudfunctions/sencheWarehouse/workflow/service': { createWorkflowService: () => ({}) },
    './cloudfunctions/sencheWarehouse/workflow/onsite-definition': {},
    './tracking': {},
    './export': {},
  };
  runInNewContext(entrySource, {
    exports,
    process: { env: { SCF_FUNCTIONNAME: functionName, TCB_ENV: platformEnv } },
    console: { log() {}, warn() {} },
    require(path: string) {
      if (modules[path] === undefined) throw new Error('Missing ' + path);
      return modules[path];
    },
  });
  assert.ok(exports.main);
  return { main: exports.main, initializations, actions };
}

const wxContext = { APPID: productionTarget.appId, ENV: productionTarget.envId };

test('CloudBase V2 attests the packaged target when the platform exposes only its environment', async () => {
  const request = { action: 'checkRelease', releaseSha: release.sourceSha, functionName: productionTarget.functionName };
  const v2 = entry(undefined, wxContext, release, productionTarget.envId);
  assert.deepEqual(await v2.main(request), { ok: true, data: release });
  for (const rejected of [
    entry(undefined, wxContext, release, 'alternate-env'),
    entry(undefined, wxContext, undefined, productionTarget.envId),
    entry(undefined, wxContext, { ...release, functionName: 'alternate-function' }, productionTarget.envId),
    entry('alternate-function', wxContext, release, productionTarget.envId),
    entry(undefined, { ...wxContext, ENV: 'alternate-env' }, release, productionTarget.envId),
  ]) {
    assert.equal((await rejected.main(request) as { code: string }).code, 'TARGET');
    assert.deepEqual(rejected.actions, []);
  }
});

test('production entry checks trusted target before native RPC even if event supplies matching values', async () => {
  const event = { action: 'auth.mpSession', APPID: wxContext.APPID, ENV: wxContext.ENV, functionName: productionTarget.functionName };
  for (const [functionName, platform, code] of [
    [productionTarget.functionName, { ...wxContext, ENV: 'alternate-env' }, 'TARGET'],
    ['alternate-function', wxContext, 'TARGET'],
    [undefined, wxContext, 'TARGET'],
    [productionTarget.functionName, { ...wxContext, APPID: 'alternate-app' }, 'IDENTITY'],
  ] as const) {
    const { main, actions } = entry(functionName, platform);
    assert.equal((await main(event) as { code: string }).code, code);
    assert.deepEqual(actions, []);
  }

  const { main, initializations, actions } = entry(productionTarget.functionName, wxContext);
  assert.deepEqual(await main({ ...event, ENV: 'forged-env', sourceSha: 'old-client' }), { ok: true });
  assert.deepEqual(actions, ['auth.mpSession']);
  assert.deepEqual(initializations, [{ env: productionTarget.envId, region: 'ap-shanghai' }]);
});

test('production entry attests the packaged release and rejects missing or mismatched manifests', async () => {
  const checkRelease = { action: 'checkRelease' };
  const valid = entry(productionTarget.functionName, wxContext, { ...release, extra: 'exclude' });
  assert.deepEqual(await valid.main(checkRelease), { ok: true, data: release });
  assert.deepEqual(await valid.main({ ...checkRelease, sourceSha: release.sourceSha }), { ok: true, data: release });
  assert.deepEqual(await valid.main({ ...checkRelease, releaseSha: release.sourceSha }), { ok: true, data: release });
  assert.equal((await valid.main({ ...checkRelease, sourceSha: 'b'.repeat(40) }) as { code: string }).code, 'TARGET');
  for (const releaseSha of ['b'.repeat(40), null]) {
    const rejected = await valid.main({ action: 'auth.mpSession', releaseSha, sourceSha: release.sourceSha });
    assert.equal((rejected as { code: string }).code, 'TARGET');
  }
  assert.deepEqual(valid.actions, []);
  assert.deepEqual(await valid.main({ action: 'auth.mpSession', releaseSha: release.sourceSha }), { ok: true });
  assert.deepEqual(valid.actions, ['auth.mpSession']);

  const wrong = [undefined, { ...release, workspaceId: 'bad-workspace' }, { ...release, sourceSha: 'b' },
    { ...release, envId: 'alternate-env' }, { ...release, functionName: 'alternate-function' },
    { ...release, appId: 'alternate-app' }, { ...release, mode: 'alternate-mode' }];
  for (const manifest of wrong) {
    const { main, actions } = entry(productionTarget.functionName, wxContext, manifest);
    assert.equal((await main(checkRelease) as { code: string }).code, 'SETUP');
    assert.deepEqual(actions, []);
  }
});
