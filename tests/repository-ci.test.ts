import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('pre-push checks the archived HEAD instead of uncommitted working-tree files', () => {
  const hook = source('.githooks/pre-push');
  assert.match(hook, /git archive --output="\$scratch\/source\.tar" HEAD/);
  assert.match(hook, /git init -q/);
  assert.match(hook, /pnpm install --frozen-lockfile --ignore-scripts --prefer-offline/);
  assert.match(hook, /pnpm typecheck/);
  assert.match(hook, /sh scripts\/test-business\.sh/);
  assert.match(source('scripts/root-release-hooks.mts'), /\['pre-commit', 'pre-push', \.\.\.events\]/);
});
