import { nativeOperation } from '../packages/database/src/shared-native-auth.ts';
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

function entry(functionName: string | undefined, wxContext: { APPID: string; ENV: string }, manifest?: unknown) {
  const initializations: unknown[] = [];
  const actions: string[] = [];
  const logs: unknown[][] = [];
  const exports: { main?: (event: Record<string, unknown>) => Promise<unknown> } = {};
  const modules: Record<string, unknown> = {
    './config/env.ts': cloudConfig,
    './production-release.json': manifest,
    'wx-server-sdk': {
      DYNAMIC_CURRENT_ENV: 'dynamic', getWXContext: () => wxContext,
      init: (options: unknown) => initializations.push(options),
    },
    'node:https': {},
    '@senche/constants': { productionTarget, warehouseAction: { authMpSession: 'auth.mpSession' }, actionName: {} },
    pino: ({ base }: { base: object }) => {
      const write = (fields: object) => capture(JSON.stringify({ ...base, ...fields }));
      return { warn: write, error: write };
    },
    'node:crypto': { randomUUID: () => 'generated-id' },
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
      nativeOperation,
      sharedNativeAuth: (action: string) => {
        actions.push(action);
        return { ok: true };
      },
    },
    '@senche/database/shared-create': {},
    '@senche/database/shared-warehouse-read': {},
    '@senche/database/shared-mini-stage': {},
    '@senche/database/shared-native-photo': {
      sharedNativePhoto: ({ action }: { action: string }) => {
        actions.push(action);
        return { ok: true };
      },
    },
    '@senche/database/bff': {},
    './cloudfunctions/sencheWarehouse/workflow/service': { createWorkflowService: () => ({}) },
    './cloudfunctions/sencheWarehouse/workflow/onsite-definition': {},
    './tracking': {},
    './export': {},
  };
  function capture(...args: unknown[]) { logs.push(args); }
  runInNewContext(entrySource, {
    exports,
    process: { env: { SCF_FUNCTIONNAME: functionName } },
    console: { log: capture, warn: capture, error: capture },
    require(path: string) {
      if (modules[path] === undefined) throw new Error('Missing ' + path);
      return modules[path];
    },
  });
  assert.ok(exports.main);
  return { main: exports.main, initializations, actions, logs };
}

const wxContext = { APPID: productionTarget.appId, ENV: productionTarget.envId };

test('CloudBase V2 calls native business actions without a platform function name or client SHA', async () => {
  const { main, initializations, actions, logs } = entry(undefined, wxContext, release);
  assert.deepEqual(await main({ action: 'auth.mpSession' }), { ok: true });
  assert.deepEqual(await main({ action: 'auth.mpSession', releaseSha: 'older-preview' }), { ok: true });
  assert.deepEqual(actions, ['auth.mpSession', 'auth.mpSession']);
  assert.deepEqual(initializations, [{ env: 'dynamic', region: 'ap-shanghai' }]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'cloud.init.ready');
  assert.equal(JSON.parse(String(logs[0][1])).sourceSha, release.sourceSha);
});

test('missing deployment metadata does not block business calls and a caller cannot spoof WeChat identity', async () => {
  const event = { action: 'auth.mpSession', APPID: wxContext.APPID, ENV: wxContext.ENV, functionName: productionTarget.functionName };
  const local = entry(undefined, wxContext);
  assert.deepEqual(await local.main(event), { ok: true });
  assert.equal(JSON.parse(String(local.logs[0][1])).sourceSha, 'unversioned');

  const rejected = entry(undefined, { ...wxContext, APPID: 'alternate-app' }, release);
  assert.equal((await rejected.main(event) as { code: string }).code, 'IDENTITY');
  assert.deepEqual(rejected.actions, []);

  const otherEnvironment = entry(undefined, { ...wxContext, ENV: 'alternate-env' }, release);
  assert.equal((await otherEnvironment.main(event) as { code: string }).code, 'TARGET');
  assert.deepEqual(otherEnvironment.actions, []);
});

test('failed invocations correlate a safe log with the response and ignore client trace IDs', async () => {
  const { main, logs } = entry(undefined, { ...wxContext, APPID: 'invalid' }, release);
  const reply = await main({ action: 'private-input', traceId: 'spoofed', args: ['secret'] }) as { traceId: string };
  const failure = JSON.parse(String(logs[1][0]));
  assert.equal(reply.traceId, 'generated-id');
  assert.equal(failure.traceId, reply.traceId);
  assert.equal(failure.action, 'unknown');
  assert.equal(failure.status, 401);
  assert.equal(failure.code, 'IDENTITY');
  assert.equal(failure.sourceSha, release.sourceSha);
  assert.doesNotMatch(JSON.stringify(logs), /private-input|spoofed|secret|微信身份/);
});

test('native entry routes sessions and both new and existing photos before warehouse reads', async () => {
  const { main, actions } = entry(undefined, wxContext, release);
  await main({ action: 'joinStatus' });
  for (const action of ['reserveSamplePhoto', 'finalizeSamplePhoto'])
    for (const id of ['', 'sample-existing']) await main({ action, args: ['request', id] });
  assert.deepEqual(actions, ['joinStatus', 'reserveSamplePhoto', 'reserveSamplePhoto', 'finalizeSamplePhoto', 'finalizeSamplePhoto']);
});
