import { defineComponent, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { LockOutlined, SafetyOutlined, UserOutlined } from '@ant-design/icons-vue';
import { session } from '../session.ts';

export default defineComponent({
  setup() {
    const router = useRouter(),
      route = useRoute();
    const busy = ref(false),
      error = ref(''),
      captchaImage = ref('');
    const form = reactive({ account: '', password: '', challengeId: '', answer: '' });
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
        await session.passwordLogin(form);
        const target = typeof route.query.redirect === 'string' ? route.query.redirect : '/samples';
        await router.replace(target);
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '登录失败';
        await captcha();
      } finally {
        busy.value = false;
      }
    }
    return {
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
        <div class="login-panel-heading"><span>管理后台</span><h2>账号密码登录</h2></div>
        <a-alert v-if="error" type="error" :message="error" show-icon class="login-error" />
        <a-form layout="vertical" @submit="submit">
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
          <a-button type="primary" size="large" block :loading="busy" html-type="submit">登录</a-button>
        </a-form>
      </a-card>
    </main>`,
});
