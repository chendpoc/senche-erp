import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/test-affected.ts', import.meta.url));

test('affected command plans partition CI work and fall back when the base is unavailable', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'senche-affected-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (name: string) => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'fixture');
  };
  git('init');
  write('package.json');
  git('add', 'package.json');
  git('-c', 'user.name=CI Fixture', '-c', 'user.email=ci@example.invalid', 'commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  const plan = (scope: string, comparison = base) => execFileSync(process.execPath, [script, scope, '--plan'], {
    cwd, env: { ...process.env, PR_BASE: comparison }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).split('\n').filter(line => line.startsWith('pnpm ')).map(line => line.slice(5));
  const all = ['test:business', 'test:server', 'typecheck', 'build:web', 'build:function', 'test:quality'];

  for (const [file, expected] of [
    ['docs/review.md', []],
    ['apps/server/src/upload.ts', ['test:server', 'typecheck', '--filter @senche/server lint', '--filter @senche/server format:check']],
    ['apps/web/src/admin.ts', ['test:business', 'typecheck', 'build:web', '--filter @senche/web lint', '--filter @senche/web format:check']],
    ['apps/miniprogram/services/api.ts', ['test:business', 'typecheck', 'build:function']],
    ['packages/database/src/migrate.ts', all],
    ['pnpm-lock.yaml', all],
    ['project.config.json', ['test:business', 'typecheck', 'build:function']],
    ['tests/client-request.test.ts', ['test:business']],
  ] as const) {
    write(file);
    const business = plan('business');
    const quality = plan('quality');
    assert.deepEqual([...business, ...quality], expected, file);
    assert.equal(new Set([...business, ...quality]).size, business.length + quality.length, file);
    rmSync(join(cwd, file));
  }
  assert.deepEqual(plan('all', '0'.repeat(40)), all);
  assert.deepEqual(plan('all', 'abc123'), all);
});
