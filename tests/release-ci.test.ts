import assert from 'node:assert/strict';
import test from 'node:test';
import { createGithubActionReader, verifyReleaseCi } from '../scripts/release-ci.mts';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const branch = 'release/1.2.3';
const tag = 'v1.2.3';
const address = (ref: string, sha = head) => `${sha}\t${ref}\n`;
const branchRef = address(`refs/heads/${branch}`);
const tagRefs = address(`refs/tags/${tag}`, other) + address(`refs/tags/${tag}^{}`);

function run(job: 'business' | 'quality', ref = branch, patch: Record<string, unknown> = {}) {
  return { id: job === 'business' ? 10 : 20, run_number: 1, run_attempt: 1,
    status: 'completed', conclusion: 'success', event: 'push', head_sha: head, head_branch: ref,
    path: `.github/workflows/${job}.yml`, repository: { full_name: 'chendpoc/senche-erp' }, ...patch };
}

function evidence(options: { refs?: string | (() => string); business?: unknown[]; quality?: unknown[];
  jobs?: (id: number) => unknown[] } = {}) {
  return {
    readRefs: () => typeof options.refs === 'function' ? options.refs() : options.refs ?? branchRef,
    async github(path: string): Promise<unknown> {
      assert.match(path, /per_page=100&page=1$/);
      if (path.startsWith('actions/workflows/')) {
        assert.match(path, new RegExp(`event=push&head_sha=${head}&`));
        const items = path.includes('business.yml') ? options.business ?? [run('business')] : options.quality ?? [run('quality')];
        return { total_count: items.length, workflow_runs: items };
      }
      const match = /^actions\/runs\/(\d+)\/attempts\/\d+\/jobs\?/.exec(path);
      assert.ok(match, path);
      const id = Number(match[1]);
      const jobs = options.jobs ? options.jobs(id) : [{ name: id === 20 ? 'quality' : 'business-regression',
        status: 'completed', conclusion: 'success', run_id: id, head_sha: head }];
      return { total_count: jobs.length, jobs };
    },
  };
}

test('release CI accepts only an exact remote branch or the commit peeled from an annotated tag', async () => {
  assert.equal(await verifyReleaseCi(head, evidence()), branch);
  assert.equal(await verifyReleaseCi(head, evidence({ refs: tagRefs,
    business: [run('business', tag)], quality: [run('quality', tag)] })), tag);
  assert.equal(await verifyReleaseCi(head, evidence({ refs: address(`refs/tags/${tag}`),
    business: [run('business', tag)], quality: [run('quality', tag)] })), tag);
  await assert.rejects(verifyReleaseCi(head, evidence({ refs: address('refs/heads/main') +
    address('refs/heads/release/1.2.3-prerelease') + address('refs/tags/v1.2.3-rc.1') +
    address(`refs/tags/${tag}`) + address(`refs/tags/${tag}^{}`, other) })), /当前提交不在远端发布|当前提交不在远端 release/);
});

test('push job evidence is scoped to the same release ref, exact SHA and expected workflow', async () => {
  const unsuitable = [run('business', 'main'), run('business', branch, { event: 'pull_request' }),
    run('business', branch, { head_sha: other }), run('business', branch, { path: '.github/workflows/other.yml' }),
    run('business', branch, { repository: { full_name: 'another/senche-erp' } })];
  await assert.rejects(verifyReleaseCi(head, evidence({ business: unsuitable })), /最新推送检查须成功/);
  await assert.rejects(verifyReleaseCi(head, evidence({ refs: branchRef + tagRefs, quality: [run('quality', tag)] })), /最新推送检查须成功/);
});

test('a newer failure or rerun blocks stale green checks, as do missing and skipped jobs', async () => {
  const pass = run('quality');
  const newer = run('quality', branch, { run_number: 2, conclusion: 'failure' });
  const rerun = run('quality', branch, { run_attempt: 2, conclusion: null, status: 'in_progress' });
  for (const runs of [[newer, pass], [pass, rerun], []]) {
    await assert.rejects(verifyReleaseCi(head, evidence({ quality: runs })), /最新推送检查须成功/);
  }
  await assert.rejects(verifyReleaseCi(head, evidence({ jobs: id => [{ name: id === 20 ? 'quality' : 'business-regression',
    status: 'completed', conclusion: id === 20 ? 'skipped' : 'success', head_sha: head, run_id: id }] })), /最新推送检查须成功/);
});

test('incomplete API responses and refs moved during verification fail closed', async () => {
  const fake = evidence();
  await assert.rejects(verifyReleaseCi(head, { ...fake, github: async () => ({ total_count: 1, workflow_runs: [] }) }), /回包不完整/);
  await assert.rejects(verifyReleaseCi(head, { ...fake, github: async () => { throw new Error('接口无法读取'); } }), /接口无法读取/);
  let reads = 0;
  await assert.rejects(verifyReleaseCi(head, evidence({ refs: () => ++reads === 1 ? branchRef : address(`refs/heads/${branch}`, other) })), /远端发布引用已变化/);
});

test('GitHub falls back to the logged-in CLI after rate limits or network errors and sanitizes failures', async () => {
  const cliPaths: string[] = [];
  const authorization: Array<string | null> = [];
  const request: typeof fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.github\.com\/repos\/chendpoc\/senche-erp\/actions\//);
    assert.equal(options?.redirect, 'error');
    const supplied = new Headers(options?.headers).get('authorization');
    authorization.push(supplied);
    return supplied === 'Bearer local-test-token' ? new Response('{"valid":true}') : new Response('private-text', { status: 403 });
  };
  const readWithCli = async (path: string) => { cliPaths.push(path); return { valid: true }; };
  const reader = createGithubActionReader(request, undefined, readWithCli);
  assert.deepEqual(await Promise.all([reader('actions/workflows/business.yml/runs'), reader('actions/workflows/quality.yml/runs')]),
    [{ valid: true }, { valid: true }]);
  assert.deepEqual(await reader('actions/runs/20/attempts/1/jobs'), { valid: true });
  assert.deepEqual(cliPaths.sort(), ['actions/runs/20/attempts/1/jobs', 'actions/workflows/business.yml/runs', 'actions/workflows/quality.yml/runs']);
  assert.deepEqual(authorization, [null, null]);
  const configured = createGithubActionReader(request, 'local-test-token', async () => { assert.fail('explicit token must take precedence'); });
  assert.deepEqual(await configured('actions/workflows/quality.yml/runs'), { valid: true });
  assert.equal(authorization.at(-1), 'Bearer local-test-token');
  const blocked = createGithubActionReader(async () => { throw new Error('direct connection failed'); }, undefined, readWithCli);
  assert.deepEqual(await blocked('actions/workflows/quality.yml/runs'), { valid: true });
  const failing = createGithubActionReader(request, undefined, async () => { throw new Error('private-text'); });
  await assert.rejects(failing('actions/workflows/quality.yml/runs'), (error: Error) => {
    assert.match(error.message, /无法读取 GitHub Actions 发布检查/);
    assert.doesNotMatch(error.message, /private-text|local-test-token/);
    return true;
  });
});
