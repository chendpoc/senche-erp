import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import target from '../apps/miniprogram/config/target-contract.ts';
import { miniProgramTargetPath } from '../scripts/production-release.ts';

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const releaseSha = 'a'.repeat(40);
const releaseEnv = {
  ...process.env,
  SENCHE_WORKSPACE_ID: '65bfcd63b4754c74',
};

function productionManifest(overrides: Record<string, unknown> = {}) {
  return {
    appId: target.appId,
    envId: target.envId,
    functionName: target.functionName,
    workspaceId: '65bfcd63b4754c74',
    mode: 'production',
    sourceSha: releaseSha,
    ...overrides,
  };
}

test('root runtime only initializes a valid production manifest', () => {
  function boot(release: unknown) {
    const configModule = { exports: {} };
    runInNewContext(source('apps/miniprogram/config/cloudbase.js'), {
      module: configModule,
      require(path: string) {
        if (path === './target-contract') return target;
        if (path !== './generated/cloud-release.js' || !release) throw new Error('Missing module ' + path);
        return release;
      },
    });
    let calls = 0;
    type Runtime = { initialize(): { state: string } };
    const cloudbase = { exports: {} as Runtime };
    runInNewContext(source('apps/miniprogram/services/cloudbase.js'), {
      module: cloudbase,
      require: () => configModule.exports,
      wx: {
        cloud: { init() { calls += 1; } },
        getAccountInfoSync: () => ({ miniProgram: { appId: target.appId, envVersion: 'develop' } }),
      },
    });
    return { status: cloudbase.exports.initialize().state, calls };
  }
  assert.deepEqual(boot(undefined), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot(productionManifest({ sourceSha: undefined })), { status: 'initialized', calls: 1 });
  assert.deepEqual(boot(productionManifest({ envId: 'other-env' })), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot(productionManifest({ mode: 'demo' })), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot(productionManifest()), { status: 'initialized', calls: 1 });
});

test('root preparation is production-only and rejects stale or missing configuration', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'senche-root-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(file: string, contents: string) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  function git(...args: string[]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const command = (...args: string[]) => spawnSync(process.execPath,
    ['--experimental-strip-types', 'scripts/root-release.ts', ...args], { cwd: root, encoding: 'utf8', env: releaseEnv });
  for (const file of ['root-release.ts', 'root-release-hooks.ts', 'release-ci.ts', 'production-release.ts'])
    write('scripts/' + file, source('scripts/' + file));
  for (const file of ['workspace.ts', 'target.ts']) write('packages/constants/src/' + file, source('packages/constants/src/' + file));
  write(miniProgramTargetPath, source(miniProgramTargetPath));
  write('project.config.json', JSON.stringify({ appid: target.appId, miniprogramRoot: 'apps/miniprogram/' }));
  write('.gitignore', 'build/\n/apps/miniprogram/config/generated/\n');
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD');
  const client = join(root, 'apps/miniprogram/config/generated/cloud-release.js');

  assert.notEqual(command('verify', 'production').status, 0);
  assert.notEqual(command('verify-simulator', 'production').status, 0);
  write('apps/miniprogram/config/generated/cloud-release.js', 'module.exports = null;\n');
  assert.equal(command('verify-simulator', 'production').status, 0);
  assert.notEqual(command('verify', 'production').status, 0);
  assert.notEqual(command('prepare', 'demo', head).status, 0);
  assert.notEqual(command('prepare', 'production', releaseSha).status, 0);
  const withoutWorkspace = { ...releaseEnv };
  delete withoutWorkspace.SENCHE_WORKSPACE_ID;
  const rejected = spawnSync(process.execPath,
    ['--experimental-strip-types', 'scripts/root-release.ts', 'prepare', 'production', head],
    { cwd: root, encoding: 'utf8', env: withoutWorkspace });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /SENCHE_WORKSPACE_ID/);

  const prepared = command('prepare', 'production', head);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(command('verify-simulator', 'production').status, 0);
  const manifest = readFileSync(client, 'utf8');
  assert.match(manifest, /"mode": "production"/);
  assert.match(manifest, /"functionName": "sencheWarehouse"/);
  assert.doesNotMatch(manifest, /sencheWarehouseDemo/);
  const missingFunction = command('verify', 'production');
  assert.notEqual(missingFunction.status, 0);
  assert.match(missingFunction.stderr, /云函数发布清单/);
  const functionManifestPath = 'build/tracking-function/production-release.json';
  const release = JSON.parse(manifest.slice('module.exports = '.length, -2));
  write(functionManifestPath, JSON.stringify({ ...release, workspaceId: '0123456789abcdef' }, null, 2) + '\n');
  const wrongWorkspace = command('verify', 'production');
  assert.notEqual(wrongWorkspace.status, 0);
  assert.match(wrongWorkspace.stderr, /云函数发布清单/);
  write(functionManifestPath, JSON.stringify(release, null, 2) + '\n');
  const unverified = command('verify', 'production');
  assert.notEqual(unverified.status, 0);
  assert.match(unverified.stderr, /未配置正式仓库的 GitHub origin/);

  git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '--allow-empty', '-qm', 'next');
  assert.notEqual(command('verify', 'production').status, 0);
  assert.equal(command('prepare', 'production', git('rev-parse', 'HEAD')).status, 0);
  assert.match(command('verify', 'production').stderr, /云函数发布清单/);
});
