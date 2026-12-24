import compiler from 'typescript';

// Explicit entries keep server modules and local credentials outside the client bundle.
const entries = {
  'utils/dossier': 'packages/utils/src/dossier.ts',
  'constants/dossier': 'packages/constants/src/dossier.ts',
  'utils/workflow-stage': 'packages/utils/src/workflow-stage.ts',
  'utils/sample-information': 'packages/utils/src/sample-information.ts',
  'utils/form-schema': 'packages/utils/src/form-schema.ts',
  'constants/error-codes': 'packages/constants/src/error-codes.ts',
  'constants/http': 'packages/constants/src/http.ts',
  'constants/permissions': 'packages/constants/src/permissions.ts',
  'constants/actions': 'packages/constants/src/actions.ts',
  'constants/sample-status': 'packages/constants/src/sample-status.ts',
  'constants/upload': 'packages/constants/src/upload.ts',
  'utils/calendar': 'packages/utils/src/calendar.ts',
  'utils/sample-view': 'packages/utils/src/sample-view.ts',
  'request/index': 'packages/request/src/index.ts',
  'behaviors/page': 'apps/miniprogram/behaviors/page.ts',
  'mini-request/cloud': 'apps/miniprogram/request/cloud.ts',
} as const;

export function miniArtifacts(read: (file: string) => string) {
  const files = new Map<string, string>();
  const compilerOptions = {
    target: compiler.ScriptTarget.ES2020, module: compiler.ModuleKind.CommonJS, rewriteRelativeImportExtensions: true,
  };
  const aliases: Record<string, string> = {
    '@senche/constants/error-codes': '../constants/error-codes',
    '@senche/constants/http': '../constants/http',
    '@senche/constants/permissions': '../constants/permissions',
    '@senche/constants/actions': '../constants/actions',
    '@senche/constants/sample-status': '../constants/sample-status',
    '@senche/request': '../request/index',
  };
  for (const [entry, path] of Object.entries(entries)) {
    const source = Object.entries(aliases).reduce((text, [name, target]) =>
      text.replaceAll(`'${name}'`, `'${target}'`), read(path));
    const output = 'apps/miniprogram/miniprogram_npm/@senche/' + entry;
    files.set(output + '.js', compiler.transpileModule(source, { compilerOptions }).outputText);
    files.set(output + '.d.ts', compiler.transpileDeclaration(source, { compilerOptions }).outputText);
  }
  return files;
}
