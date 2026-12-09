import { expect, it, vi } from 'vitest';
import router from '../src/router';

const auth = vi.hoisted(() => ({
  initialized: true,
  user: null as { role: string; mustChangePassword: boolean } | null,
}));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }));

it('allows historical orders only after an authorized super admin changes the initial password', async () => {
  await router.replace('/historical-orders');
  expect(router.currentRoute.value).toMatchObject({ name: 'login', query: { redirect: '/historical-orders' } });

  auth.user = { role: 'operator', mustChangePassword: false };
  await router.replace('/historical-orders');
  expect(router.currentRoute.value.name).toBe('overview');

  auth.user = { role: 'super_admin', mustChangePassword: true };
  await router.replace('/historical-orders');
  expect(router.currentRoute.value).toMatchObject({ name: 'login', query: { firstLogin: '1' } });

  auth.user.mustChangePassword = false;
  await router.replace('/historical-orders');
  expect(router.currentRoute.value.name).toBe('historical-orders');
});
