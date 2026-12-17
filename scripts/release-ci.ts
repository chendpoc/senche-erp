import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const repository = 'chendpoc/senche-erp';
const shaPattern = /^[a-f0-9]{40}$/;
const releaseBranch = /^refs\/heads\/(release\/\d+\.\d+\.\d+)$/;
const releaseTag = /^refs\/tags\/(v\d+\.\d+\.\d+)$/;
const workflows = [
  { file: 'release.yml', job: 'release-gate' },
] as const;

type RecordValue = Record<string, unknown>;
type Workflow = typeof workflows[number];
type ReleaseRef = { ref: string; name: string };
type Run = { id: number; number: number; attempt: number; status: unknown; conclusion: unknown };
type Evidence = {
  readRefs(): string;
  github(path: string): Promise<unknown>;
};

function record(data: unknown): RecordValue | undefined {
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? data as RecordValue : undefined;
}

function matchingRefs(output: string, sha: string): ReleaseRef[] {
  const listed = new Map<string, string>();
  for (const line of output.split('\n')) {
    const [hash, ref] = line.trim().split('\t');
    if (shaPattern.test(hash) && ref) listed.set(ref, hash);
  }
  const result = [];
  for (const [ref, hash] of listed) {
    const branch = releaseBranch.exec(ref);
    const tag = releaseTag.exec(ref);
    if (branch && hash === sha) result.push({ ref, name: branch[1] });
    if (tag && (listed.get(ref + '^{}') ?? hash) === sha) result.push({ ref, name: tag[1] });
  }
  return result;
}

function validNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function listAll(github: Evidence['github'], path: string, key: 'workflow_runs' | 'jobs'): Promise<unknown[]> {
  const pageSize = 100;
  const all: unknown[] = [];
  for (let page = 1; ; page += 1) {
    const result = record(await github(`${path}${path.includes('?') ? '&' : '?'}per_page=${pageSize}&page=${page}`));
    const items = result?.[key];
    const total = result?.total_count;
    if (!Array.isArray(items) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
      items.length > pageSize || (items.length === 0 && all.length < total)) throw new Error('GitHub Actions 回包不完整，无法核对发布检查。');
    all.push(...items);
    if (all.length >= total || items.length < pageSize) {
      if (all.length !== total) throw new Error('GitHub Actions 回包不完整，无法核对发布检查。');
      return all;
    }
  }
}

function latestRun(items: unknown[], workflow: Workflow, ref: ReleaseRef, sha: string): Run | undefined {
  let latest: Run | undefined;
  for (const item of items) {
    const value = record(item);
    if (!value || value.event !== 'push' || value.head_sha !== sha || value.head_branch !== ref.name ||
      value.path !== `.github/workflows/${workflow.file}` || record(value.repository)?.full_name !== repository) continue;
    if (!validNumber(value.id) || !validNumber(value.run_number) || !validNumber(value.run_attempt)) {
      throw new Error('GitHub Actions 回包不完整，无法识别最新发布检查。');
    }
    const run = { id: value.id, number: value.run_number, attempt: value.run_attempt, status: value.status, conclusion: value.conclusion };
    if (!latest || run.number > latest.number || (run.number === latest.number && run.attempt > latest.attempt)) latest = run;
  }
  return latest;
}

async function jobSucceeded(github: Evidence['github'], run: Run, workflow: Workflow, sha: string) {
  const jobs = await listAll(github, `actions/runs/${run.id}/attempts/${run.attempt}/jobs`, 'jobs');
  const matching = jobs.map(record).filter(job => job?.name === workflow.job);
  const job = matching[0];
  return matching.length === 1 && job?.run_id === run.id && job.head_sha === sha &&
    job.status === 'completed' && job.conclusion === 'success';
}

export async function verifyReleaseCi(sha: string, evidence: Evidence, branch?: string): Promise<string> {
  if (!shaPattern.test(sha)) throw new Error('正式上传须使用完整的提交 SHA。');
  const refs = matchingRefs(evidence.readRefs(), sha).filter(item => !branch || item.ref === `refs/heads/${branch}`);
  if (!refs.length) throw new Error('当前提交不在远端 release/X.Y.Z 分支或 vX.Y.Z 标签上，正式上传已停止。');
  const runs = await Promise.all(workflows.map(workflow => listAll(evidence.github,
    `actions/workflows/${workflow.file}/runs?event=push&head_sha=${sha}`, 'workflow_runs')));

  for (const ref of refs) {
    const latest = workflows.map((workflow, index) => latestRun(runs[index], workflow, ref, sha));
    if (latest.some(run => run?.status !== 'completed' || run.conclusion !== 'success')) continue;
    const passed = await Promise.all(workflows.map((workflow, index) => {
      const run = latest[index];
      return run ? jobSucceeded(evidence.github, run, workflow, sha) : false;
    }));
    if (!passed.every(Boolean)) continue;
    if (!matchingRefs(evidence.readRefs(), sha).some(candidate => candidate.ref === ref.ref)) {
      throw new Error('检查期间远端发布引用已变化，请重新核对发布版本。');
    }
    return ref.name;
  }

  throw new Error('同一远端发布引用与提交的 release-gate 最新推送检查须成功，正式上传已停止。');
}

function remoteRefs(root: string): string {
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  let remote: string;
  try { remote = git('remote', 'get-url', 'origin').trim(); }
  catch { throw new Error('未配置正式仓库的 GitHub origin，无法核对远端发布版本。'); }
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)chendpoc\/senche-erp(?:\.git)?\/?$/i.test(remote)) {
    throw new Error('GitHub origin 与正式仓库不一致，正式上传已停止。');
  }
  try { return git('ls-remote', '--heads', '--tags', 'origin', 'refs/heads/release/*', 'refs/tags/v*'); }
  catch { throw new Error('无法读取 GitHub 远端发布分支与标签，请检查网络后重试。'); }
}

async function githubCli(root: string, path: string): Promise<unknown> {
  const { stdout } = await promisify(execFile)('gh', ['api', '--method', 'GET', '--hostname', 'github.com',
    `repos/${repository}/${path}`, '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2026-03-10'], {
    cwd: root, encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  return JSON.parse(stdout);
}

export function createGithubActionReader(request: typeof fetch, explicitToken: string | undefined, readWithCli: Evidence['github']) {
  let useCli = false;
  return async (path: string): Promise<unknown> => {
    try {
      if (!useCli) {
        const response = await request(`https://api.github.com/repos/${repository}/${path}`, {
          headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10',
            ...(explicitToken ? { authorization: `Bearer ${explicitToken}` } : {}) },
          signal: AbortSignal.timeout(10_000),
          redirect: 'error',
        }).catch(() => undefined);
        if (response?.ok) return await response.json();
        if (response && response.status !== 403 && response.status !== 429) throw new Error('GitHub request failed');
        useCli = true;
      }
      return await readWithCli(path);
    } catch {
      throw new Error('无法读取 GitHub Actions 发布检查，请检查网络，或使用可读取 Actions 的 GitHub 登录后重试。');
    }
  };
}

export function verifyProductionReleaseCi(root: string, sha: string, branch?: string) {
  const github = createGithubActionReader(fetch, process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim(),
    (path) => githubCli(root, path));
  return verifyReleaseCi(sha, { readRefs: () => remoteRefs(root), github }, branch);
}
