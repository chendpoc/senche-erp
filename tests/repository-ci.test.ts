import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('pull requests to main run the same read-only quality and business gates', () => {
  for (const file of ['quality.yml', 'business.yml']) {
    const workflow = source(`.github/workflows/${file}`);
    assert.match(workflow, /pull_request:\s*\n\s*branches: \[main\]/);
    assert.match(workflow, /contents: read/);
    assert.match(workflow, /persist-credentials: false/);
    assert.match(workflow, /cancel-in-progress: true/);
    assert.match(workflow, /timeout-minutes:/);
  }
  assert.match(source('.github/workflows/quality.yml'), /PR_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
});

test('feature pushes leave full verification to pull request CI', () => {
  assert.equal(existsSync(new URL('../.githooks/pre-push', import.meta.url)), false);
  assert.doesNotMatch(source('scripts/root-release-hooks.mts'), /pre-push/);
});
