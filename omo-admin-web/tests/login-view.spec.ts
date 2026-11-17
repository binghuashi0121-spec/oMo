import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminUser } from '../src/types/domain';
import LoginView from '../src/views/LoginView.vue';

const state = vi.hoisted(() => ({
  mockMode: true,
  route: { query: {} as Record<string, string> },
  router: { replace: vi.fn() },
  auth: {
    user: null as AdminUser | null,
    login: vi.fn(),
    logout: vi.fn(),
    changePassword: vi.fn(),
  },
  message: { warning: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

vi.mock('@/api', () => ({ get isMockMode() { return state.mockMode; } }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }));
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => state.router }));
vi.mock('element-plus', async (original) => ({
  ...await original<typeof import('element-plus')>(),
  ElMessage: state.message,
}));

let wrapper: VueWrapper;

async function renderLogin() {
  wrapper = mount(LoginView, { attachTo: document.body, global: { plugins: [ElementPlus] } });
  await flushPromises();
  return wrapper;
}

async function fillCredentials() {
  await wrapper.get('#login-username').setValue('admin');
  await wrapper.get('#login-password').setValue('123456');
}

beforeEach(() => {
  vi.clearAllMocks();
  state.mockMode = true;
  state.route.query = {};
  state.auth = reactive({ user: null, login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() });
});

afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = '';
});

describe('administrator login presentation and existing flow', () => {
  it('starts with an empty account and no demonstration copy in every mode', async () => {
    for (const mockMode of [true, false]) {
      state.mockMode = mockMode;
      await renderLogin();
      expect(wrapper.text()).not.toContain('本地模拟环境');
      expect(wrapper.text()).not.toContain('账号 admin');
      expect((wrapper.get('#login-username').element as HTMLInputElement).value).toBe('');
      wrapper.unmount();
    }
  });

  it('shows an expired-session notice independently of mock mode', async () => {
    state.mockMode = false;
    state.route.query.expired = '1';
    await renderLogin();
    expect(wrapper.text()).toContain('会话已过期');
    expect(wrapper.text()).toContain('为保护管理数据，请重新登录。');
    expect(wrapper.text()).not.toContain('本地模拟环境');
  });

  it('retains input labels, autocomplete and the password visibility control', async () => {
    await renderLogin();
    expect(wrapper.get('label[for="login-username"]').text()).toBe('管理员账号');
    expect(wrapper.get('#login-username').attributes('autocomplete')).toBe('username');
    expect(wrapper.get('#login-password').attributes('autocomplete')).toBe('current-password');
    await wrapper.get('#login-password').setValue('123456');
    await wrapper.get('.el-input__password').trigger('click');
    expect(wrapper.get('#login-password').attributes('type')).toBe('text');
    await wrapper.get('.el-input__password').trigger('click');
    expect(wrapper.get('#login-password').attributes('type')).toBe('password');
  });

  it('validates missing credentials through the existing message', async () => {
    await renderLogin();
    await wrapper.get('form').trigger('submit');
    expect(state.message.warning).toHaveBeenCalledWith('请输入账号和密码');
    expect(state.auth.login).not.toHaveBeenCalled();
  });

  it('uses the native submit button and preserves the requested destination', async () => {
    state.route.query.redirect = '/orders?page=2';
    await renderLogin();
    expect(wrapper.get('.login-submit').attributes('type')).toBe('submit');
    await fillCredentials();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(state.auth.login).toHaveBeenCalledExactlyOnceWith('admin', '123456');
    expect(state.router.replace).toHaveBeenCalledWith('/orders?page=2');
  });

  it('disables submission while pending, then allows retry after failure', async () => {
    let rejectLogin!: (reason: Error) => void;
    state.auth.login.mockImplementationOnce(() => new Promise((_, reject) => { rejectLogin = reject; }));
    await renderLogin();
    await fillCredentials();
    await wrapper.get('form').trigger('submit');
    expect(wrapper.get('.login-submit').attributes('disabled')).toBeDefined();
    expect(wrapper.get('form').attributes('aria-busy')).toBe('true');
    await wrapper.get('form').trigger('submit');
    expect(state.auth.login).toHaveBeenCalledTimes(1);

    rejectLogin(new Error('账号或密码错误'));
    await flushPromises();
    expect(state.message.error).toHaveBeenCalledWith('账号或密码错误');
    expect(wrapper.get('.login-submit').attributes('disabled')).toBeUndefined();
    expect(state.router.replace).not.toHaveBeenCalled();

    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(state.auth.login).toHaveBeenCalledTimes(2);
    expect(state.router.replace).toHaveBeenCalledWith('/overview');
  });

  it('keeps first-login password validation and redirects only after a successful change', async () => {
    state.auth.login.mockImplementation(async () => {
      state.auth.user = {
        id: 'first-login', username: 'admin', displayName: '管理员',
        role: 'super_admin', mustChangePassword: true,
      };
    });
    state.auth.changePassword.mockImplementation(async () => {
      state.auth.user!.mustChangePassword = false;
    });
    await renderLogin();
    await fillCredentials();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(state.router.replace).not.toHaveBeenCalled();
    expect((wrapper.get('#login-password').element as HTMLInputElement).value).toBe('');

    const dialog = wrapper.getComponent({ name: 'ElDialog' });
    expect(dialog.props('modelValue')).toBe(true);
    expect(dialog.props('closeOnClickModal')).toBe(false);
    expect(dialog.props('closeOnPressEscape')).toBe(false);

    const passwordInputs = document.querySelectorAll<HTMLInputElement>('.login-password-dialog input');
    expect(passwordInputs[0]!.value).toBe('123456');
    const setPassword = async (index: number, value: string) => {
      const input = passwordInputs[index]!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flushPromises();
    };
    const submitChange = () => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>('.login-password-dialog button')];
      buttons.find(button => button.textContent?.includes('修改密码并进入系统'))!.click();
      return flushPromises();
    };

    await setPassword(1, 'short');
    await submitChange();
    expect(state.message.warning).toHaveBeenCalledWith('新密码至少 12 位，并包含大小写字母和数字');
    await setPassword(1, 'NewPassword123');
    await setPassword(2, 'OtherPassword123');
    await submitChange();
    expect(state.message.warning).toHaveBeenCalledWith('两次输入的新密码不一致');
    await setPassword(2, 'NewPassword123');
    await submitChange();
    expect(state.auth.changePassword).toHaveBeenCalledWith('123456', 'NewPassword123');
    expect(state.router.replace).toHaveBeenCalledWith('/overview');
    expect(state.message.success).toHaveBeenCalledWith('密码已修改，请妥善保管');
  });

  it('allows leaving the first-login flow through the existing logout action', async () => {
    state.auth.user = {
      id: 'first-login', username: 'admin', displayName: '管理员',
      role: 'super_admin', mustChangePassword: true,
    };
    await renderLogin();
    await flushPromises();
    const exit = [...document.querySelectorAll<HTMLButtonElement>('.login-password-dialog button')]
      .find(button => button.textContent?.includes('退出登录'))!;
    exit.click();
    await flushPromises();
    expect(state.auth.logout).toHaveBeenCalledTimes(1);
    expect(wrapper.getComponent({ name: 'ElDialog' }).props('modelValue')).toBe(false);
  });
});
