import { defineComponent } from 'vue';
import { session } from '../session.ts';

export default defineComponent({
  setup() {
    async function logout() {
      await session.logout();
      location.replace('#/login');
    }
    return { logout };
  },
  template:
    '<a-result status="403" title="暂无访问权限" sub-title="请联系管理员分配角色或使用其他账号。"><template #extra><a-button @click="logout">退出登录</a-button></template></a-result>',
});
