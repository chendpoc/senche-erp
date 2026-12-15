<template>
  <ProConfigProvider>
    <router-view #="{ Component }">
      <component :is="Component" />
    </router-view>
  </ProConfigProvider>
</template>

<script setup lang="ts">
import ProConfigProvider from '@/components/basic/pro-config-provider/index.vue';
import { onMounted, onUnmounted } from 'vue';
import { session, type Profile } from './session';
import { request } from '../request/admin-api';

let checking = false;
async function checkSession() {
  const current = session.state.profile;
  if (document.hidden || !current || checking) return;
  checking = true;
  try {
    const next = await request<Profile>('auth/me');
    if (
      session.state.profile === current &&
      (next.userId !== current.userId ||
        next.permissions.length !== current.permissions.length ||
        next.permissions.some((code) => !session.can(code)))
    )
      location.reload();
  } catch {
    // 401 is handled by the shared request layer. Retry transient failures on the next tick.
  } finally {
    checking = false;
  }
}
let timer: number;
onMounted(() => {
  timer = window.setInterval(checkSession, 10000);
  document.addEventListener('visibilitychange', checkSession);
});
onUnmounted(() => {
  window.clearInterval(timer);
  document.removeEventListener('visibilitychange', checkSession);
});
</script>
