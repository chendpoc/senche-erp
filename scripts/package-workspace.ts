import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const compiler = createRequire(new URL('../tools/package.json', import.meta.url))('typescript') as typeof import('../tools/node_modules/typescript/lib/typescript.js');
const packageNames = ['constants', 'utils'] as const;
const workspaceManifests = [...packageNames, 'database'] as const;
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');

export function copyWorkspaceManifests(root: string, installer: string) {
  for (const name of workspaceManifests) {
    const path = join('packages', name, 'package.json');
    cpSync(join(root, path), join(installer, path));
  }
}

export function packageWorkspaceModules(root: string, modulesDir: string) {
  for (const name of packageNames) {
    const source = join(root, 'packages', name);
    const manifest = readJson(join(source, 'package.json'));
    const destination = join(modulesDir, manifest.name);
    rmSync(destination, { force: true, recursive: true });
    mkdirSync(join(destination, 'src'), { recursive: true });
    for (const file of readdirSync(join(source, 'src'))) {
      if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
      const js = compiler.transpileModule(readFileSync(join(source, 'src', file), 'utf8'), {
        compilerOptions: {
          target: compiler.ScriptTarget.ES2022,
          module: compiler.ModuleKind.CommonJS,
          rewriteRelativeImportExtensions: true,
          esModuleInterop: true,
        },
      }).outputText;
      writeFileSync(join(destination, 'src', file.replace(/\.ts$/, '.js')), js);
    }
    const exports = JSON.parse(JSON.stringify(manifest.exports).replaceAll('.ts"', '.js"'));
    writeJson(join(destination, 'package.json'), {
      name: manifest.name,
      version: manifest.version,
      type: 'commonjs',
      exports,
      dependencies: manifest.dependencies,
    });
  }
}

// Local file dependencies keep npm reinstallable from the uploaded function alone.
export function packageFunctionWorkspace(root: string, output: string) {
  const vendor = join(output, 'vendor');
  const manifest = readJson(join(output, 'package.json'));
  const lock = readJson(join(output, 'package-lock.json'));
  delete manifest.devDependencies;
  delete lock.packages[''].devDependencies;
  const sourceExports: Record<string, string> = manifest.exports;
  manifest.exports = Object.fromEntries(Object.entries(sourceExports).map(([key, source]) => {
    const target = source.replace(/\.ts$/, '.js');
    const deployed = target.replace(/^\.\/workflow\//, './cloudfunctions/sencheWarehouse/workflow/');
    return [key, deployed];
  }));
  packageWorkspaceModules(root, vendor);
  const databaseSource = join(root, 'packages', 'database');
  const databaseManifest = readJson(join(databaseSource, 'package.json'));
  const databaseDestination = join(vendor, databaseManifest.name);
  rmSync(databaseDestination, { force: true, recursive: true });
  cpSync(join(output, 'postgres'), join(databaseDestination, 'src'), { recursive: true });
  writeJson(join(databaseDestination, 'package.json'), {
    name: databaseManifest.name,
    version: databaseManifest.version,
    type: 'module',
    exports: JSON.parse(JSON.stringify(databaseManifest.exports).replaceAll('.ts"', '.js"')),
    dependencies: databaseManifest.dependencies,
  });
  for (const name of workspaceManifests) {
    const id = '@senche/' + name;
    const path = 'vendor/' + id;
    const target = join(output, 'node_modules', id);
    rmSync(target, { recursive: true, force: true });
    cpSync(join(output, path), target, { recursive: true });
    manifest.dependencies[id] = 'file:' + path;
    lock.packages[''].dependencies[id] = 'file:' + path;
    lock.packages['node_modules/' + id] = { resolved: path, link: true };
    const packaged = readJson(join(output, path, 'package.json'));
    lock.packages[path] = { name: id, version: packaged.version, dependencies: packaged.dependencies };
  }
  writeJson(join(output, 'package.json'), manifest);
  writeJson(join(output, 'package-lock.json'), lock);
}
