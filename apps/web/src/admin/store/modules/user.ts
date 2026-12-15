import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import type { RouteRecordRaw } from 'vue-router';
import { store } from '@/store';
import { session } from '@/session';
import { generateDynamicRoutes } from '@/router/helper/routeHelper';
import { resetRouter } from '@/router/reset';
import { getRouter } from '@/router/navigation';
import { useTabsViewStore } from './tabsView';

export const useUserStore = defineStore('user', () => {
  const menus = ref<RouteRecordRaw[]>([]);
  const token = computed(() => (session.state.profile ? 'cookie-session' : ''));
  const perms = computed(() => session.state.profile?.permissions ?? []);
  const userInfo = computed(() => ({
    id: session.state.profile?.userId,
    username: session.name.value,
    name: session.name.value,
    avatar: '',
  }));

  const clearLoginStatus = () => {
    session.clear();
    menus.value = [];
    resetRouter();
  };

  const afterLogin = async () => {
    if (!session.state.ready) await session.restore();
    if (!session.state.profile) throw new Error('登录状态已失效');
    menus.value = generateDynamicRoutes([]);
    useTabsViewStore(store).addTabs(getRouter().currentRoute.value);
  };

  watch(
    () => session.state.profile,
    (profile) => {
      if (!profile && getRouter().hasRoute('NoAccess')) {
        menus.value = [];
        resetRouter();
        void getRouter().replace({ name: 'Login' });
      }
    },
  );

  const logout = async () => {
    try {
      await session.logout();
    } finally {
      clearLoginStatus();
    }
  };

  return {
    token,
    perms,
    menus,
    userInfo,
    afterLogin,
    logout,
    clearLoginStatus,
    fetchPermsAndMenus: afterLogin,
    can: session.can,
  };
});

export function useUserStoreWithOut() {
  return useUserStore(store);
}
