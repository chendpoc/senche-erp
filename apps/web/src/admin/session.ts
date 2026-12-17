import { clearRequestSession } from './request.ts';
import { computed, reactive } from 'vue';
import { request, onUnauthorized } from '../request/admin-api.ts';

export interface Profile {
  userId: string;
  deptId?: string;
  permissions: string[];
  menus: Record<string, unknown>[];
  roleIds: string[];
  clientScope: 'web' | 'miniprogram';
  user?: { id: string; name: string };
}
interface LoginData {
  roleIds?: string[];
  user: { id: string; name: string };
  permissions: string[];
  menus: Record<string, unknown>[];
}
const state = reactive({ ready: false, profile: null as Profile | null });
export const session = {
  state,
  name: computed(() => state.profile?.user?.name ?? state.profile?.userId ?? ''),
  can(permission?: string | string[]) {
    if (!permission) return true;
    const required = Array.isArray(permission) ? permission : [permission];
    return required.some((code) => state.profile?.permissions.includes(code));
  },
  async restore() {
    try {
      const profile = await request<Profile>('auth/me', { retry: false });
      if (state.profile?.userId !== profile.userId) clearRequestSession();
      state.profile = profile;
    } catch {
      this.clear();
    } finally {
      state.ready = true;
    }
  },
  async passwordLogin(input: {
    account: string;
    password: string;
    challengeId: string;
    answer: string;
  }) {
    const { account, password, challengeId, answer } = input;
    const data = await request<LoginData>('auth/password', {
      method: 'POST',
      body: { account, password, challengeId, answer },
      retry: false,
    });
    clearRequestSession();
    state.profile = {
      ...data,
      userId: data.user.id,
      roleIds: data.roleIds ?? [],
      clientScope: 'web',
    };
    state.ready = true;
  },
  async join({ account, password, code }: { account: string; password: string; code: string }) {
    const data = await request<LoginData & { roleIds: string[] }>('auth/join', {
      method: 'POST',
      body: { account, password, code },
      retry: false,
    });
    clearRequestSession();
    state.profile = { ...data, userId: data.user.id, clientScope: 'web' };
    state.ready = true;
  },
  async exchange(code: string) {
    const data = await request<LoginData>('auth/exchange', {
      method: 'POST',
      body: { code },
      retry: false,
    });
    clearRequestSession();
    state.profile = {
      ...data,
      userId: data.user.id,
      roleIds: data.roleIds ?? [],
      clientScope: 'web',
    };
    state.ready = true;
  },
  async captcha() {
    return request<{ challengeId: string; image: string }>('auth/captcha', {
      method: 'POST',
      body: {},
      retry: false,
    });
  },
  async logout() {
    try {
      await request('auth/logout', { method: 'POST', body: {}, retry: false });
    } finally {
      this.clear();
    }
  },
  clear() {
    clearRequestSession();
    state.profile = null;
  },
};
onUnauthorized(() => {
  session.clear();
});
