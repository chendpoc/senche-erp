import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ESLint } from 'eslint';
import config from './eslint.config.mts';
import { addedJavaScript, bootstrapScope, isQualitySource, sources, type ReadSource, type Scope } from './scope.mts';
import { checkTemplate } from './wxml.mts';

type Baseline = Record<string, string>;

const baselinePath = 'tools/quality/baseline.json';
const scopePath = 'tools/quality/wxml-scope.json';
const initialSource = '9e07c1bfeeef58a3bef5a1ce1b65c1a363654a49';
const root = fileURLToPath(new URL('../../', import.meta.url));
const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trimEnd();
const git = (args: string[]) => execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const readBlob = (ref: string, file: string) => git(['show', `${ref}:${file}`]);
const hash = (source: string) => createHash('sha256').update(source).digest('hex');

const paths = (list: string) => new Set(list.split('\0').filter(Boolean));
const treePaths = (ref: string) => paths(git(['ls-tree', '--name-only', '-r', '-z', ref]));

function checkScope(
  files: Set<string>, current: ReturnType<typeof sources>, baseFiles: Set<string>, readBase: ReadSource,
  previousScope: Scope, previousBaseline: Baseline | null, changedPaths: () => Set<string>,
) {
  const previous = sources(baseFiles, readBase, previousScope);
  const checked = new Set([...current.templates, ...current.scripts]);
  const previouslyChecked = new Set([...previous.templates, ...previous.scripts, ...Object.keys(previousBaseline ?? {})]);
  const problems = [...previouslyChecked].filter((file) => files.has(file) && !checked.has(file)).map(
    (file) => `${file}: 检查范围不得缩小；文件仍存在，必须保留在质量检查范围内。`,
  );
  // An edited move may have no detectable rename relationship. In a tree that
  // removes checked files, an excluded source write cannot be treated as independent.
  if ([...previouslyChecked].some((file) => !files.has(file))) {
    for (const file of changedPaths()) {
      if (files.has(file) && isQualitySource(file) && !checked.has(file)) {
        problems.push(`${file}: 删除受检文件时不得同时新增或修改范围外源码；请纳入检查或拆分无关修改。`);
      }
    }
  }
  return problems;
}

function changedSourcePaths(base: string, tree: string | undefined, files: Set<string>, baseFiles: Set<string>) {
  const revisions = tree ? [base, tree] : [base];
  const changed = paths(git(['diff', '--no-renames', '--name-only', '-z', ...revisions, '--']));
  if (!tree) {
    for (const file of files) {
      if (!baseFiles.has(file)) changed.add(file);
    }
  }
  return changed;
}

async function check() {
  const { values: { base = 'HEAD', tree, report } } = parseArgs({
    options: { base: { type: 'string' }, tree: { type: 'string' }, report: { type: 'boolean' } },
  });
  const files = tree ? treePaths(tree) : paths(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']));
  if (!tree) {
    for (const file of files) {
      if (!existsSync(join(root, file))) files.delete(file);
    }
  }
  const read: ReadSource = tree ? (file) => readBlob(tree, file) : (file) => readFileSync(join(root, file), 'utf8');
  const current = sources(files, read, JSON.parse(read(scopePath)) as Scope);
  const { templates, scripts } = current;
  const baseline: Baseline = report ? {} : JSON.parse(read(baselinePath)) as Baseline;
  const baseFiles = report ? new Set<string>() : treePaths(base);
  const readBase: ReadSource = (file) => readBlob(base, file);
  const previous = baseFiles.has(baselinePath) ? JSON.parse(readBase(baselinePath)) as Baseline : null;
  const problems: string[] = [];
  if (!report) {
    // A pre-adoption target must not inherit exclusions from the change being checked.
    const previousScope = baseFiles.has(scopePath)
      ? JSON.parse(readBase(scopePath)) as Scope
      : bootstrapScope(treePaths(initialSource), (file) => readBlob(initialSource, file));
    problems.push(...checkScope(files, current, baseFiles, readBase, previousScope, previous,
      () => changedSourcePaths(base, tree, files, baseFiles)));
    for (const file of addedJavaScript(files, baseFiles, current, previousScope)) {
      problems.push(`${file}: 新增自有 JavaScript 路径必须使用 TypeScript。`);
    }
  }
  const debt: Baseline = {};

  function inspect(file: string, content: string, messages: string[]) {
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

  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config });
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
      problems.push(`${file}: 存量基线已过期，请在修复或删除文件后移除此条目。`);
    }
    const allowed = previous
      ? Object.hasOwn(previous, file) && previous[file] === digest
      : files.has(file) && baseFiles.has(file) && hash(readBlob(initialSource, file)) === digest && hash(readBase(file)) === digest;
    if (!allowed) problems.push(`${file}: 存量基线不得新增或更新豁免。`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`Quality OK · ${templates.length} WXML · ${scripts.length} JS/TS · ${Object.keys(baseline).length} 存量条目`);
}

check().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
