import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { productionTarget } from '../packages/constants/src/target.ts';
import { resolveApiTarget } from '../apps/web/vite.config.ts';

const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const json = (file: string) => JSON.parse(source(file));

test('mini program target is generated from the public target contract', () => {
  assert.deepEqual(json('apps/miniprogram/config/target-contract.json'), productionTarget);
  assert.equal(json('project.config.json').appid, productionTarget.appId);
  assert.equal(json('apps/miniprogram/config.json').appID, productionTarget.appId);
  assert.equal(json('cloudbaserc.json').envId, productionTarget.envId);
  assert.equal(productionTarget.adminUrl, productionTarget.apiOrigin + '/mini');
});

test('development proxy requires an explicit target and build uses the contract', () => {
  assert.throws(() => resolveApiTarget({}, 'serve'), /VITE_API_PROXY_TARGET/);
  assert.equal(resolveApiTarget({}, 'build'), productionTarget.apiOrigin);
  assert.equal(resolveApiTarget({ VITE_API_PROXY_TARGET: 'http://127.0.0.1:9000' }, 'serve'), 'http://127.0.0.1:9000');
});

test('runtime consumers reference the contract instead of copying target literals', () => {
  const files = [
    'apps/server/config/env.ts',
    'apps/web/vite.config.ts',
    'cloudfunctions/sencheWarehouse/actions/warehouse-target.ts',
    'cloudfunctions/sencheWarehouse/actions/request-policy.ts',
    'cloudfunctions/sencheWarehouse/admin/http.ts',
    'packages/database/src/shared-rpc.ts',
    'scripts/root-release.ts',    'scripts/root-release.ts',
    'scripts/migrate-shared.ts',
    'scripts/deploy/warehouse-route.ts',
    'scripts/cloudrun-probe/verify.ts',
  ];
  const literals = Object.values(productionTarget);
  for (const file of files) {
    const text = source(file);
    for (const literal of literals) {
      const present = literal === productionTarget.functionName
        ? new RegExp(`['\"]${literal}['\"]`).test(text)
        : text.includes(literal);
      assert.equal(present, false, `${file}: ${literal}`);
    }
  }
});
