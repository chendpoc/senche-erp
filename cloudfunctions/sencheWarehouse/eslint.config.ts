import base from '../../tools/quality/eslint.config.ts';

const nodeGlobals = Object.fromEntries([
  'process', 'Buffer', 'URL', 'URLSearchParams', 'setImmediate', 'clearImmediate',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'structuredClone',
  'fetch', 'AbortController', 'TextEncoder', 'TextDecoder', 'console',
].map(name => [name, 'readonly']));

export default [
  ...base,
  {
    files: ['**/*.{js,ts}'],
    languageOptions: { globals: nodeGlobals },
  },
];
