import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const compiler = createRequire(new URL('../tools/package.json', import.meta.url))('typescript') as typeof import('../tools/node_modules/typescript');
const root = new URL('../', import.meta.url);
// Explicit entries keep server modules and local credentials outside the client bundle.
const entries = {
  'utils/calendar': 'packages/utils/src/calendar.ts',
  'utils/sample-view': 'packages/utils/src/sample-view.ts',
  'request/index': 'packages/request/src/index.ts',
  'behaviors/page': 'apps/miniprogram/behaviors/page.ts',
  'mini-request/cloud': 'apps/miniprogram/request/cloud.ts',
} as const;

export function syncMiniPackages(check: boolean) {
  for (const [entry, sourcePath] of Object.entries(entries)) {
    const [name, moduleName] = entry.split('/');
    const source = readFileSync(new URL(sourcePath, root), 'utf8');
    const output = new URL('apps/miniprogram/miniprogram_npm/@senche/' + name + '/', root);
    const compilerOptions = { target: compiler.ScriptTarget.ES2020, module: compiler.ModuleKind.CommonJS };
    const artifacts = {
      '.js': compiler.transpileModule(source, { compilerOptions }).outputText,
      '.d.ts': compiler.transpileDeclaration(source, { compilerOptions }).outputText,
    };
    if (!check) mkdirSync(output, { recursive: true });
    for (const [suffix, text] of Object.entries(artifacts)) {
      const target = new URL(moduleName + suffix, output);
      if (check) {
        if (readFileSync(target, 'utf8') !== text) throw new Error('Regenerate ' + target.pathname + ' with pnpm build:mini-packages');
      } else {
        writeFileSync(target, text);
      }
    }
  }
}

if (import.meta.main) syncMiniPackages(process.argv.includes('--check'));
