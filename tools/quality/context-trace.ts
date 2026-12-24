import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { extract, parseSource, workspaceFiles } from './context-read.ts';

export function checkPath(file: string, paths: Set<string>) {
  if (!paths.has(file) || realpathSync(file) !== resolve(file)) throw new Error('缺失或非普通路径 ' + file);
}

function locate(file: string, source: ts.SourceFile | string, key: string) {
  const hits: number[] = [];
  if (typeof source !== 'string' && file.endsWith('.test.ts')) {
    const tree = source;
    for (const statement of tree.statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
      const call = statement.expression;
      const title = call.arguments[0];
      if (call.expression.getText(tree) === 'test' && title && ts.isStringLiteral(title) && title.text === key)
        hits.push(tree.getLineAndCharacterOfPosition(call.getStart(tree)).line + 1);
    }
  } else if (typeof source !== 'string' && /^\w+$/.test(key)) {
    return extract(source, key).start;
  } else {
    const text = typeof source === 'string' ? source : source.text;
    text.split('\n').forEach((line, i) => { if (line.includes(key)) hits.push(i + 1); });
  }
  if (hits.length !== 1) throw new Error(file + ' ' + key + (hits.length ? ' 多处命中 ' + hits.join(',') : ' 未命中'));
  return hits[0];
}

function migrations(paths: Set<string>, keys: string[]) {
  const rows: string[] = [];
  const found = new Set<string>();
  const names = keys.map(key => {
    if (!/^[\w.]+$/.test(key)) throw new Error('迁移关键词无效');
    return new RegExp('\\b' + key.replaceAll('.', '\\.') + '\\b', 'i');
  });
  for (const dir of ['sql', 'shared-sql']) {
    const prefix = 'packages/database/src/' + dir + '/';
    for (const file of [...paths].filter(path => path.startsWith(prefix) && /^\d+_[a-z_]+\.sql$/.test(path.slice(prefix.length))).sort()) {
      const matches: string[] = [];
      checkPath(file, paths);
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*--/.test(line)) return;
        const hits = keys.filter((_, j) => names[j].test(line));
        if (!hits.length) return;
        hits.forEach(key => found.add(key));
        const type = /^\s*(grant|revoke)\b/i.test(line) ? '授权引用' :
          /pg_get_functiondef|\bexecute\b/i.test(line) ? '动态候选' :
          /\brename\s+to\b/i.test(line) ? '重命名' :
          /\bcreate\s+(or\s+replace\s+)?function\b/i.test(line) ? '定义' : '引用';
        matches.push((i + 1) + type + '(' + hits.join('/') + ')');
      });
      if (matches.length) rows.push(file + ':' + matches.join(','));
    }
  }
  const missing = keys.filter(key => !found.has(key));
  if (missing.length) throw new Error('迁移未命中 ' + missing.join(','));
  return rows;
}

export type Evidence = { file: string; source: ts.SourceFile | string; lines: number[] };

export function trace(query: string, evidence?: Map<string, Evidence>, pageOnly = false) {
  const paths = new Set(workspaceFiles());
  checkPath('docs/architecture.md', paths);
  const sections = readFileSync('docs/architecture.md', 'utf8').split(/^## /m).slice(1);
  const section = sections.find(s => s.startsWith('签收重试 / ') && s.split('\n', 1)[0].split(' / ').includes(query));
  if (!section) return [];
  const required = new Set(pageOnly ? ['页面', '页面测试'] : ['页面', '客户端', '云函数', '共享服务', '身份校验', '迁移', '页面测试', '共享服务测试', '数据库候选测试']);
  const summary: string[] = [];
  const warnings: string[] = [];
  let history: string[] = [];
  for (const line of section.split('\n').slice(1).filter(Boolean)) {
    if (pageOnly && !/^- 页面(?:测试)? /.test(line)) continue;
    try {
      const match = /^- (\S+) ((?:`[^`]+` *)+)(.*)$/.exec(line);
      if (!match) throw new Error('索引行格式错误 ' + line);
      const [, layer, refs, note] = match;
      if (!required.delete(layer)) throw new Error('重复或未知层级 ' + layer);
      const keys = [...refs.matchAll(/`([^`]+)`/g)].map(m => m[1]);
      if (layer === '迁移') {
        history = migrations(paths, keys);
        continue;
      }
      const file = keys.shift()!;
      if (!keys.length) throw new Error('缺少定位条件 ' + file);
      checkPath(file, paths);
      const source = file.endsWith('.sql') ? readFileSync(file, 'utf8') : parseSource(file);
      const lines = [...new Set(keys.map(key => locate(file, source, key)))];
      evidence?.set(layer, { file, source, lines });
      summary.push(layer + ' ' + file + ':' + lines.join(',') + (note ? ' ' + note : ''));
    } catch (error) {
      warnings.push('待核验 ' + (error instanceof Error ? error.message : error));
    }
  }
  if (required.size) warnings.push('待核验 缺少层级 ' + [...required].join(','));
  if (!pageOnly && !history.length) warnings.push('待核验 缺少迁移记录');
  if (warnings.length) process.exitCode = 1;
  if (pageOnly) return [...warnings, ...summary];
  return [
    '本地工作树 · 文档摘要，待核验：环境分派、动态 SQL 与部署状态。测试仅定位，云函数分派覆盖待核验。',
    ...warnings, ...summary, 'SQL 文本候选（基础库仅 sql，共享库再读 shared-sql）共 ' + history.length + ' 个文件',
    ...history,
  ];
}
