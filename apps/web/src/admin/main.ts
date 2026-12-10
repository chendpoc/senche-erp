import './polyfill';
import '../admin.css';
import { createApp } from 'vue';
import App from './App.vue';
import { setupRouter } from './router';
import { setupIcons } from '@/components/basic/icon';
import { setupStore } from '@/store';
import { setupI18n } from '@/locales';
import { setupAntd, setupAssets, setupGlobalMethods } from '@/plugins';

const app = createApp(App);

setupIcons();
setupAntd(app);
setupAssets();
setupGlobalMethods(app);
setupStore(app);
await setupI18n(app);
await setupRouter(app);
app.mount('#app');
