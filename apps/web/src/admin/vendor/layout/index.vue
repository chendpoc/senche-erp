<template>
  <Layout class="layout">
    <Layout.Sider
      v-if="layoutSetting.layout === 'sidemenu'"
      v-model:collapsed="collapsed"
      :width="220"
      breakpoint="md"
      :collapsed-width="narrow ? 0 : 80"
      @breakpoint="narrow = $event"
      :trigger="null"
      collapsible
      :theme="getTheme"
      class="layout-sider"
    >
      <Logo :collapsed="collapsed" />
      <AsideMenu :collapsed="collapsed" :theme="getTheme" />
    </Layout.Sider>
    <Layout>
      <PageHeader v-model:collapsed="collapsed" :theme="getTheme">
        <template v-if="layoutSetting.layout === 'topmenu'" #left>
          <Logo :collapsed="collapsed" />
        </template>
        <template v-if="layoutSetting.layout === 'topmenu'" #menu>
          <AsideMenu :collapsed="collapsed" :theme="getTheme" />
        </template>
      </PageHeader>
      <Layout.Content class="layout-content">
        <tabs-view />
      </Layout.Content>
      <PageFooter />
    </Layout>
  </Layout>
</template>

<script lang="ts" setup>
import { ref, computed } from 'vue';
import { storeToRefs } from 'pinia';
import { Layout } from 'ant-design-vue';
import Logo from './logo/index.vue';
import { TabsView } from './tabs';
import AsideMenu from './menu/menu.vue';
import PageHeader from './header/index.vue';
import PageFooter from './footer';
import { useLayoutSettingStore } from '@/store/modules/layoutSetting';

const layoutSettingStore = useLayoutSettingStore();
const { layoutSetting } = storeToRefs(layoutSettingStore);
const collapsed = ref<boolean>(false);
const narrow = ref(false);
const getTheme = computed(() => (layoutSetting.value.navTheme === 'light' ? 'light' : 'dark'));
</script>

<style lang="less" scoped>
.layout {
  display: flex;
  height: 100vh;
  overflow: hidden;

  .ant-layout {
    overflow: hidden;
  }

  .layout-content {
    flex: none;
  }
}
@media (max-width: 767.98px) {
  .layout-sider {
    position: absolute;
    z-index: 9;
    inset: var(--app-header-height) auto 0 0;
    overflow: auto;
  }
}
</style>
