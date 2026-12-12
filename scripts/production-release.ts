import { execFileSync } from 'node:child_process';
import { productionTarget } from '../packages/constants/src/target.ts';
import { workspaceIdFrom } from '../packages/constants/src/workspace.ts';

export const productionManifestFile = 'production-release.json';
export const miniProgramTargetPath = 'apps/miniprogram/config/target-contract.ts';
export const miniProgramTargetSource = 'module.exports = ' + JSON.stringify(productionTarget, null, 2) + ';\n';

export function cleanReleaseSha(root: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const dirty = git('status', '--porcelain=v1', '--untracked-files=no');
  const unexpected = git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter((file) =>
    file && file !== 'AGENTS.md' && file !== '样品仓储_小程序UI演示_V1.pdf' && !file.startsWith('.multica/') &&
    !/^docs\/prd\/\d{2}_[^/]+_(prd|prompt)\.md\.docx$/.test(file) &&
    file !== 'cloudfunctions/sencheWarehouse/package-lock.json');
  if (dirty || unexpected.length) return undefined;
  return git('rev-parse', 'HEAD').trim();
}

export function productionRelease(sourceSha: string, env: { SENCHE_WORKSPACE_ID?: string | undefined }) {
  const { appId, envId, functionName } = productionTarget;
  return { appId, envId, functionName, workspaceId: workspaceIdFrom(env), sourceSha, mode: 'production' as const };
}
