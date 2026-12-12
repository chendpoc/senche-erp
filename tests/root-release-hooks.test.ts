import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import target from '../apps/miniprogram/config/target-contract.ts';
import { miniProgramTargetPath } from '../scripts/production-release.ts';

const installer = fileURLToPath(new URL('../scripts/root-release-hooks.ts', import.meta.url));
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'senche-hooks-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const refresh = join(bin, 'wechatide');
  writeFileSync(
    refresh,
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$REFRESH_CALLS"\nprintf \'{"result":{"success":true}}\\n\'\n'
  );
  chmodSync(refresh, 0o755);
  const calls = join(root, 'refresh-log');
  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH,
    REFRESH_CALLS: calls,
    SENCHE_WORKSPACE_ID: '65bfcd63b4754c74',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  function run(program: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
    return spawnSync(program, args, { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });
  }
  function git(...args: string[]) {
    const r = run('git', args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  function write(name: string, contents: string) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
    return path;
  }
  git('init', '-q', '-b', 'main');
  write('.gitignore', '/bin/\n/refresh-log\n/apps/miniprogram/config/generated/\n/build/\n');
  const client = 'apps/miniprogram/config/generated/cloud-release.js';
  write('apps/miniprogram/config/cloudbase.js', readFileSync(new URL('../apps/miniprogram/config/cloudbase.js', import.meta.url), 'utf8'));
  write(miniProgramTargetPath, readFileSync(new URL('../' + miniProgramTargetPath, import.meta.url), 'utf8'));
  const { appId, envId, functionName } = target;
  const demo = { appId, envId, functionName };
  write('project.config.json', JSON.stringify({ appid: demo.appId, miniprogramRoot: 'apps/miniprogram/' }));
  const pre = write('.githooks/pre-commit', '#!/bin/sh\nexit 0\n');
  chmodSync(pre, 0o755);
  // Hook fixtures test local manifest invalidation. The real CI verifier is tested separately.
  write('scripts/release-ci.ts', "export async function verifyProductionReleaseCi() { return 'release/1.2.3'; }\n");
  write('scripts/production-release.ts', readFileSync(new URL('../scripts/production-release.ts', import.meta.url), 'utf8'));
  write('packages/constants/src/workspace.ts', readFileSync(new URL('../packages/constants/src/workspace.ts', import.meta.url), 'utf8'));
  write('packages/constants/src/target.ts', readFileSync(new URL('../packages/constants/src/target.ts', import.meta.url), 'utf8'));
  git('add', '.');
  git('commit', '-qm', 'before tracked release hooks');
  return {
    root,
    write,
    run,
    git,
    client,
    calls,
    demo,
    install: () => run(process.execPath, [installer, 'install']),
    mode: () => {
      const resolver = fileURLToPath(new URL('./helpers/mini-module-resolver.ts', import.meta.url));
      const r = run(process.execPath, ['--import', resolver, '-p', "require('./apps/miniprogram/config/cloudbase').mode"]);
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    },
    count: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0),
    stampFunction: (sourceSha: string) => write('build/tracking-function/production-release.json',
      JSON.stringify({ ...demo, workspaceId: env.SENCHE_WORKSPACE_ID, sourceSha, mode: 'production' }, null, 2) + '\n'),
    prepare: (sha: string, mode = 'production') =>
      run(process.execPath, ['scripts/root-release.ts', 'prepare', mode, sha]),
    verify: (mode = 'production') => run(process.execPath, ['scripts/root-release.ts', 'verify', mode]),
  };
}

test('installed Git hooks invalidate a prepared root on fast-forward, checkout backwards, commit and amend', (t) => {
  const f = repository();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const before = f.git('rev-parse', 'HEAD');
  f.git('switch', '-qc', 'feature');
  for (const name of ['root-release.ts', 'root-release-hooks.ts'])
    f.write('scripts/' + name, readFileSync(new URL('../scripts/' + name, import.meta.url), 'utf8'));
  f.write('scripts/build-tracking.ts', "import {mkdirSync} from 'node:fs';mkdirSync(process.argv[2]);");
  f.git('add', 'scripts');
  f.git('commit', '-qm', 'feature');
  const feature = f.git('rev-parse', 'HEAD');
  f.git('switch', '-q', 'main');
  const manifest = (sha: string) =>
    'module.exports = ' + JSON.stringify({ ...f.demo, apiOrigin: 'http://127.0.0.1:9000', workspaceId: '65bfcd63b4754c74', mode: 'production', sourceSha: sha }, null, 2) + ';\n';
  f.write(f.client, manifest(before));
  assert.equal(f.mode(), 'production');
  assert.equal(f.install().status, 0);
  assert.equal(f.count(), 0);
  assert.equal(f.install().status, 0);
  assert.equal(f.count(), 0);
  assert.equal(existsSync(join(f.root, '.git/hooks/pre-push')), false);
  const originalStat = statSync(join(f.root, f.client));
  f.git('switch', '-qc', 'same-sha');
  f.git('switch', '-q', 'main');
  assert.equal(statSync(join(f.root, f.client)).mtimeMs, originalStat.mtimeMs);
  assert.equal(f.count(), 0);
  f.git('merge', '--ff-only', 'feature');
  assert.equal(f.git('rev-parse', 'HEAD'), feature);
  assert.equal(f.mode(), 'unprepared');
  assert.equal(f.count(), 1);
  assert.match(readFileSync(f.calls, 'utf8'), /^-c Codex simulator_refresh --project /);
  assert.notEqual(f.verify().status, 0);
  const prepared = f.prepare(feature);
  assert.equal(prepared.status, 0, prepared.stderr);
  f.stampFunction(feature);
  assert.equal(f.verify().status, 0);
  f.git('switch', '--detach', before);
  assert.equal(existsSync(join(f.root, 'scripts', 'root-release-hooks.ts')), false);
  assert.equal(f.mode(), 'unprepared');
  assert.equal(f.count(), 2);
  f.git('switch', '-q', 'feature');
  assert.equal(f.count(), 2);
  assert.equal(f.prepare(feature, 'production').status, 0);
  assert.equal(f.verify('production').status, 0);
  f.git('commit', '--allow-empty', '-qm', 'change');
  assert.equal(f.mode(), 'unprepared');
  assert.equal(f.count(), 3);
  assert.equal(f.prepare(f.git('rev-parse', 'HEAD')).status, 0);
  f.git('commit', '--amend', '--allow-empty', '-qm', 'rewrite');
  assert.equal(f.mode(), 'unprepared');
  assert.equal(f.count(), 4);
  assert.equal(f.prepare(f.git('rev-parse', 'HEAD')).status, 0);
  f.stampFunction(f.git('rev-parse', 'HEAD'));
  assert.equal(f.verify().status, 0);
});

test('no manifest stays absent; custom hooks paths and files survive installation', (t) => {
  const f = repository();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const manifest = join(f.root, f.client);
  const head = f.git('rev-parse', 'HEAD');
  f.git('config', 'core.hooksPath', 'custom-tools');
  assert.notEqual(f.install().status, 0);
  assert.equal(f.git('config', 'core.hooksPath'), 'custom-tools');
  assert.equal(existsSync(join(f.root, '.git/hooks/post-checkout')), false);
  f.git('config', '--unset', 'core.hooksPath');
  const custom = f.write('.git/hooks/post-merge', '#!/bin/sh\n# local only\n');
  assert.notEqual(f.install().status, 0);
  assert.equal(readFileSync(custom, 'utf8'), '#!/bin/sh\n# local only\n');
  assert.equal(existsSync(join(f.root, '.git/hooks/post-checkout')), false);
  rmSync(custom);
  f.git('config', 'core.hooksPath', '.githooks');
  assert.notEqual(f.install().status, 0);
  assert.equal(f.git('config', 'core.hooksPath'), '.githooks');
  assert.equal(existsSync(join(f.root, '.git/hooks/pre-commit')), false);
  f.git('config', '--unset', 'core.hooksPath');
  assert.equal(f.install().status, 0);
  assert.equal(existsSync(manifest), false);
  f.git('commit', '--allow-empty', '-qm', 'another');
  assert.equal(existsSync(manifest), false);
  assert.equal(f.count(), 0);
  f.write(
    f.client,
    'module.exports = ' + JSON.stringify({ ...f.demo, mode: 'production', sourceSha: head }) + ';\n'
  );
  assert.equal(f.install().status, 0);
  assert.equal(f.mode(), 'unprepared');
  assert.equal(f.count(), 0);
});

test('a newer prepare started during invalidation retains its verified client manifest', (t) => {
  const f = repository();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  for (const name of ['root-release.ts', 'root-release-hooks.ts']) {
    f.write('scripts/' + name, readFileSync(new URL('../scripts/' + name, import.meta.url), 'utf8'));
  }
  f.git('add', 'scripts');
  f.git('commit', '-qm', 'prepare command');
  assert.equal(f.prepare(f.git('rev-parse', 'HEAD'), 'production').status, 0);
  f.git('commit', '--allow-empty', '-qm', 'new revision');
  const head = f.git('rev-parse', 'HEAD');
  // Start an independent prepare precisely when the stale hook is about to publish its disabled marker.
  const preload = f.write(
    'bin/interpose.cjs',
    `
    const fs = require('node:fs');
    const cp = require('node:child_process');
    const rename = fs.renameSync;
    const mkdir = fs.mkdirSync;
    fs.mkdirSync = function(target, ...args) {
      if (process.env.NEWER === '1' && String(target).endsWith('.root-client-publish-lock')) {
        fs.writeFileSync('bin/attempted', '');
      }
      return mkdir.call(this, target, ...args);
    };
    fs.renameSync = function(source, target) {
      if (String(source).includes('.invalidate-')) {
        const child = cp.spawn(process.execPath, ['scripts/root-release.ts', 'prepare', 'production', ${JSON.stringify(head)}], {
          env: {...process.env, NEWER: '1'}, stdio: 'inherit'
        });
        child.once('exit', (code) => { if (code !== 0) process.exitCode = 1; });
        // Child startup also reads the Git tree. Allow loaded CI runners time to reach
        // the intercepted lock; the marker still proves the exact ordering.
        const deadline = Date.now() + 30_000;
        while (!fs.existsSync('bin/attempted') && Date.now() < deadline) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
        if (!fs.existsSync('bin/attempted')) throw Error('prepare did not attempt the publish lock');
      }
      return rename.call(this, source, target);
    };
    require('node:module').syncBuiltinESMExports();
  `
  );
  const result = f.run(process.execPath, [installer, 'invalidate'], {
    NODE_OPTIONS: '--require=' + JSON.stringify(preload),
  });
  assert.equal(result.status, 0, result.stderr);
  f.stampFunction(head);
  const verified = f.verify('production');
  assert.equal(verified.status, 0, verified.stderr);
});
