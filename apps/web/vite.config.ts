import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import vueJsx from '@vitejs/plugin-vue-jsx';
import Unocss from 'unocss/vite';
import { AntDesignVueResolver } from 'unplugin-vue-components/resolvers';
import Components from 'unplugin-vue-components/vite';
import { defineConfig, loadEnv } from 'vite';

const webRoot = fileURLToPath(new URL('.', import.meta.url));
const sourceRoot = fileURLToPath(new URL('./src/', import.meta.url));
const defaultApiTarget =
  'https://senche-warehouse-preview-362204-5-1258390258.sh.run.tcloudbase.com';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, webRoot, '');
  const apiTarget = env.VITE_API_PROXY_TARGET || defaultApiTarget;
  const proxy = {
    target: apiTarget,
    changeOrigin: true,
    headers: { origin: apiTarget, referer: apiTarget + '/mini/' },
    configure(server) {
      server.on('proxyRes', (response) => {
        const cookies = response.headers['set-cookie'];
        if (cookies)
          response.headers['set-cookie'] = cookies.map((cookie) =>
            cookie.replace(/; Secure/gi, ''),
          );
      });
    },
  };
  return {
    root: sourceRoot,
    base: '/mini/',
    resolve: {
      alias: [
        { find: /^vue$/, replacement: 'vue/dist/vue.esm-bundler.js' },
        ...[
          'components',
          'constants',
          'enums',
          'hooks',
          'layout',
          'locales',
          'styles',
          'utils',
        ].map((name) => ({
          find: new RegExp('^@/' + name + '(?=/|$)'),
          replacement: fileURLToPath(new URL('./src/admin/vendor/' + name + '/', import.meta.url)),
        })),
        { find: '~@', replacement: fileURLToPath(new URL('./src/admin/', import.meta.url)) },
        { find: '@', replacement: fileURLToPath(new URL('./src/admin/', import.meta.url)) },
      ],
    },
    plugins: [
      vue(),
      vueJsx(),
      Unocss({ configFile: fileURLToPath(new URL('./unocss.config.ts', import.meta.url)) }),
      Components({
        dts: fileURLToPath(
          new URL('./src/admin/vendor/types/admin-components.d.ts', import.meta.url),
        ),
        resolvers: [AntDesignVueResolver({ importStyle: false, exclude: ['Button'] })],
      }),
    ],
    css: { preprocessorOptions: { less: { javascriptEnabled: true } } },
    server: { host: '127.0.0.1', port: 4173, proxy: { '/api': proxy } },
    preview: { host: '127.0.0.1', port: 4173, proxy: { '/api': proxy } },
    build: {
      outDir: fileURLToPath(new URL('./dist/', import.meta.url)),
      emptyOutDir: true,
      target: 'chrome108',
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        input: fileURLToPath(new URL('./src/index.html', import.meta.url)),
        output: {
          entryFileNames: 'admin.js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
});
