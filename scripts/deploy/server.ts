import { execFileSync } from 'node:child_process';
import { productionTarget } from '../../packages/constants/src/target.ts';
import { verifyProductionReleaseCi } from '../release-ci.ts';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--dry-run')) {
  throw new Error('用法：pnpm deploy:server [--dry-run]');
}
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const branch = git('branch', '--show-current');
if (!/^release\/\d+\.\d+\.\d+$/.test(branch)) throw new Error('请先切换到目标 release/X.Y.Z 分支。');
const sha = git('rev-parse', 'HEAD');
await verifyProductionReleaseCi(process.cwd(), sha, branch);

const request = {
  EnvId: productionTarget.envId,
  ServerName: 'senche-warehouse-preview',
  DeployInfo: {
    DeployType: 'repository',
    RepoInfo: { Source: 'github', Repo: 'chendpoc/senche-erp', Branch: branch },
    DeployRemark: `Expected SHA ${sha}`,
    ReleaseType: 'FULL',
  },
  Items: [
    { Key: 'MinNum', IntValue: 1 },
    { Key: 'BuildDir', Value: '.' },
    { Key: 'Dockerfile', Value: 'Dockerfile' },
    { Key: 'Port', IntValue: 9000 },
  ],
};
console.log(JSON.stringify(request, null, 2));
if (!args.length) {
  execFileSync('tcb', ['api', 'tcbr', 'UpdateCloudRunServer', '--api-version', '2022-02-17',
    '--body', JSON.stringify(request), '--json'], { stdio: 'inherit' });
}
