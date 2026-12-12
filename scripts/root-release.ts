import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disabledClient, invalidate, withClientLock } from './root-release-hooks.ts';
import { workspaceIdFrom } from '../packages/constants/src/workspace.ts';
import { productionTarget } from '../packages/constants/src/target.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const build = join(root, 'build');
const generated = join(root, 'apps', 'miniprogram', 'config', 'generated');
const client = join(generated, 'cloud-release.js');
const demoFunction = join(build, 'demo-functions', 'sencheWarehouseDemo');
const lock = join(build, '.root-release-lock');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const completeSha = /^[a-f0-9]{40}$/;
const demo = JSON.parse(readFileSync(join(root, 'config', 'demo-target.json'), 'utf8'));
const approvedTarget = {
  appId: productionTarget.appId,
  envId: productionTarget.envId,
  functionName: 'sencheWarehouseDemo',
  collection: 'senche_demo_warehouse',
  document: 'demo-20261123',
  imageDirectory: 'senche-demo/20261123/',
};

function checkTree() {
  const dirty = git('status', '--porcelain=v1', '--untracked-files=no');
  const unexpected = git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter((file) =>
    file && file !== 'AGENTS.md' && file !== '样品仓储_小程序UI演示_V1.pdf' && !file.startsWith('.multica/') &&
    !/^docs\/prd\/\d{2}_[^/]+_(prd|prompt)\.md\.docx$/.test(file) &&
    file !== 'cloudfunctions/sencheWarehouse/package-lock.json');
  if (dirty || unexpected.length) throw new Error('构建需要干净的提交树，请先提交或移出改动与未跟踪文件。');
  return git('rev-parse', 'HEAD').trim();
}

function manifest(mode: 'demo' | 'production', sourceSha: string) {
  const project = JSON.parse(readFileSync(join(root, 'project.config.json'), 'utf8'));
  const targetCopy = JSON.parse(readFileSync(join(root, 'apps/miniprogram/config/target-contract.json'), 'utf8'));
  if (JSON.stringify(targetCopy) !== JSON.stringify(productionTarget))
    throw new Error('小程序目标契约副本已过期，请运行 pnpm sync:target。');
  if (project.miniprogramRoot !== 'apps/miniprogram/' || project.appid !== approvedTarget.appId ||
    Object.keys(demo).length !== Object.keys(approvedTarget).length ||
    Object.entries(approvedTarget).some(([key, value]) => demo[key] !== value)) {
    throw new Error('项目或演示目标与已核准值不一致。');
  }
  const apiOrigin = process.env.SENCHE_PUBLIC_ORIGIN ?? (mode === 'demo' ? 'http://127.0.0.1:9000' : undefined);
  if (mode === 'production' && !apiOrigin) throw new Error('生产发布必须配置 SENCHE_PUBLIC_ORIGIN。');
  // The transport is an explicit release decision: an unset value keeps the filed-domain HTTP path, while
  // `cloud` routes session establishment and every action through wx.cloud.callFunction. See
  // docs/miniprogram-cloud-bridge.md for how the two links differ.
  const requested = process.env.SENCHE_MP_TRANSPORT ?? 'http';
  if (requested !== 'http' && requested !== 'cloud') throw new Error('SENCHE_MP_TRANSPORT 只能是 http 或 cloud。');
  const transport = requested;
  const workspaceId = workspaceIdFrom(process.env);
  return mode === 'demo' ? { ...approvedTarget, apiOrigin, workspaceId, sourceSha, transport } : {
    appId: productionTarget.appId, envId: productionTarget.envId, functionName: productionTarget.functionName,
    apiOrigin, workspaceId, sourceSha, transport,
  };
}

async function run() {
  const [command, mode, pin, ...extra] = process.argv.slice(2);
  if ((!['prepare', 'verify', 'verify-simulator'].includes(command) || (command === 'verify-simulator' && mode !== 'demo')) || (mode !== 'demo' && mode !== 'production') ||
    extra.length || (command === 'prepare' ? !completeSha.test(pin ?? '') : pin !== undefined)) {
    throw new Error('用法: node --experimental-strip-types scripts/root-release.ts prepare <demo|production> <完整 HEAD SHA>，或 verify <demo|production>、verify-simulator demo');
  }
  if (command === 'verify-simulator' && !existsSync(lock) && existsSync(client) && readFileSync(client, 'utf8') === disabledClient) {
    const sourceSha = git('rev-parse', 'HEAD').trim();
    manifest(mode, sourceSha);
    console.log('verified disabled simulator ' + sourceSha);
    return;
  }
  const sourceSha = checkTree();
  const release = manifest(mode, sourceSha);
  const clientSource = 'module.exports = ' + JSON.stringify({ ...release, mode }, null, 2) + ';\n';
  const functionSource = JSON.stringify(release, null, 2) + '\n';
  if (command !== 'prepare') {
    if (existsSync(lock) || !existsSync(client) || readFileSync(client, 'utf8') !== clientSource ||
      (mode === 'demo' && (!existsSync(join(demoFunction, 'demo-release.json')) ||
        readFileSync(join(demoFunction, 'demo-release.json'), 'utf8') !== functionSource))) {
      throw new Error(`缺少、过时或不匹配的 ${mode} 清单，请先用完整 HEAD SHA 重新准备。`);
    }
    if (mode === 'production') {
      const { verifyProductionReleaseCi } = await import('./release-ci.ts');
      const ref = await verifyProductionReleaseCi(root, sourceSha);
      if (checkTree() !== sourceSha || existsSync(lock) || !existsSync(client) || readFileSync(client, 'utf8') !== clientSource) {
        throw new Error('检查期间本地提交或发布清单已变化，请重新核对发布版本。');
      }
      console.log(`verified production ${sourceSha} ${ref}`);
    } else console.log(`verified ${mode} ${sourceSha}`);
    return;
  }
  if (pin !== sourceSha) throw new Error('指定 SHA 必须等于当前干净的 HEAD。');

  mkdirSync(build, { recursive: true });
  mkdirSync(lock);
  let scratch: string | undefined;
  let previousFunction: string | undefined;
  let installed = false;
  try {
    scratch = mkdtempSync(join(build, '.root-release-'));
    const stagedFunction = join(scratch, 'sencheWarehouseDemo');
    if (mode === 'demo') {
      execFileSync(process.execPath, [
        '--experimental-strip-types', join(root, 'scripts', 'build-tracking.ts'), stagedFunction,
      ], { cwd: root, stdio: 'inherit' });
      writeFileSync(join(stagedFunction, 'demo-release.json'), functionSource);
    }
    if (checkTree() !== sourceSha) throw new Error('构建期间 HEAD 变化，请重试。');
    mkdirSync(generated, { recursive: true });
    const stagedClient = join(scratch, 'cloud-release.js');
    writeFileSync(stagedClient, clientSource);
    if (mode === 'demo') {
      mkdirSync(join(build, 'demo-functions'), { recursive: true });
      if (existsSync(demoFunction)) {
        const backup = join(mkdtempSync(join(build, '.previous-demo-')), 'sencheWarehouseDemo');
        renameSync(demoFunction, backup);
        previousFunction = backup;
      }
      renameSync(stagedFunction, demoFunction);
      installed = true;
    }
    withClientLock(root, () => {
      if (git('rev-parse', 'HEAD').trim() !== sourceSha) throw new Error('发布期间 HEAD 已变化，请重试。');
      renameSync(stagedClient, client);
    });
    // A concurrent checkout can finish after the pre-publication check and before this rename.
    if (git('rev-parse', 'HEAD').trim() !== sourceSha) {
      invalidate(root);
      throw new Error('发布清单写入期间 HEAD 已变化，请按新提交重新准备。');
    }
  } catch (error) {
    if (installed) rmSync(demoFunction, { recursive: true });
    if (previousFunction) renameSync(previousFunction, demoFunction);
    throw error;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  }
  console.log(`prepared ${mode} ${sourceSha}`);
  if (mode === 'demo') console.log('function: build/demo-functions/sencheWarehouseDemo');
}

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
