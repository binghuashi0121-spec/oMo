import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../src/api/client';
import { realApi } from '../src/api/real';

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

it('requests historical orders with explicit archive filters and read-only endpoints', async () => {
  const fetcher = vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify({ code: 'OK', data: {} })));
  vi.stubGlobal('fetch', fetcher);
  await realApi.historicalOrders({ scenicAreaId: 'archive-only', from: '2026-08-09', to: '2026-08-10', page: 2, pageSize: 20 });
  await realApi.historicalOrder('archive/order');
  expect(fetcher.mock.calls.map(([url, options]) => [url, options.method])).toEqual([
    ['/api/admin/v1/historical-orders?scenicAreaId=archive-only&from=2026-08-09&to=2026-08-10&page=2&pageSize=20', 'GET'],
    ['/api/admin/v1/historical-orders/archive%2Forder', 'GET'],
  ]);
});
