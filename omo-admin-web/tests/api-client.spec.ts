import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../src/api/client';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('times out a stalled read and permits the next polling request to recover', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn((_url: unknown, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  vi.stubGlobal('fetch', fetcher);
  const pending = expect(request('/orders')).rejects.toThrow('读取超时');
  await vi.advanceTimersByTimeAsync(12000); await pending;
  fetcher.mockImplementation(async () => new Response(JSON.stringify({ code: 'OK', data: { total: 1 } })));
  await expect(request('/orders')).resolves.toEqual({ total: 1 });
});

it('lets session restoration handle anonymous access and reports expiry for protected page requests', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'HTTP_401', message: '未登录', data: null }), { status: 401 })));
  const expired = vi.fn();
  window.addEventListener('omo-admin-session-expired', expired);
  try {
    await expect(request('/auth/me')).rejects.toThrow('未登录');
    expect(expired).not.toHaveBeenCalled();
    await expect(request('/orders')).rejects.toThrow('未登录');
    expect(expired).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener('omo-admin-session-expired', expired);
  }
});
