import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { syncDemoFunction } from '../scripts/demo-function-sync.ts';

const demo = JSON.parse(readFileSync(new URL('../config/demo-target.json', import.meta.url), 'utf8'));

test('demo sync updates code only and rejects a stale deployed release manifest', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'senche-demo-sync-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const release = { ...demo, sourceSha: sha };
  const manifest = { ...release, apiOrigin: 'http://127.0.0.1:9000', workspaceId: '65bfcd63b4754c74', transport: 'cloud' };
  const functionDir = join(root, 'build/demo-functions', demo.functionName);
  const write = (file: string, contents: unknown) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  write(join(root, 'config/demo-target.json'), demo);
  write(join(functionDir, 'demo-release.json'), manifest);

  const calls: string[][] = [];
  const staleSha = 'b'.repeat(40);
  assert.throws(() => syncDemoFunction(root, sha, (args) => {
    calls.push(args);
    if (args[4] === 'download') {
      write(join(args[6], 'demo-release.json'), { ...release, sourceSha: staleSha });
    }
  }), /云端演示函数版本或目标不一致/);
  assert.deepEqual(calls.map((args) => args.slice(0, 6)), [
    ['--env-id', demo.envId, 'fn', 'code', 'update', demo.functionName],
    ['--env-id', demo.envId, 'fn', 'code', 'download', demo.functionName],
  ]);
  assert.deepEqual(calls[0].slice(6), ['--dir', functionDir, '--json']);

  const verified = syncDemoFunction(root, sha, (args) => {
    if (args[4] === 'download') {
      write(join(args[6], demo.functionName, 'demo-release.json'), manifest);
    }
  });
  assert.deepEqual(verified, release);

  write(join(functionDir, 'demo-release.json'), { ...release, sourceSha: staleSha });
  assert.throws(() => syncDemoFunction(root, sha, () => {
    throw new Error('a stale local package must not be deployed');
  }), /本地演示函数清单与当前提交不一致/);
});

test('main workflow gates deployment and pins both manifests to the triggering SHA', () => {
  const workflow = readFileSync(new URL('../.github/workflows/demo-function-sync.yml', import.meta.url), 'utf8');
  assert.match(workflow, /push:\s*\n\s*branches: \[main\]/);
  assert.match(workflow, /group: demo-function-sync-main/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /SENCHE_MP_TRANSPORT: cloud/);
  assert.match(workflow, /prepare demo "\$GITHUB_SHA"/);
  assert.match(workflow, /demo-function-sync\.ts "\$GITHUB_SHA"/);
  assert.match(workflow, /TENCENTCLOUD_SECRETID: \$\{\{ secrets\.TENCENTCLOUD_SECRETID \}\}/);
  assert.match(workflow, /tcb login --apiKeyId/);
  assert.doesNotMatch(workflow, /fn deploy|config update fn/);
});
