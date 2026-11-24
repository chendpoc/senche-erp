import { posix as path } from 'node:path';
import { RecursiveVisitor, visitAll } from 'angular-html-parser';
import { parseTemplate } from './wxml.mts';

type TemplateElement = Extract<ReturnType<typeof parseTemplate>[number], { kind: 'element' }>;

export type ReadSource = (file: string) => string;
export type Scope = {
  ownUnregisteredTemplates: string[];
  mirrorDirectories: string[];
};

type ComponentConfig = {
  usingComponents?: Record<string, string>;
  componentGenerics?: Record<string, boolean | { default?: string } | null>;
};

type AppConfig = ComponentConfig & {
  pages?: string[];
  subpackages?: { root: string; pages: string[] }[];
  subPackages?: { root: string; pages: string[] }[];
};

const external = /(?:^|\/)(?:miniprogram_npm|node_modules|vendor|dist|build|coverage)\//;
const localComponent = /^(?:\/|\.\/|\.\.\/)/;
const script = /\.(?:[cm]?js|[cm]?ts)$/;
const javaScript = /\.(?:[cm]?js|jsx)$/;
// Cloud functions deploy as plain CommonJS to the WeChat CloudBase runtime with no build step
// (`main` points at `index.js` in cloudfunctions/sencheWarehouse/package.json), so the TypeScript
// rule cannot apply there; they stay JavaScript and keep the existing lint until that migration.
const cloudFunction = /^cloudfunctions\//;

export const isQualitySource = (file: string) => file.endsWith('.wxml') || script.test(file) || javaScript.test(file);
const inMirror = (file: string, mirrors: string[]) => mirrors.some((dir) => file.startsWith(dir + '/'));

export function addedJavaScript(
  files: Set<string>, baseFiles: Set<string>, current: ReturnType<typeof sources>, previousScope: Scope,
) {
  const checkedScripts = new Set(current.scripts);
  const checkedTemplates = new Set(current.templates);
  return [...files].filter((file) => javaScript.test(file) && !baseFiles.has(file) && !external.test(file) &&
    !cloudFunction.test(file) &&
    (checkedScripts.has(file) || checkedTemplates.has(file.replace(/\.[^.]+$/, '.wxml')) ||
      !inMirror(file, previousScope.mirrorDirectories))).sort();
}

function resolve(from: string, target: string) {
  return path.normalize(target.startsWith('/') ? target.slice(1) : path.join(path.dirname(from), target));
}

function imports(wxml: string) {
  const references: string[] = [];
  class ImportVisitor extends RecursiveVisitor {
    visitElement(element: TemplateElement, context: unknown) {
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

function reachableTemplates(files: Iterable<string>, read: ReadSource, ownUnregisteredTemplates: string[]) {
  const inventory = new Set(files);
  const app = JSON.parse(read('app.json')) as AppConfig;
  const templates = new Set<string>();
  const pending = new Set(ownUnregisteredTemplates);
  const add = (base: string) => pending.add(base + '.wxml');
  const addComponents = (from: string, config: ComponentConfig) => {
    for (const component of Object.values(config.usingComponents ?? {})) {
      if (localComponent.test(component)) add(resolve(from, component));
    }
    for (const generic of Object.values(config.componentGenerics ?? {})) {
      if (generic && typeof generic === 'object' && typeof generic.default === 'string' && localComponent.test(generic.default)) {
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
    if (inventory.has(json)) addComponents(json, JSON.parse(read(json)) as ComponentConfig);
    for (const src of imports(read(template))) pending.add(resolve(template, src));
  }

  return templates;
}

export function bootstrapScope(files: Set<string>, read: ReadSource): Scope {
  const legacyRoot = (file: string) => {
    const [root, directory, ...rest] = file.split('/');
    if (root === 'demos') return root;
    if ((root === 'pages' || root === 'components') && rest.length) return `${root}/${directory}`;
    return null;
  };
  const ownedRoots = new Set([...reachableTemplates(files, read, [])].map(legacyRoot));
  const mirrorDirectories = new Set<string>();
  for (const file of files) {
    if (!file.endsWith('.wxml')) continue;
    const directory = legacyRoot(file);
    if (directory && !ownedRoots.has(directory)) mirrorDirectories.add(directory);
  }
  return { ownUnregisteredTemplates: [], mirrorDirectories: [...mirrorDirectories] };
}

export function sources(files: Iterable<string>, read: ReadSource, { ownUnregisteredTemplates, mirrorDirectories }: Scope) {
  const templates = reachableTemplates(files, read, ownUnregisteredTemplates);
  const isMirror = (file: string) => inMirror(file, mirrorDirectories);
  const ownStems = new Set([...templates].map((file) => file.slice(0, -'.wxml'.length)));
  const scripts: string[] = [];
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
