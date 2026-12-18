import { onMounted, onUnmounted } from 'vue';
import { virtualNow } from './client.js';
export const useTelemetryClock=()=>virtualNow;
export function useVisiblePolling(refresh) {
  let timer;
  const show=()=>{if(!document.hidden)void refresh();};
  onMounted(()=>{
    timer=setInterval(show,650);
    document.addEventListener('visibilitychange',show);
  });
  onUnmounted(()=>{clearInterval(timer);document.removeEventListener('visibilitychange',show);});
}
