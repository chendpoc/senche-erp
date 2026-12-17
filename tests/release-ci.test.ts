import assert from 'node:assert/strict';
import test from 'node:test';
import { createGithubActionReader, verifyReleaseCi } from '../scripts/release-ci.ts';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const branch = 'release/1.2.3';
const tag = 'v1.2.3';
const address = (ref: string, sha = head) => `${sha}\t${ref}\n`;
const branchRef = address(`refs/heads/${branch}`);
const tagRefs = address(`refs/tags/${tag}`, other) + address(`refs/tags/${tag}^{}`);

function run(ref = branch, patch: Record<string, unknown> = {}) {
  return { id: 20, run_number: 1, run_attempt: 1,
    status: 'completed', conclusion: 'success', event: 'push', head_sha: head, head_branch: ref,
    path: '.github/workflows/release.yml', repository: { full_name: 'chendpoc/senche-erp' }, ...patch };
}
function evidence(options: { refs?: string | (() => string); runs?: unknown[]; jobs?: (id: number) => unknown[] } = {}) {
  return {
    readRefs: () => typeof options.refs === 'function' ? options.refs() : options.refs ?? branchRef,
    async github(path: string): Promise<unknown> {
      assert.match(path, /per_page=100&page=1$/);
      if (path.startsWith('actions/workflows/')) {
        assert.match(path, new RegExp(`event=push&head_sha=${head}&`));
        const items = options.runs ?? [run()];
        return { total_count: items.length, workflow_runs: items };
      }
      const match = /^actions\/runs\/(\d+)\/attempts\/\d+\/jobs\?/.exec(path);
      assert.ok(match, path);
      const id = Number(match[1]);
      const jobs = options.jobs ? options.jobs(id) : [{ name: 'release-gate', status: 'completed', conclusion: 'success', run_id: id, head_sha: head }];
      return { total_count: jobs.length, jobs };
    },
  };
}

test('release CI accepts only an exact remote branch or the commit peeled from an annotated tag', async () => {
  assert.equal(await verifyReleaseCi(head, evidence()), branch);
  assert.equal(await verifyReleaseCi(head, evidence({ refs: tagRefs, runs: [run(tag)] })), tag);
  assert.equal(await verifyReleaseCi(head, evidence({ refs: address(`refs/tags/${tag}`), runs: [run(tag)] })), tag);
  await assert.rejects(verifyReleaseCi(head, evidence({ refs: address('refs/heads/main') +
    address('refs/heads/release/1.2.3-prerelease') + address('refs/tags/v1.2.3-rc.1') +
    address(`refs/tags/${tag}`) + address(`refs/tags/${tag}^{}`, other) })), /当前提交不在远端发布|当前提交不在远端 release/);
});

test('push job evidence is scoped to the same release ref, exact SHA and expected workflow', async () => {
  const unsuitable = [run('main'), run(branch, { event: 'pull_request' }), run(branch, { head_sha: other }),
    run(branch, { path: '.github/workflows/other.yml' }), run(branch, { repository: { full_name: 'another/senche-erp' } })];
  await assert.rejects(verifyReleaseCi(head, evidence({ runs: unsuitable })), /最新推送检查须成功/);
  assert.equal(await verifyReleaseCi(head, evidence({ refs: branchRef + tagRefs, runs: [run(tag)] })), tag);
});

test('a newer failure or rerun blocks stale green checks, as do missing and skipped jobs', async () => {
  const pass = run();
  const newer = run(branch, { run_number: 2, conclusion: 'failure' });
  const rerun = run(branch, { run_attempt: 2, conclusion: null, status: 'in_progress' });
  for (const runs of [[newer, pass], [pass, rerun], []])
    await assert.rejects(verifyReleaseCi(head, evidence({ runs })), /最新推送检查须成功/);
  await assert.rejects(verifyReleaseCi(head, evidence({ jobs: () => [{ name: 'release-gate', status: 'completed', conclusion: 'skipped', head_sha: head, run_id: 20 }] })), /最新推送检查须成功/);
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
  assert.deepEqual(await Promise.all([reader('actions/workflows/release.yml/runs'), reader('actions/workflows/release.yml/runs')]), [{ valid: true }, { valid: true }]);
  assert.deepEqual(await reader('actions/runs/20/attempts/1/jobs'), { valid: true });
  assert.deepEqual(cliPaths.sort(), ['actions/runs/20/attempts/1/jobs', 'actions/workflows/release.yml/runs', 'actions/workflows/release.yml/runs']);
  assert.deepEqual(authorization, [null, null]);
  const configured = createGithubActionReader(request, 'local-test-token', async () => { assert.fail('explicit token must take precedence'); });
  assert.deepEqual(await configured('actions/workflows/release.yml/runs'), { valid: true });
  assert.equal(authorization.at(-1), 'Bearer local-test-token');
  const blocked = createGithubActionReader(async () => { throw new Error('direct connection failed'); }, undefined, readWithCli);
  assert.deepEqual(await blocked('actions/workflows/release.yml/runs'), { valid: true });
  const failing = createGithubActionReader(request, undefined, async () => { throw new Error('private-text'); });
  await assert.rejects(failing('actions/workflows/release.yml/runs'), (error: Error) => {
    assert.match(error.message, /无法读取 GitHub Actions 发布检查/);
    assert.doesNotMatch(error.message, /private-text|local-test-token/);
    return true;
  });
});

test('Server 发布只接受目标分支的检查，同 SHA 标签和其他分支不能替代', async () => {
  const refs = branchRef + tagRefs + address('refs/heads/release/1.2.4');
  const runs = [run(tag), run('release/1.2.4')];
  await assert.rejects(verifyReleaseCi(head, evidence({ refs, runs }), branch));
  assert.equal(await verifyReleaseCi(head, evidence({ refs }), branch), branch);
});
