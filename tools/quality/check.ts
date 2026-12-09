import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ESLint } from 'eslint';
import config from './eslint.config.ts';
import { addedJavaScript, bootstrapScope, isQualitySource, sources, type ReadSource, type Scope } from './scope.ts';
import { miniArtifacts } from './mini-artifacts.ts';
import { readTreeSources } from './git-blobs.ts';
import { inspectArchitecture } from './architecture.ts';
import { lintGroup, scriptGroups } from './script-groups.ts';
import { checkTemplate } from './wxml.ts';

type Baseline = Record<string, string>;
type LegacyJavaScript = { anchor: string; files: Baseline };

const baselinePath = 'tools/quality/baseline.json';
const legacyPath = 'tools/quality/legacy-javascript.json';
const scopePath = 'tools/quality/wxml-scope.json';
const initialSource = '9e07c1bfeeef58a3bef5a1ce1b65c1a363654a49';
const root = fileURLToPath(new URL('../../', import.meta.url));
const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trimEnd();
const git = (args: string[]) => execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const readBlob = (ref: string, file: string) => git(['show', `${ref}:${file}`]);
const hash = (source: string) => createHash('sha256').update(source).digest('hex');

const paths = (list: string) => new Set(list.split('\0').filter(Boolean));
const treePaths = (ref: string) => paths(git(['ls-tree', '--name-only', '-r', '-z', ref]));

// Compare the same native source across the workspace relocation, including older release trees.
// Only the migrated native paths are mapped. New package files keep their repository paths.
const nativePrefix = 'apps/miniprogram/';
function qualityPath(file: string) {
  if (!file.startsWith(nativePrefix)) return file;
  const local = file.slice(nativePrefix.length);
  return /^(?:app\.(?:js|json|d\.ts|wxss)$|sitemap\.json$|theme\.json$|(?:assets|behaviors|components|pages|miniprogram_npm|services|styles|utils|vendor)\/|config\/cloudbase\.js$|demos\/radio\/)/.test(local)
    ? local : file;
}
function pathIndex(files: Set<string>) {
  const index = new Map<string, string>();
  for (const file of files) {
    const key = qualityPath(file);
    if (index.has(key)) throw new Error('Duplicate native source: ' + key);
    index.set(key, file);
  }
  return index;
}

function checkScope(
  files: Set<string>, current: ReturnType<typeof sources>, baseFiles: Set<string>, readBase: ReadSource,
  previousScope: Scope, previousBaseline: Baseline | null, generated: string[], changedPaths: () => Set<string>,
) {
  const previous = sources(baseFiles, readBase, previousScope);
  const checked = new Set([...current.templates, ...current.scripts, ...generated]);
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

const atAnchor = (anchor: string, file: string, digest: string) => {
  try {
    return hash(readBlob(anchor, file)) === digest;
  } catch {
    return false;
  }
};

// The TypeScript rule is evaluated against the pull request base, so a branch written before the
// rule landed is measured as if every path it owns were new. `legacy-javascript.json` records the
// paths and contents of one fixed pre-rule commit: an entry only covers a file that still sits at
// that path with exactly that content, so a new path, a rewrite or a move stays a violation.
function checkLegacyJavaScript(
  legacy: LegacyJavaScript, previous: LegacyJavaScript | null, files: Set<string>, read: ReadSource,
) {
  const problems: string[] = [];
  if (previous && previous.anchor !== legacy.anchor) {
    return [`${legacyPath}: 存量 JavaScript 豁免的锚定提交不得更换（${previous.anchor} → ${legacy.anchor}）。`];
  }
  for (const [file, digest] of Object.entries(legacy.files)) {
    if (files.has(file) && hash(read(file)) !== digest) {
      problems.push(`${file}: 存量 JavaScript 豁免已过期；文件已修改或迁移，请删除该条目。`);
      continue;
    }
    // A file that this tree does not carry belongs to work still on its own branch; the entry
    // grants nothing here and stays until that branch converts, moves or deletes the file.
    const recorded = previous
      ? Object.hasOwn(previous.files, file) && previous.files[file] === digest
      : atAnchor(legacy.anchor, file, digest);
    if (!recorded) {
      problems.push(`${file}: 存量 JavaScript 豁免不得新增或更新；只能记录锚定提交 ${legacy.anchor} 上原样存在的内容。`);
    }
  }
  return problems;
}

async function check() {
  const { values: { base = 'HEAD', tree, report } } = parseArgs({
    options: { base: { type: 'string' }, tree: { type: 'string' }, report: { type: 'boolean' } },
  });
  const physicalFiles = tree ? treePaths(tree) : paths(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']));
  if (!tree) {
    for (const file of physicalFiles) {
      if (!existsSync(join(root, file))) physicalFiles.delete(file);
    }
  }
  const index = pathIndex(physicalFiles);
  const files = new Set(index.keys());
  const contents = tree ? readTreeSources(gitRoot, tree, physicalFiles) : new Map<string, string>();
  const read: ReadSource = (file) => {
    const physical = index.get(file) ?? file;
    let content = contents.get(physical);
    if (content === undefined) {
      content = tree ? readBlob(tree, physical) : readFileSync(join(root, physical), 'utf8');
      contents.set(physical, content);
    }
    return content;
  };
  const current = sources(files, read, JSON.parse(read(scopePath)) as Scope);
  const { templates, scripts } = current;
  const baseline: Baseline = report ? {} : JSON.parse(read(baselinePath)) as Baseline;
  const baseIndex = pathIndex(report ? new Set<string>() : treePaths(base));
  const baseFiles = new Set(baseIndex.keys());
  const scopeFiles = (paths: Iterable<string>) => new Set([...paths].filter(file => /\.(?:json|wxml)$/.test(file)));
  const baseScope = readTreeSources(gitRoot, base, scopeFiles(baseIndex.values()));
  const readBase: ReadSource = (file) => {
    const physical = baseIndex.get(file) ?? file;
    return baseScope.get(physical) ?? readBlob(base, physical);
  };
  const previous = baseFiles.has(baselinePath) ? JSON.parse(readBase(baselinePath)) as Baseline : null;
  const problems: string[] = [];
  if (!report) {
    // Architecture boundaries also apply to TypeScript demo entry points outside the WXML lint scope.
    const architectureFiles = [...physicalFiles].filter(file =>
      /\.[cm]?[jt]sx?$/.test(file) &&
      !/(?:^|\/)(?:miniprogram_npm|node_modules|vendor|dist|build|coverage|archive)\//.test(file));
    problems.push(...inspectArchitecture(physicalFiles, architectureFiles, file => read(qualityPath(file))));
    // A pre-adoption target must not inherit exclusions from the change being checked.
    function originalScope() {
      const original = treePaths(initialSource);
      const data = readTreeSources(gitRoot, initialSource, scopeFiles(original));
      return bootstrapScope(original, file => data.get(file) ?? readBlob(initialSource, file));
    }
    const previousScope = baseFiles.has(scopePath) ? JSON.parse(readBase(scopePath)) as Scope : originalScope();
    const generated: string[] = [];
    if (physicalFiles.has('scripts/sync-mini-packages.ts')) {
      for (const [file, expected] of miniArtifacts(source => read(qualityPath(source)))) {
        const local = qualityPath(file);
        if (!files.has(local) || read(local) !== expected) problems.push(file + ': regenerate with pnpm build:mini-packages');
        else generated.push(local);
      }
    }
    problems.push(...checkScope(files, current, baseFiles, readBase, previousScope, previous, generated,
      () => {
        const changed = changedSourcePaths(base, tree, physicalFiles, new Set(baseIndex.values()));
        const candidates = new Set([...changed].map(qualityPath));
        // An unchanged mirror/vendor file relocated with the native root is not a source edit.
        const checked = new Set([...current.templates, ...current.scripts]);
        const oldObjects = new Map(git(['ls-tree', '-r', '-z', base]).split('\0').filter(Boolean).map((line) => {
          const split = line.indexOf('\t');
          return [line.slice(split + 1), line.slice(0, split).split(' ')[2]];
        }));
        for (const file of candidates) {
          if (!isQualitySource(file) || checked.has(file) || !index.has(file) || !baseIndex.has(file) ||
              index.get(file) === baseIndex.get(file)) continue;
          const bytes = Buffer.from(read(file));
          const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
          if (oldObjects.get(baseIndex.get(file)!) === blob) candidates.delete(file);
        }
        return candidates;
      }));
    const legacy = JSON.parse(read(legacyPath)) as LegacyJavaScript;
    const previousLegacy = baseFiles.has(legacyPath) ? JSON.parse(readBase(legacyPath)) as LegacyJavaScript : null;
    problems.push(...checkLegacyJavaScript(legacy, previousLegacy, files, read));
    for (const file of addedJavaScript(files, baseFiles, current, previousScope)) {
      // A path kept byte-identical since the recorded pre-rule commit is grandfathered; anything
      // new, rewritten or moved still has to become TypeScript.
      if (legacy.files[file] !== hash(read(file))) {
        problems.push(`${file}: 新增自有 JavaScript 路径必须使用 TypeScript。`);
      }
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
  const entryFile = 'apps/web/browser-entries.json';
  const entries = files.has(entryFile) ? JSON.parse(read(entryFile)) as Record<string, string[]> : {};
  for (const group of scriptGroups(scripts, read, entries)) {
    await lintGroup(eslint, group);
    for (const part of group) inspect(part.file, part.content, part.messages);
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
