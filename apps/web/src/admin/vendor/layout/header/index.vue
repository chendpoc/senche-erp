<template>
  <Layout.Header class="layout-header">
    <div class="header-left">
      <Space :size="20">
        <span class="menu-fold cursor-pointer" @click="emit('update:collapsed', !collapsed)">
          <component :is="collapsed ? MenuUnfoldOutlined : MenuFoldOutlined" />
        </span>
        <LayoutBreadcrumb />
      </Space>
    </div>
    <Dropdown placement="bottomRight">
      <Space class="header-account">
        <Avatar :alt="userInfo.username"><UserOutlined /></Avatar>
        <span>{{ userInfo.name }}</span>
      </Space>
      <template #overlay>
        <Menu>
          <Menu.Item key="logout" @click="doLogout"> <PoweroffOutlined /> 退出登录 </Menu.Item>
        </Menu>
      </template>
    </Dropdown>
  </Layout.Header>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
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

const doLogout = () => {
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

.header-account {
  cursor: pointer;
}
</style>
