import { execFileSync } from 'node:child_process';

const [scope = 'all', option] = process.argv.slice(2);
if (!['all', 'business', 'quality'].includes(scope) || (option !== undefined && option !== '--plan')) {
  throw new Error('Usage: node scripts/test-affected.ts [all|business|quality] [--plan]');
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const requestedBase = process.env.PR_BASE || process.env.BASE_SHA || 'origin/main';
let tracked: string;
try {
  const base = git('rev-parse', '--verify', '--end-of-options', requestedBase + '^{commit}').trim();
  const ancestor = git('merge-base', base, 'HEAD').trim();
  tracked = git('diff', '--name-only', '-z', '--no-renames', ancestor, '--');
} catch {
  console.log('No usable comparison base; check the entire tracked tree.');
  tracked = git('ls-files', '-z');
}
const changed = [...new Set([
  ...tracked.split('\0'),
  ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0'),
])].filter(Boolean);
const has = (pattern: RegExp) => changed.some(file => pattern.test(file));
const workspace = has(/^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.nvmrc|\.npmrc|tsconfig[^/]*\.json)$/);
const shared = workspace || has(/^packages\//);
const broad = shared || has(/^(?:scripts|tools|\.github)\//);
const server = broad || has(/^(?:apps\/server\/|Dockerfile$|\.dockerignore$)/);
const web = broad || has(/^apps\/web\//);
const fn = has(/^cloudfunctions\//);
const mini = broad || fn || has(/^apps\/miniprogram\//) || has(/^(?:project\.config|cloudbaserc)\.json$/);
const business: string[] = [];
const quality: string[] = [];
if (mini || web || has(/^tests\//)) business.push('test:business');
if (server) business.push('test:server');
if (server || web || mini) quality.push('typecheck');
if (web) quality.push('build:web');
if (mini) quality.push('build:function');
if (broad) quality.push('test:quality');
else {
  if (fn) quality.push('--filter senche-warehouse lint');
  if (server) quality.push('--filter @senche/server lint', '--filter @senche/server format:check');
  if (web) quality.push('--filter @senche/web lint', '--filter @senche/web format:check');
}

const commands = scope === 'business' ? business : scope === 'quality' ? quality : [...business, ...quality];
if (!commands.length) console.log('No affected checks.');
for (const command of commands) {
  console.log('pnpm ' + command);
  if (option !== '--plan') execFileSync('pnpm', command.split(' '), { stdio: 'inherit' });
}
