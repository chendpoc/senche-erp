<template>
  <Layout.Header class="layout-header">
    <div class="header-left">
      <Space :size="20">
        <button
          type="button"
          class="menu-fold"
          :aria-label="collapsed ? '展开侧栏' : '收起侧栏'"
          :aria-expanded="!collapsed"
          @click="emit('update:collapsed', !collapsed)"
        >
          <component :is="collapsed ? MenuUnfoldOutlined : MenuFoldOutlined" />
        </button>
        <LayoutBreadcrumb />
      </Space>
    </div>
    <div class="header-account-container">
      <Dropdown v-model:open="accountOpen" placement="bottomRight" :trigger="['click']">
        <button
          ref="accountTrigger"
          type="button"
          class="header-account"
          aria-haspopup="menu"
          :aria-label="'账号菜单，' + userInfo.name"
          :aria-expanded="accountOpen"
        >
          <Avatar :alt="userInfo.username"><UserOutlined /></Avatar>
          <span class="account-name">{{ userInfo.name }}</span>
        </button>
        <template #overlay>
          <Menu @keydown.esc="closeAccount">
            <Menu.Item key="logout"
              ><button type="button" @click="doLogout">
                <PoweroffOutlined /> 退出登录
              </button></Menu.Item
            >
          </Menu>
        </template>
      </Dropdown>
    </div>
  </Layout.Header>
</template>

<script lang="ts" setup>
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PoweroffOutlined,
  UserOutlined,
} from '@ant-design/icons-vue';
import { Avatar, Dropdown, Layout, Menu, Modal, Space } from 'ant-design-vue';
import { LayoutBreadcrumb } from './components/';
import { useUserStore } from '@/store/modules/user';
import { useKeepAliveStore } from '@/store/modules/keepAlive';
import { LOGIN_NAME } from '@/router/constant';

defineProps({ collapsed: Boolean });
const emit = defineEmits(['update:collapsed']);
const userStore = useUserStore();
const keepAliveStore = useKeepAliveStore();
const router = useRouter();
const route = useRoute();
const userInfo = computed(() => userStore.userInfo);

const accountOpen = ref(false);
const accountTrigger = ref<HTMLButtonElement>();
const closeAccount = () => {
  accountOpen.value = false;
  accountTrigger.value?.focus();
};

const doLogout = () => {
  closeAccount();
  Modal.confirm({
    title: '确定退出登录吗？',
    centered: true,
    onOk: async () => {
      await userStore.logout();
      keepAliveStore.clear();
      await router.replace({ name: LOGIN_NAME, query: { redirect: route.fullPath } });
    },
  });
};
</script>

<style lang="less" scoped>
.layout-header {
  position: sticky;
  z-index: 10;
  top: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: var(--app-header-height);
  padding: 0 20px;
  background: #fff;
}

.header-account-container {
  flex: 0 0 auto;
  margin-left: auto;
  line-height: normal;
}

button {
  background: transparent;
  color: inherit;
  border: 0;
  padding: 4px;
  cursor: pointer;
}
</style>
