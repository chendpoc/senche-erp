import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const demo = JSON.parse(source('config/demo-target.json'));
const json = (file: string) => JSON.parse(source(file));
const releaseSha = 'a'.repeat(40);
const releaseEnv = { ...process.env, SENCHE_PUBLIC_ORIGIN: 'https://preview.example.test', SENCHE_WORKSPACE_ID: '65bfcd63b4754c74' };

test('root runtime keeps an invalid manifest or a cross-mode build off the cloud', () => {
  function boot(release: unknown, envVersion: string) {
    const configModule = { exports: {} };
    runInNewContext(source('apps/miniprogram/config/cloudbase.js'), {
      module: configModule,
      require(path: string) {
        if (path === './target-contract.json') return json('apps/miniprogram/config/target-contract.json');
        if (!release) throw new Error('Missing generated module');
        return release;
      },
    });
    let calls = 0;
    type Runtime = { initialize(): { state: string; sourceSha?: string; functionName: string } };
    const cloudbase = { exports: {} as Runtime };
    runInNewContext(source('apps/miniprogram/services/cloudbase.js'), {
      module: cloudbase,
      require: () => configModule.exports,
      wx: {
        cloud: { init() { calls += 1; } },
        getAccountInfoSync: () => ({ miniProgram: { appId: demo.appId, envVersion } }),
      },
    });
    return { status: cloudbase.exports.initialize().state, calls };
  }
  const prepared = { ...demo, apiOrigin: 'http://127.0.0.1:9000', workspaceId: '65bfcd63b4754c74', mode: 'demo', sourceSha: releaseSha };
  const production = { ...prepared, envId: demo.envId, mode: 'production', functionName: 'sencheWarehouse' };
  assert.deepEqual(boot(undefined, 'develop'), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot({ ...prepared, sourceSha: 'a' }, 'develop'), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot({ ...prepared, document: 'other' }, 'develop'), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot({ ...production, envId: 'senche-erp-env-d2gpc6fa34f0b10e2' }, 'release'), { status: 'unprepared', calls: 0 });
  assert.deepEqual(boot(production, 'develop'), { status: 'initialized', calls: 1 });
  assert.deepEqual(boot(production, 'trial'), { status: 'initialized', calls: 1 });
  assert.deepEqual(boot(prepared, 'release'), { status: 'mismatch', calls: 0 });
  assert.deepEqual(boot(prepared, 'develop'), { status: 'initialized', calls: 1 });
  assert.deepEqual(boot(production, 'release'), { status: 'initialized', calls: 1 });
});

test('root preparation rejects stale manifests, keeps builds ignored and preserves the previous package', (t) => {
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
  write('scripts/root-release.ts', source('scripts/root-release.ts'));
  write('scripts/root-release-hooks.ts', source('scripts/root-release-hooks.ts'));
  write('scripts/release-ci.ts', source('scripts/release-ci.ts'));
  write('packages/constants/src/workspace.ts', source('packages/constants/src/workspace.ts'));
  write('packages/constants/src/target.ts', source('packages/constants/src/target.ts'));
  write('config/demo-target.json', JSON.stringify(demo));
  write('apps/miniprogram/config/target-contract.json', source('apps/miniprogram/config/target-contract.json'));
  write('project.config.json', JSON.stringify({ appid: demo.appId, miniprogramRoot: 'apps/miniprogram/' }));
  write('.gitignore', 'build/\n/apps/miniprogram/config/generated/\n');
  write('scripts/build-tracking.ts', `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    mkdirSync(process.argv[2]);
    writeFileSync(join(process.argv[2], 'index.js'), 'fixture');
  `);
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD');
  const client = join(root, 'apps/miniprogram/config/generated/cloud-release.js');
  const fn = join(root, 'build/demo-functions/sencheWarehouseDemo/demo-release.json');
  assert.notEqual(command('verify', 'demo').status, 0);
  assert.notEqual(command('verify-simulator', 'demo').status, 0);
  write('apps/miniprogram/config/generated/cloud-release.js', 'module.exports = null;\n');
  assert.equal(command('verify-simulator', 'demo').status, 0);
  write('untracked-app.js', 'local simulator input');
  assert.equal(command('verify-simulator', 'demo').status, 0);
  assert.notEqual(command('verify', 'demo').status, 0);
  assert.notEqual(command('prepare', 'demo', head).status, 0);
  rmSync(join(root, 'untracked-app.js'));
  assert.notEqual(command('verify-simulator', 'production').status, 0);
  assert.notEqual(command('verify', 'demo').status, 0);
  assert.notEqual(command('verify', 'production').status, 0);
  write('apps/miniprogram/config/generated/cloud-release.js', 'module.exports = false;\n');
  assert.notEqual(command('verify-simulator', 'demo').status, 0);
  assert.notEqual(command('prepare', 'demo', releaseSha).status, 0);
  const design = '样品仓储_小程序UI演示_V1.pdf';
  const project = JSON.parse(source('project.config.json'));
  assert.equal(project.miniprogramRoot, 'apps/miniprogram/');
  assert.ok(!design.startsWith(project.miniprogramRoot));
  write(design, 'local reference');
  write('untracked-app.js', 'app project input');
  assert.notEqual(command('prepare', 'demo', head).status, 0);
  rmSync(join(root, 'untracked-app.js'));
  const reference = 'docs/prd/01_样品_prompt.md.docx';
  write(reference, 'local requirements');
  const prepared = command('prepare', 'demo', head);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(command('verify', 'demo').status, 0);
  assert.equal(command('verify-simulator', 'demo').status, 0);
  write('untracked-app.js', 'unreleased online simulator input');
  assert.notEqual(command('verify-simulator', 'demo').status, 0);
  rmSync(join(root, 'untracked-app.js'));
  assert.notEqual(command('verify', 'production').status, 0);
  assert.equal(JSON.parse(readFileSync(fn, 'utf8')).sourceSha, head);
  rmSync(join(root, reference));
  assert.equal(git('ls-files', '--others', '--exclude-standard', '-z'), design + '\0');
  const before = readFileSync(client, 'utf8');
  git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '--allow-empty', '-qm', 'next');
  assert.notEqual(command('verify', 'demo').status, 0);
  assert.equal(readFileSync(client, 'utf8'), before);
  assert.equal(JSON.parse(readFileSync(fn, 'utf8')).sourceSha, head);
  const withoutWorkspace = { ...releaseEnv };
  delete withoutWorkspace.SENCHE_WORKSPACE_ID;
  const rejectedProduction = spawnSync(process.execPath,
    ['--experimental-strip-types', 'scripts/root-release.ts', 'prepare', 'production', git('rev-parse', 'HEAD')],
    { cwd: root, encoding: 'utf8', env: withoutWorkspace });
  assert.notEqual(rejectedProduction.status, 0);
  assert.match(rejectedProduction.stderr, /SENCHE_WORKSPACE_ID/);
  assert.equal(command('prepare', 'production', git('rev-parse', 'HEAD')).status, 0);
  const productionManifest = readFileSync(client, 'utf8');
  assert.match(productionManifest, /"envId": "combined-pony-d8g6eu28363d20b29"/);
  assert.doesNotMatch(productionManifest, /"authEnvId"/);
  const unverified = command('verify', 'production');
  assert.notEqual(unverified.status, 0);
  assert.match(unverified.stderr, /未配置正式仓库的 GitHub origin/);
  assert.notEqual(command('verify', 'demo').status, 0);
});
