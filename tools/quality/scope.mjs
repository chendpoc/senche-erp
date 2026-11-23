import { posix as path } from 'node:path';
import { RecursiveVisitor, visitAll } from 'angular-html-parser';
import { parseTemplate } from './wxml.mjs';

const external = /(?:^|\/)(?:miniprogram_npm|node_modules|vendor|dist|build|coverage)\//;
const localComponent = /^(?:\/|\.\/|\.\.\/)/;
const script = /\.(?:[cm]?js|[cm]?ts)$/;

export const isQualitySource = (file) => file.endsWith('.wxml') || script.test(file);

function resolve(from, target) {
  return path.normalize(target.startsWith('/') ? target.slice(1) : path.join(path.dirname(from), target));
}

function imports(wxml) {
  const references = [];
  class ImportVisitor extends RecursiveVisitor {
    visitElement(element, context) {
      if (element.name === 'wxs') return;
      if (element.name === 'import' || element.name === 'include') {
        const src = element.attrs.find((attr) => attr.name === 'src')?.value;
        if (!src || src.includes('{{')) throw new Error('import/include 需要静态 src');
        references.push(src);
      }
      super.visitElement(element, context);
    }
  }
  visitAll(new ImportVisitor(), parseTemplate(wxml));
  return references;
}

function reachableTemplates(files, read, ownUnregisteredTemplates) {
  const inventory = new Set(files);
  const app = JSON.parse(read('app.json'));
  const templates = new Set();
  const pending = new Set(ownUnregisteredTemplates);
  const add = (base) => pending.add(base + '.wxml');
  const addComponents = (from, config) => {
    for (const component of Object.values(config.usingComponents ?? {})) {
      if (localComponent.test(component)) add(resolve(from, component));
    }
    for (const generic of Object.values(config.componentGenerics ?? {})) {
      if (generic && typeof generic.default === 'string' && localComponent.test(generic.default)) {
        add(resolve(from, generic.default));
      }
    }
  };
  addComponents('app.json', app);
  for (const page of app.pages ?? []) add(page);
  for (const pack of app.subpackages ?? app.subPackages ?? []) {
    for (const page of pack.pages) add(path.join(pack.root, page));
  }
  for (const template of pending) {
    if (external.test(template)) continue;
    if (!inventory.has(template)) throw new Error(`入口引用的 WXML 未纳入检查树: ${template}`);
    templates.add(template);
    const json = template.replace(/\.wxml$/, '.json');
    if (inventory.has(json)) addComponents(json, JSON.parse(read(json)));
    for (const src of imports(read(template))) pending.add(resolve(template, src));
  }

  return templates;
}

export function bootstrapScope(files, read) {
  const legacyRoot = (file) => {
    const [root, directory, ...rest] = file.split('/');
    if (root === 'demos') return root;
    if ((root === 'pages' || root === 'components') && rest.length) return `${root}/${directory}`;
    return null;
  };
  const ownedRoots = new Set([...reachableTemplates(files, read, [])].map(legacyRoot));
  const mirrorDirectories = new Set();
  for (const file of files) {
    if (!file.endsWith('.wxml')) continue;
    const directory = legacyRoot(file);
    if (directory && !ownedRoots.has(directory)) mirrorDirectories.add(directory);
  }
  return { ownUnregisteredTemplates: [], mirrorDirectories: [...mirrorDirectories] };
}

export function sources(files, read, { ownUnregisteredTemplates, mirrorDirectories }) {
  const templates = reachableTemplates(files, read, ownUnregisteredTemplates);
  const isMirror = (file) => mirrorDirectories.some((dir) => file.startsWith(dir + '/'));
  const ownStems = new Set([...templates].map((file) => file.slice(0, -'.wxml'.length)));
  const scripts = [];
  for (const file of files) {
    if (external.test(file)) continue;
    if (file.endsWith('.wxml') && !templates.has(file) && !isMirror(file)) {
      throw new Error(`WXML 未分类: ${file}。请注册入口或登记自有独立模板。`);
    }
    if (!script.test(file)) continue;
    if (!isMirror(file) || ownStems.has(file.replace(/\.[^.]+$/, ''))) scripts.push(file);
  }
  return { templates: [...templates].sort(), scripts: scripts.sort() };
}
