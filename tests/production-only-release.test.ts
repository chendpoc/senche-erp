import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('production release and formal function never load Demo configuration', () => {
  for (const file of ['config/demo-target.json', 'cloudfunctions/sencheWarehouse/demo-release.json', '.github/workflows/demo-function-sync.yml']) {
    assert.equal(existsSync(new URL('../' + file, import.meta.url)), false, file);
  }
  for (const file of ['scripts/root-release.ts', 'apps/miniprogram/config/cloudbase.js', 'cloudfunctions/sencheWarehouse/index.js']) {
    const text = source(file);
    assert.equal(text.includes('sencheWarehouseDemo'), false, file);
    assert.equal(text.includes('demoRelease'), false, file);
    assert.equal(text.includes('demo-release.json'), false, file);
  }
  const project = JSON.parse(source('project.config.json'));
  assert.equal(project.cloudfunctionRoot, undefined);
  assert.match(project.scripts.beforeCompile, /verify-simulator production/);
  assert.match(project.scripts.beforePreview, /verify production/);
});

test('unprepared client contains no cloud target at all', () => {
  const module = { exports: {} };
  runInNewContext(source('apps/miniprogram/config/cloudbase.js'), {
    module,
    require(path: string) {
      if (path === './target-contract.json') return JSON.parse(source('apps/miniprogram/config/target-contract.json'));
      throw new Error('Missing release');
    },
  });
  assert.equal(JSON.stringify(module.exports), JSON.stringify({ mode: 'unprepared', transport: 'http' }));
  assert.equal('appId' in module.exports, false);
  assert.equal('envId' in module.exports, false);
  assert.equal('functionName' in module.exports, false);
});
