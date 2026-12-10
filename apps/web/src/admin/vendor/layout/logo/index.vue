<template>
  <div class="logo">
    <a-avatar shape="square" :size="32">S</a-avatar>
    <h2 v-show="!collapsed" class="title">森澈物料 ERP</h2>
  </div>
</template>

<script setup lang="ts">
defineProps({ collapsed: Boolean });
</script>

<style lang="less" scoped>
.logo {
  display: flex;
  align-items: center;
  height: 64px;
  padding-left: 24px;
  overflow: hidden;
  white-space: nowrap;

  .title {
    margin: 0 0 0 12px;
    color: rgba(255, 255, 255, 0.85);
    font-size: 16px;
    font-weight: 600;
  }
}
</style>
