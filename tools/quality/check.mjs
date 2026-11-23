import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ESLint } from 'eslint';
import { sources } from './scope.mjs';
import { checkTemplate } from './wxml.mjs';

const baselinePath = 'tools/quality/baseline.json';
const initialSource = '9e07c1bfeeef58a3bef5a1ce1b65c1a363654a49';
const root = fileURLToPath(new URL('../../', import.meta.url));
const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trimEnd();
const git = (args) => execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const readBlob = (ref, file) => git(['show', `${ref}:${file}`]);
const hash = (source) => createHash('sha256').update(source).digest('hex');

function baseBaseline(base) {
  const files = git(['ls-tree', '--name-only', '-r', '-z', base, '--', baselinePath]).split('\0');
  return files.includes(baselinePath) ? JSON.parse(readBlob(base, baselinePath)) : null;
}

async function check() {
  const { values: { base = 'HEAD', tree, report } } = parseArgs({
    options: { base: { type: 'string' }, tree: { type: 'string' }, report: { type: 'boolean' } },
  });
  const list = tree
    ? git(['ls-tree', '--name-only', '-r', '-z', tree])
    : git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const files = [...new Set(list.split('\0').filter(Boolean))];
  const read = tree ? (file) => readBlob(tree, file) : (file) => readFileSync(join(root, file), 'utf8');
  const scope = JSON.parse(read('tools/quality/wxml-scope.json'));
  const { templates, scripts } = sources(files, read, scope);
  const baseline = report ? {} : JSON.parse(read(baselinePath));
  const previous = report ? {} : baseBaseline(base);
  const problems = [];
  const debt = {};

  function inspect(file, content, messages) {
    if (messages.length === 0) return;
    const digest = hash(content);
    debt[file] = digest;
    if (!Object.hasOwn(baseline, file) || baseline[file] !== digest) {
      problems.push(...messages.map((message) => `${file}: ${message}`));
    }
  }

  for (const file of templates) {
    const content = read(file);
    inspect(file, content, await checkTemplate(content, file));
  }

  const eslint = new ESLint({ cwd: root, overrideConfigFile: join(root, 'tools/quality/eslint.config.mjs') });
  for (const file of scripts) {
    const content = read(file);
    const [result] = await eslint.lintText(content, { filePath: file });
    inspect(file, content, result.messages.map(({ line, column, message, ruleId }) =>
      `${line ?? 1}:${column ?? 1} ${message}${ruleId ? ` (${ruleId})` : ''}`));
  }

  if (report) {
    console.log(JSON.stringify(debt, null, 2));
    return;
  }
  for (const [file, digest] of Object.entries(baseline)) {
    if (debt[file] !== digest) {
      problems.push(`${file}: 存量基线已过期或文件不在检查范围，请移除此条目。`);
    }
    const allowed = previous
      ? Object.hasOwn(previous, file) && previous[file] === digest
      : files.includes(file) && hash(readBlob(initialSource, file)) === digest && hash(readBlob(base, file)) === digest;
    if (!allowed) problems.push(`${file}: 存量基线不得新增或更新豁免。`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`Quality OK · ${templates.length} WXML · ${scripts.length} JS/TS · ${Object.keys(baseline).length} 存量条目`);
}

check().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
