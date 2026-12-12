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
  assert.match(workflow, /test-release\.ts/);
});

test('feature pushes leave full verification to pull request CI', () => {
  assert.equal(existsSync(new URL('../.githooks/pre-push', import.meta.url)), false);
  assert.doesNotMatch(source('scripts/root-release-hooks.ts'), /pre-push/);
});
