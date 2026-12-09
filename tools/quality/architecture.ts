import { posix as path } from 'node:path';
import ts from 'typescript';

type Graph = Map<string, Set<string>>;
type Manifest = {
  name?: string;
  exports?: string | Record<string, string | Record<string, string>>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
type Workspace = { root: string; name: string; manifest: Manifest };

function edge(graph: Graph, from: string, to: string) {
  if (!graph.has(from)) graph.set(from, new Set());
  graph.get(from)!.add(to);
}

// Report each cyclic component once, including a self-import.
function cycles(graph: Graph) {
  const ids = new Map<string, number>();
  const low = new Map<string, number>();
  const pending: string[] = [];
  const active = new Set<string>();
  const found: string[] = [];
  function visit(file: string) {
    const id = ids.size;
    ids.set(file, id);
    low.set(file, id);
    pending.push(file);
    active.add(file);
    for (const next of graph.get(file) ?? []) {
      if (!ids.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file)!, low.get(next)!));
      } else if (active.has(next)) {
        low.set(file, Math.min(low.get(file)!, ids.get(next)!));
      }
    }
    if (low.get(file) !== id) return;
    const component: string[] = [];
    let member: string;
    do {
      member = pending.pop()!;
      active.delete(member);
      component.push(member);
    } while (member !== file);
    if (component.length > 1 || graph.get(file)?.has(file)) found.push(component.sort().join(', '));
  }
  for (const file of graph.keys()) if (!ids.has(file)) visit(file);
  return found;
}

function moduleName(node: ts.Node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) return node.arguments[0];
}

function qualifiedName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return qualifiedName(node.expression);
  if (ts.isPropertyAccessExpression(node)) return qualifiedName(node.expression) + '.' + node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return qualifiedName(node.expression) + '.' + node.argumentExpression.text;
  }
}

const transports = new Set(['fetch', 'window.fetch', 'globalThis.fetch', 'wx.request', 'wx.cloud.callFunction']);
function transportUses(node: ts.Node) {
  const uses: string[] = [];
  if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier)) {
    const provider = node.moduleSpecifier.text;
    const names = node.importClause.namedBindings;
    if ((provider === 'node-fetch' && node.importClause.name) ||
        (provider === 'undici' && names && ts.isNamedImports(names) &&
          names.elements.some(item => !item.isTypeOnly && (item.propertyName ?? item.name).text === 'fetch'))) {
      uses.push(provider + ':fetch');
    }
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ||
      (ts.isIdentifier(node) && ts.isCallExpression(node.parent) && node.parent.expression === node)) {
    const name = qualifiedName(node);
    if (name && transports.has(name)) uses.push(name);
  }
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const source = qualifiedName(node.initializer);
    if (source === 'fetch') uses.push(source);
    if (source && ts.isObjectBindingPattern(node.name)) {
      for (const element of node.name.elements) {
        const key = element.propertyName ?? element.name;
        if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) continue;
        const name = source + '.' + key.text;
        if (transports.has(name)) uses.push(name);
      }
    }
  }
  return uses;
}

export function inspectArchitecture(files: Set<string>, scripts: Iterable<string>, read: (file: string) => string) {
  const workspaces: Workspace[] = [];
  const manifests = [...files].filter(file => file.endsWith('/package.json') &&
    !/(?:^|\/)(?:miniprogram_npm|node_modules|vendor|dist|build|archive)\//.test(file));
  const byRoot = new Map<string, Manifest>();
  for (const file of manifests) {
    const manifest = JSON.parse(read(file)) as Manifest;
    const root = path.dirname(file);
    byRoot.set(root, manifest);
    if (manifest.name) workspaces.push({ root, name: manifest.name, manifest });
  }
  for (const pkg of [...workspaces]) {
    for (const [name, spec] of Object.entries({ ...pkg.manifest.dependencies, ...pkg.manifest.devDependencies })) {
      if (!spec.startsWith('link:')) continue;
      const root = path.join(pkg.root, spec.slice(5));
      const manifest = byRoot.get(root);
      if (manifest && !workspaces.some(item => item.root === root)) workspaces.push({ root, name, manifest });
    }
  }
  workspaces.sort((a, b) => b.root.length - a.root.length);
  const byName = new Map(workspaces.map(pkg => [pkg.name, pkg]));
  const moduleGraph: Graph = new Map();
  const workspaceGraph: Graph = new Map();
  const diagnostics: string[] = [];
  const order = ['@senche/constants', '@senche/types', '@senche/utils', '@senche/request'];
  const reportDependency = (from: string, to: string) => {
    edge(workspaceGraph, from, to);
    if (order.includes(from) && (order.indexOf(to) < 0 || order.indexOf(from) < order.indexOf(to))) {
      diagnostics.push('dependency direction: ' + from + ' -> ' + to);
    }
  };
  const dependency = (pkg: Workspace | undefined, name: string) => {
    const spec = pkg?.manifest.dependencies?.[name] ?? pkg?.manifest.devDependencies?.[name];
    if (spec?.startsWith('link:') && pkg) {
      const root = path.join(pkg.root, spec.slice(5));
      return workspaces.find(candidate => candidate.root === root);
    }
    const alias = spec?.match(/^workspace:(.+)@[^@]*$/)?.[1];
    return byName.get(alias ?? name);
  };
  for (const pkg of workspaces) {
    for (const dep of Object.keys({ ...pkg.manifest.dependencies, ...pkg.manifest.devDependencies })) {
      const other = dependency(pkg, dep);
      if (other) reportDependency(pkg.name, other.name);
    }
  }
  const owner = (file: string) => workspaces.find(pkg => file.startsWith(pkg.root + '/'));
  function resolve(file: string, name: string) {
    const pkg = owner(file);
    let target: string;
    if (name.startsWith('.')) target = path.join(path.dirname(file), name);
    else if (pkg && name.startsWith('@/')) {
      const src = pkg.root === 'apps/miniprogram' || pkg.root.startsWith('cloudfunctions/') ? '' :
        pkg.root === 'tools' ? 'quality' : 'src';
      target = path.join(pkg.root, src, name.slice(2));
    } else {
      const parts = name.split('/');
      const count = name.startsWith('@') ? 2 : 1;
      const other = dependency(pkg, parts.slice(0, count).join('/'));
      if (!other) return;
      if (pkg && pkg !== other) reportDependency(pkg.name, other.name);
      const sub = parts.slice(count).join('/');
      const exports = other.manifest.exports;
      const key = sub ? './' + sub : '.';
      let entry = typeof exports === 'string' ? (!sub && exports) :
        exports?.[key] ?? (sub ? undefined : exports?.types) ?? (exports ? undefined : key);
      if (!entry && exports && typeof exports === 'object') {
        for (const [pattern, replacement] of Object.entries(exports)) {
          const [prefix, suffix] = pattern.split('*');
          if (suffix === undefined || !key.startsWith(prefix) || !key.endsWith(suffix) || typeof replacement !== 'string') continue;
          entry = replacement.replace('*', key.slice(prefix.length, key.length - suffix.length));
          break;
        }
      }
      if (entry && typeof entry === 'object') entry = entry.types ?? entry.import ?? entry.require ?? entry.default;
      if (typeof entry !== 'string') return;
      target = path.join(other.root, entry);
    }
    const stem = target.replace(/\.(?:[cm]?js|jsx)$/, '');
    return [target, ...['.ts', '.tsx', '.d.ts', '.js', '.cts', '.mjs', '.cjs', '/index.ts', '/index.js'].map(ext => stem + ext)]
      .find(candidate => files.has(candidate));
  }
  for (const file of scripts) {
    const page = /^apps\/(?:web\/src\/(?!request\/)|miniprogram\/(?:pages|components)\/)/.test(file);
    const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (page) for (const name of transportUses(node)) diagnostics.push('page transport: ' + file + ' -> ' + name);
      const spec = moduleName(node);
      if (spec && ts.isStringLiteralLike(spec)) {
        if (/^(?:\.\.\/){3}/.test(spec.text)) diagnostics.push('deep import: ' + file + ' -> ' + spec.text);
        const target = resolve(file, spec.text);
        if (target) {
          edge(moduleGraph, file, target);
          const from = owner(file);
          const to = owner(target);
          if (from && to && from !== to) reportDependency(from.name, to.name);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  diagnostics.push(...cycles(moduleGraph).map(c => 'module cycle: ' + c));
  diagnostics.push(...cycles(workspaceGraph).map(c => 'workspace cycle: ' + c));
  return [...new Set(diagnostics)].sort();
}
