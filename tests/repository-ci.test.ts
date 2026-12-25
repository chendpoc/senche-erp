import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('pull requests and main pushes run affected read-only checks', () => {
  for (const file of ['quality.yml', 'business.yml']) {
    const workflow = source(`.github/workflows/${file}`);
    assert.match(workflow, /pull_request:\s*\n\s*branches: \[main\]/);
    assert.match(workflow, /push:\s*\n\s*branches: \[main\]/);
    assert.match(workflow, /contents: read/);
    assert.match(workflow, /persist-credentials: false/);
    assert.match(workflow, /cancel-in-progress: true/);
    assert.match(workflow, /timeout-minutes:/);
    assert.ok(workflow.includes('node scripts/test-affected.ts ' + file.replace('.yml', '')));
    assert.match(workflow, /fetch-depth: 0/);
  }
  assert.match(source('.github/workflows/quality.yml'), /PR_BASE:/);

});

test('release refs run the full isolated release gate', () => {
  const workflow = source('.github/workflows/release.yml');
  assert.match(workflow, /release-gate:/);
  assert.ok(workflow.includes("pull_request:\n    branches: ['release/**']"));
  assert.match(workflow, /docker build -t senche-release-check \./);
  assert.match(workflow, /createdb -U postgres senche_shared_test/);
  assert.match(workflow, /postgres:16/);
  assert.match(workflow, /PG_TEST_URL/);
  assert.match(workflow, /PG_SHARED_TEST_URL/);
  assert.match(workflow, /suite: \[server, pg-1, pg-2, pg-3, pg-4\]/);
  assert.match(workflow, /fail-fast: false/);
  assert.match(workflow, /needs: \[release-checks, database-tests\]/);
  assert.match(workflow, /always\(\) && !github\.event\.deleted/);
  for (const command of ['typecheck', 'test:business', 'build:release', 'test:server', 'test:postgres', 'build:function', 'test:quality']) {
    assert.ok(workflow.includes(`pnpm ${command}`));
    assert.ok(source('scripts/test-release.ts').includes(`'${command}'`));
  }
  assert.match(workflow, /pnpm build:web\s+pnpm test:server/);
  assert.match(workflow, /test "\$CHECKS_RESULT" = success/);
  assert.match(workflow, /test "\$DATABASE_RESULT" = success/);
  assert.match(source('scripts/test-postgres.ts'), /\.\.\.process\.argv\.slice\(2\)/);
});

test('feature pushes leave full verification to pull request CI', () => {
  assert.equal(existsSync(new URL('../.githooks/pre-push', import.meta.url)), false);
  assert.doesNotMatch(source('scripts/root-release-hooks.ts'), /pre-push/);
});
