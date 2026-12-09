import type { Linter } from 'eslint';
import tseslint from 'typescript-eslint';

const readOnly = (...names: string[]) => Object.fromEntries(names.map((name) => [name, 'readonly' as const]));
const wechat = readOnly('App', 'Page', 'Component', 'Behavior', 'getApp', 'getCurrentPages', 'wx');
const common = readOnly('console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'SencheX6');
const node = readOnly(...Object.keys(common), 'process', 'Buffer', 'URL', 'URLSearchParams',
  'setImmediate', 'clearImmediate', 'structuredClone', 'fetch', 'AbortController', 'TextEncoder', 'TextDecoder');

export default [
  {
    files: ['**/*.{js,cjs,mjs,ts,tsx,cts,mts}'],
    linterOptions: { noInlineConfig: true },
    languageOptions: { sourceType: 'commonjs', globals: common },
    rules: {
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-constant-binary-expression': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      'no-restricted-imports': ['error', {
        paths: ['big.js', 'dayjs', 'es-toolkit'].map(name => ({ name, message: 'Use @senche/utils for shared primitives.' })),
        patterns: [{ group: ['big.js/*', 'dayjs/*', 'es-toolkit/*'], message: 'Use @senche/utils for shared primitives.' }],
      }],
    },
  },
  {
    files: ['app.{js,ts}', '{pages,components,behaviors,config,services,utils}/**/*.{js,ts}'],
    languageOptions: { globals: wechat },
  },
  {
    files: ['{cloudfunctions,scripts,tests,tools}/**/*.{js,cjs,mjs,ts,tsx,cts,mts}'],
    languageOptions: { globals: node },
  },
  {
    files: ['**/*.{mjs,mts}'],
    languageOptions: { sourceType: 'module' },
  },
  {
    files: ['packages/utils/**/*.{js,ts}'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    files: ['**/*.{ts,tsx,cts,mts}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': 'off',
      'no-dupe-keys': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
] satisfies Linter.Config[];
