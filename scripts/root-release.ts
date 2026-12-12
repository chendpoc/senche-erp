import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disabledClient, invalidate, withClientLock } from './root-release-hooks.ts';
import { workspaceIdFrom } from '../packages/constants/src/workspace.ts';
import { productionTarget } from '../packages/constants/src/target.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const build = join(root, 'build');
const generated = join(root, 'apps', 'miniprogram', 'config', 'generated');
const client = join(generated, 'cloud-release.js');
const lock = join(build, '.root-release-lock');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const completeSha = /^[a-f0-9]{40}$/;

function checkTree() {
  const dirty = git('status', '--porcelain=v1', '--untracked-files=no');
  const unexpected = git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter((file) =>
    file && file !== 'AGENTS.md' && file !== '样品仓储_小程序UI演示_V1.pdf' && !file.startsWith('.multica/') &&
    !/^docs\/prd\/\d{2}_[^/]+_(prd|prompt)\.md\.docx$/.test(file) &&
    file !== 'cloudfunctions/sencheWarehouse/package-lock.json');
  if (dirty || unexpected.length) throw new Error('构建需要干净的提交树，请先提交或移出改动与未跟踪文件。');
  return git('rev-parse', 'HEAD').trim();
}

function manifest(sourceSha: string) {
  const project = JSON.parse(readFileSync(join(root, 'project.config.json'), 'utf8'));
  const targetCopy = JSON.parse(readFileSync(join(root, 'apps/miniprogram/config/target-contract.json'), 'utf8'));
  if (JSON.stringify(targetCopy) !== JSON.stringify(productionTarget))
    throw new Error('小程序目标契约副本已过期，请运行 pnpm sync:target。');
  if (project.miniprogramRoot !== 'apps/miniprogram/' || project.appid !== productionTarget.appId)
    throw new Error('项目与正式目标不一致。');
  const apiOrigin = process.env.SENCHE_PUBLIC_ORIGIN;
  if (!apiOrigin) throw new Error('生产发布必须配置 SENCHE_PUBLIC_ORIGIN。');
  const transport = process.env.SENCHE_MP_TRANSPORT ?? 'http';
  if (transport !== 'http' && transport !== 'cloud') throw new Error('SENCHE_MP_TRANSPORT 只能是 http 或 cloud。');
  return {
    appId: productionTarget.appId,
    envId: productionTarget.envId,
    functionName: productionTarget.functionName,
    apiOrigin,
    workspaceId: workspaceIdFrom(process.env),
    sourceSha,
    transport,
  };
}

async function run() {
  const [command, mode, pin, ...extra] = process.argv.slice(2);
  if (!['prepare', 'verify', 'verify-simulator'].includes(command) || mode !== 'production' || extra.length ||
    (command === 'prepare' ? !completeSha.test(pin ?? '') : pin !== undefined)) {
    throw new Error('用法: node --experimental-strip-types scripts/root-release.ts prepare production <完整 HEAD SHA>，或 verify production、verify-simulator production');
  }
  if (command === 'verify-simulator' && !existsSync(lock) && existsSync(client) && readFileSync(client, 'utf8') === disabledClient) {
    const sourceSha = git('rev-parse', 'HEAD').trim();
    manifest(sourceSha);
    console.log('verified disabled simulator ' + sourceSha);
    return;
  }
  const sourceSha = checkTree();
  const release = manifest(sourceSha);
  const clientSource = 'module.exports = ' + JSON.stringify({ ...release, mode: 'production' }, null, 2) + ';\n';
  if (command !== 'prepare') {
    if (existsSync(lock) || !existsSync(client) || readFileSync(client, 'utf8') !== clientSource)
      throw new Error('缺少、过时或不匹配的 production 清单，请先用完整 HEAD SHA 重新准备。');
    if (command === 'verify-simulator') {
      console.log(`verified simulator production ${sourceSha}`);
      return;
    }
    const { verifyProductionReleaseCi } = await import('./release-ci.ts');
    const ref = await verifyProductionReleaseCi(root, sourceSha);
    if (checkTree() !== sourceSha || existsSync(lock) || !existsSync(client) || readFileSync(client, 'utf8') !== clientSource)
      throw new Error('检查期间本地提交或发布清单已变化，请重新核对发布版本。');
    console.log(`verified production ${sourceSha} ${ref}`);
    return;
  }
  if (pin !== sourceSha) throw new Error('指定 SHA 必须等于当前干净的 HEAD。');

  mkdirSync(build, { recursive: true });
  mkdirSync(lock);
  let scratch: string | undefined;
  try {
    scratch = mkdtempSync(join(build, '.root-release-'));
    if (checkTree() !== sourceSha) throw new Error('构建期间 HEAD 变化，请重试。');
    mkdirSync(generated, { recursive: true });
    const stagedClient = join(scratch, 'cloud-release.js');
    writeFileSync(stagedClient, clientSource);
    withClientLock(root, () => {
      if (git('rev-parse', 'HEAD').trim() !== sourceSha) throw new Error('发布期间 HEAD 已变化，请重试。');
      renameSync(stagedClient, client);
    });
    if (git('rev-parse', 'HEAD').trim() !== sourceSha) {
      invalidate(root);
      throw new Error('发布清单写入期间 HEAD 已变化，请按新提交重新准备。');
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  }
  console.log(`prepared production ${sourceSha}`);
}

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
