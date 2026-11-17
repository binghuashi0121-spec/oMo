import { mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { useVisiblePolling } from '../src/composables/useVisiblePolling';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
it('polls visible pages every five seconds and refreshes on return/focus, with cleanup', async () => {
  vi.useFakeTimers();
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const read = vi.fn();
  const wrapper = mount(defineComponent({ setup() { useVisiblePolling(read, 5000); return () => null; } }));
  await vi.advanceTimersByTimeAsync(5000); expect(read).toHaveBeenCalledTimes(1);
  visible.mockReturnValue('hidden'); await vi.advanceTimersByTimeAsync(15000); expect(read).toHaveBeenCalledTimes(1);
  visible.mockReturnValue('visible'); document.dispatchEvent(new Event('visibilitychange')); expect(read).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new Event('focus')); expect(read).toHaveBeenCalledTimes(3);
  wrapper.unmount(); await vi.advanceTimersByTimeAsync(10000); window.dispatchEvent(new Event('focus')); expect(read).toHaveBeenCalledTimes(3);
});
