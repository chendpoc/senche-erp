import { defineComponent, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { LockOutlined, SafetyOutlined, UserOutlined } from '@ant-design/icons-vue';
import { session } from '../session.ts';

export default defineComponent({
  setup() {
    const router = useRouter(),
      route = useRoute();
    const mode = ref('password'),
      busy = ref(false),
      error = ref(''),
      captchaImage = ref('');
    const form = reactive({ account: '', password: '', challengeId: '', answer: '', code: '' });
    async function captcha() {
      try {
        const data = await session.captcha();
        form.challengeId = data.challengeId;
        captchaImage.value = data.image;
        form.answer = '';
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '验证码加载失败';
      }
    }
    onMounted(captcha);
    async function submit() {
      if (busy.value) return;
      busy.value = true;
      error.value = '';
      try {
        if (mode.value === 'password') await session.passwordLogin(form);
        else if (mode.value === 'join') await session.join(form);
        else await session.exchange(form.code);
        const target = typeof route.query.redirect === 'string' ? route.query.redirect : '/samples';
        await router.replace(target);
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '登录失败';
        if (mode.value === 'password') await captcha();
      } finally {
        busy.value = false;
      }
    }
    return {
      mode,
      busy,
      error,
      captchaImage,
      form,
      submit,
      captcha,
      LockOutlined,
      SafetyOutlined,
      UserOutlined,
    };
  },
  template: `
    <main class="login-shell">
      <a-card class="login-panel">
        <div class="login-panel-heading"><span>管理后台</span><h2>欢迎回来</h2></div>
        <a-tabs v-model:active-key="mode" centered @change="form.code='';form.password='';error=''">
          <a-tab-pane key="join" tab="使用邀请码加入" />
          <a-tab-pane key="password" tab="账号密码登录" />
          <a-tab-pane key="code" tab="小程序授权码" />
        </a-tabs>
        <a-alert v-if="error" type="error" :message="error" show-icon class="login-error" />
        <a-form layout="vertical" @submit="submit">
          <template v-if="mode === 'password'">
            <a-form-item label="账号或手机号" required>
              <a-input v-model:value="form.account" size="large" autocomplete="username" placeholder="请输入账号或手机号"><template #prefix><UserOutlined /></template></a-input>
            </a-form-item>
            <a-form-item label="密码" required>
              <a-input-password v-model:value="form.password" size="large" autocomplete="current-password" placeholder="请输入密码"><template #prefix><LockOutlined /></template></a-input-password>
            </a-form-item>
            <a-form-item label="验证码" required>
              <div class="captcha-row">
                <a-input v-model:value="form.answer" size="large" maxlength="6" autocomplete="off" placeholder="6 位数字"><template #prefix><SafetyOutlined /></template></a-input>
                <a-button html-type="button" class="captcha-button" @click="captcha"><img v-if="captchaImage" :src="captchaImage" alt="图形验证码" /><span v-else>获取验证码</span></a-button>
              </div>
            </a-form-item>
          </template>
          <template v-else-if="mode === 'join'">
            <a-form-item label="邀请码" required><a-input v-model:value="form.code" size="large" autocomplete="one-time-code" placeholder="输入 12 位邀请码"/></a-form-item>
            <a-form-item label="账号" required><a-input v-model:value="form.account" size="large" autocomplete="username" placeholder="字母开头，3–64 位字母、数字或 _ . -"/></a-form-item>
            <a-form-item label="初始密码" required><a-input-password v-model:value="form.password" size="large" autocomplete="new-password" placeholder="10–128 位密码"/></a-form-item>
          </template>
          <template v-else>
            <a-form-item label="一次性授权码" required>
              <a-input-password v-model:value="form.code" size="large" maxlength="64" autocomplete="one-time-code" placeholder="在小程序中领取，60 秒内有效"><template #prefix><SafetyOutlined /></template></a-input-password>
            </a-form-item>
          </template>
          <a-button type="primary" size="large" block :loading="busy" html-type="submit">{{ mode==='join' ? '加入并登录' : '进入样品台账' }}</a-button>
        </a-form>
        <p class="login-note">会话通过同源安全 Cookie 保存，权限变更后旧会话会立即失效。</p>
      </a-card>
    </main>`,
});
