<script setup lang="ts">
import { configProviderProps } from 'ant-design-vue/es/config-provider/context';
import { ConfigProvider } from 'ant-design-vue';
import { useLocale } from '@/locales/useLocale';

defineOptions({ name: 'ProConfigProvider' });
defineProps(configProviderProps());
const { getAntdLocale } = useLocale();
</script>

<template>
  <ConfigProvider v-bind="$props" :locale="getAntdLocale">
    <slot />
  </ConfigProvider>
</template>
