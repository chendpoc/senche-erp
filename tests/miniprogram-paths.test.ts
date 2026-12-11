import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../apps/miniprogram/', import.meta.url));
const files: string[] = [];
function walk(directory: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(absolute);
    else files.push(path.relative(root, absolute).split(path.sep).join('/'));
  }
}
walk(root);
const fileSet = new Set(files);
const caseIndex = new Map<string, string[]>();
for (const file of files) {
  const key = file.toLowerCase();
  caseIndex.set(key, [...(caseIndex.get(key) || []), file]);
}
const firstParty = files.filter(file => !file.startsWith('miniprogram_npm/'));
const optionalModules = new Set(['config/cloudbase.js:./generated/cloud-release.js']);
const issues: string[] = [];
function report(kind: string, source: string, specifier: string, expected: string) {
  issues.push(`${kind}: ${source} -> ${specifier} (${expected})`);
}
for (const [key, matches] of caseIndex) {
  if (matches.length > 1) report('CASE_COLLISION', matches[0], key, matches.join(' | '));
}
function candidatesFor(source: string, specifier: string, extensions: string[], component = false) {
  const base = specifier.startsWith('/')
    ? specifier.slice(1)
    : component && !specifier.startsWith('.')
      ? 'miniprogram_npm/' + specifier
      : path.posix.normalize(path.posix.join(path.posix.dirname(source), specifier));
  return path.posix.extname(base)
    ? [base]
    : extensions.flatMap(extension => [base + extension]).concat(extensions.flatMap(extension => base + '/index' + extension));
}
function resolveReference(source: string, specifier: string, extensions: string[], kind: string, component = false) {
  const candidates = candidatesFor(source, specifier, extensions, component);
  if (candidates.some(candidate => fileSet.has(candidate))) return true;
  const wrongCase = candidates.find(candidate => caseIndex.has(candidate.toLowerCase()));
  if (wrongCase) report('CASE_MISMATCH', source, specifier, caseIndex.get(wrongCase.toLowerCase())!.join(' | '));
  else if (!optionalModules.has(source + ':' + specifier)) report(kind, source, specifier, candidates.join(' | '));
  return false;
}
function routeFor(source: string, url: string) {
  const route = url.split('?')[0];
  return route.startsWith('/')
    ? route.slice(1)
    : path.posix.normalize(path.posix.join(path.posix.dirname(source), route));
}

test('mini first-party runtime paths resolve with case-sensitive WeChat semantics', () => {
  for (const source of firstParty.filter(file => /\.(?:js|ts)$/.test(file))) {
    const text = readFileSync(path.join(root, source), 'utf8');
    const pattern = /(?:\brequire\s*\(|\bfrom\s*|\bimport\s*\(|\bimport\s*)\s*['"]([^'"]+)['"]/g;
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (!/^(?:\.|\/)/.test(specifier)) continue;
      if (/\.(?:ts|tsx|mts|cts)$/.test(specifier)) report('SOURCE_EXTENSION', source, specifier, 'remove the TypeScript extension');
      const found = resolveReference(source, specifier, ['.js', '.ts', '.json'], 'UNRESOLVED_MODULE');
      if (found && source.endsWith('.js') && !path.posix.extname(specifier)) {
        const candidates = candidatesFor(source, specifier, ['.js', '.ts', '.json']);
        const hasJs = candidates.some(candidate => candidate.endsWith('.js') && fileSet.has(candidate));
        const hasTs = candidates.some(candidate => candidate.endsWith('.ts') && fileSet.has(candidate));
        if (!hasJs && hasTs) report('JS_TO_TS_EXTENSIONLESS', source, specifier, 'Node cannot resolve this extensionless TypeScript module');
      }
    }
  }

  const app = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8'));
  const pageSet = new Set<string>(app.pages);
  for (const page of app.pages as string[]) {
    if (!fileSet.has(page + '.js') && !fileSet.has(page + '.ts')) report('INCOMPLETE_PAGE', 'app.json', page, 'page script');
    for (const extension of ['.wxml', '.json']) {
      if (!fileSet.has(page + extension)) report('INCOMPLETE_PAGE', 'app.json', page + extension, 'registered page artifact');
    }
  }
  for (const field of ['themeLocation', 'sitemapLocation']) {
    if (app[field] && !fileSet.has(app[field])) report('MISSING_APP_FILE', 'app.json', app[field], field);
  }
  for (const [alias, target] of Object.entries(app.resolveAlias || {})) {
    if (alias.endsWith('/*') && typeof target === 'string' && target.endsWith('/*') && !files.some(file => file.startsWith(target.slice(0, -1)))) {
      report('UNRESOLVED_ALIAS', 'app.json', alias + ' -> ' + target, target);
    }
  }

  for (const source of firstParty.filter(file => file.endsWith('.json'))) {
    const data = JSON.parse(readFileSync(path.join(root, source), 'utf8'));
    for (const specifier of Object.values(data.usingComponents || {})) {
      if (typeof specifier !== 'string' || specifier.startsWith('plugin://')) continue;
      const base = candidatesFor(source, specifier, ['.js'], true)[0].replace(/\.js$/, '');
      if (!resolveReference(source, specifier, ['.js', '.ts'], 'UNRESOLVED_COMPONENT', true)) continue;
      if (!fileSet.has(base + '.js') && !fileSet.has(base + '.ts')) report('INCOMPLETE_COMPONENT', source, specifier, base + ' script');
      for (const extension of ['.wxml', '.json']) {
        if (!fileSet.has(base + extension)) report('INCOMPLETE_COMPONENT', source, specifier, base + extension);
      }
    }
  }

  for (const source of firstParty.filter(file => file.endsWith('.wxml'))) {
    const text = readFileSync(path.join(root, source), 'utf8');
    for (const match of text.matchAll(/<(?:import|include|wxs|image)\b[^>]*?\bsrc\s*=\s*['"]([^'"]+)['"]/gs)) {
      const specifier = match[1];
      if (/^(?:\.|\/)/.test(specifier)) {
        resolveReference(source, specifier, ['.wxml', '.wxs', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'], 'UNRESOLVED_WXML_ASSET');
      }
    }
    for (const match of text.matchAll(/<navigator\b[^>]*?\burl\s*=\s*['"]([^'"]+)['"]/gs)) {
      if (!match[1].includes('{{') && !pageSet.has(routeFor(source, match[1]))) {
        report('UNREGISTERED_NAVIGATOR', source, match[1], 'register the route in app.json');
      }
    }
  }

  for (const source of firstParty.filter(file => /\.(?:js|ts)$/.test(file))) {
    const text = readFileSync(path.join(root, source), 'utf8');
    for (const match of text.matchAll(/wx\.(?:reLaunch|redirectTo|navigateTo|switchTab)\s*\(\s*\{[^}]*?\burl\s*:\s*['"]([^'"]+)['"]/gs)) {
      if (!match[1].includes('{{') && !pageSet.has(routeFor(source, match[1]))) {
        report('UNREGISTERED_ROUTE', source, match[1], 'register the route in app.json');
      }
    }
  }

  for (const source of firstParty.filter(file => file.endsWith('.wxss'))) {
    const text = readFileSync(path.join(root, source), 'utf8');
    for (const match of text.matchAll(/@import\s+['"]([^'"]+)['"]/g)) {
      if (/^(?:\.|\/)/.test(match[1])) resolveReference(source, match[1], ['.wxss'], 'UNRESOLVED_WXSS_IMPORT');
    }
    for (const match of text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      if (/^(?:\.|\/)/.test(match[1])) {
        resolveReference(source, match[1], ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.woff', '.woff2'], 'UNRESOLVED_WXSS_ASSET');
      }
    }
  }

  assert.deepEqual(issues, []);
});
