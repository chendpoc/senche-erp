import { reactive } from 'vue';
import { defineStore } from 'pinia';

export const defaultSetting = {
  navTheme: 'dark' as const,
  layout: 'sidemenu' as const,
  title: '森澈物料 ERP',
  cacheTabs: false,
};

export const useLayoutSettingStore = defineStore('layout-setting', () => {
  const layoutSetting = reactive({ ...defaultSetting });
  return { layoutSetting };
});
