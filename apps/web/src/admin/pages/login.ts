import { defineComponent, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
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
    async function submit() {
      if (busy.value) return;
      busy.value = true;
      error.value = '';
      try {
        if (mode.value === 'password') await session.passwordLogin(form);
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
    return { mode, busy, error, captchaImage, form, submit, captcha };
  },
  template: `
    <main class="login-shell">
      <section class="login-intro">
        <span class="login-kicker">SENCHE / MATERIAL ERP</span>
        <h1>让每一件样品，<br />都有清晰的去向。</h1>
        <p>资料、货位、状态、标签与操作记录，统一在一套样品台账中。</p>
        <div class="login-facts"><span>样品主档</span><span>双端同源</span><span>权限隔离</span></div>
      </section>
      <section class="login-panel">
        <div class="login-panel-heading"><span>管理后台</span><h2>欢迎回来</h2></div>
        <a-tabs v-model:active-key="mode" centered>
          <a-tab-pane key="password" tab="账号密码登录" />
          <a-tab-pane key="code" tab="小程序授权码" />
        </a-tabs>
        <a-alert v-if="error" type="error" :message="error" show-icon class="login-error" />
        <form v-if="mode === 'password'" @submit.prevent="submit">
          <label>账号或手机号<input v-model.trim="form.account" required autocomplete="username" placeholder="请输入账号或手机号" /></label>
          <label>密码<input v-model="form.password" required type="password" autocomplete="current-password" placeholder="请输入密码" /></label>
          <div class="captcha-row">
            <label>验证码<input v-model.trim="form.answer" required maxlength="6" autocomplete="off" placeholder="6 位数字" /></label>
            <button type="button" class="captcha-button" @click="captcha"><img v-if="captchaImage" :src="captchaImage" alt="图形验证码" /><span v-else>获取验证码</span></button>
          </div>
        </form>
        <form v-else @submit.prevent="submit">
          <label>一次性授权码<input v-model.trim="form.code" required maxlength="64" type="password" autocomplete="one-time-code" placeholder="在小程序中领取，60 秒内有效" /></label>
        </form>
        <a-button type="primary" size="large" block :loading="busy" @click="submit">进入样品台账</a-button>
        <p class="login-note">会话通过同源安全 Cookie 保存，权限变更后旧会话会立即失效。</p>
      </section>
    </main>`,
});
