import { execFileSync } from 'node:child_process';

const root = process.cwd();
const base = process.env.PR_BASE || process.env.BASE_SHA || 'origin/main';
const changed = [...new Set([
  ...execFileSync('git', ['diff', '--name-only', base], { cwd: root, encoding: 'utf8' }).split('\n'),
  ...execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n'),
])].filter(Boolean);
if (!changed.length) {
  console.log('No source changes; affected checks skipped.');
  process.exit(0);
}
const has = (pattern: RegExp) => changed.some(file => pattern.test(file));
const run = (command: string) => execFileSync('pnpm', command.split(' '), { cwd: root, stdio: 'inherit' });
const shared = has(/^packages\//);
const source = has(/^(?:apps|cloudfunctions|packages|scripts|tools)\//);
console.log('Affected files:\n' + changed.join('\n'));
if (source) run('typecheck');
if (shared || has(/^(?:apps\/miniprogram|apps\/web|cloudfunctions|scripts|tests|\.github)\//)) run('test:business');
if (shared || has(/^apps\/server\//)) run('test:server');
if (shared || has(/^apps\/web\//)) run('build:web');
if (shared || has(/^apps\/server\//)) run('build:server');
if (shared || has(/^(?:cloudfunctions|scripts)\//)) run('build:function');
if (has(/^(?:tools|scripts|\.github)\//) || shared) run('test:quality');
