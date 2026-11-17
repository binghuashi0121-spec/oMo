const BASE = '/payment/acceptance';
function createAcceptanceFlow({ callBridge, requestPayment, loadKey, saveKey, makeKey = () => `accept_${Date.now()}_${Math.random().toString(36).slice(2)}` }) {
  let inFlight;
  async function api(path, method = 'GET', data = {}) {
    const result = await callBridge({ path: BASE + path, method, data });
    if (String(result?.code) !== '0') throw new Error(result?.msg || '验收状态未确认，请稍后查询');
    return result.data;
  }
  const refresh = p => api(`/orders/${encodeURIComponent(p.paymentId)}?sync=1`);
  return {
    config: () => api('/config'),
    async recover() { const p = await api('/active'); return p ? refresh(p) : null; },
    pay(expectedAmountFen) {
      if (inFlight) return inFlight;
      inFlight = (async () => {
        const config = await api('/config');
        if (!config.enabled) throw new Error('支付验收尚未获准启用');
        if (![100, 20000].includes(config.amountFen) ||
            (expectedAmountFen !== undefined && expectedAmountFen !== config.amountFen)) throw new Error('验收金额已变化，请刷新后重新确认');
        let p = await api('/active');
        if (p?.status === 'success' && !p.receiptConfirmedAt) return refresh(p);
        if (p?.status === 'closed') throw new Error('上一笔已关闭，请联系验收负责人核对剩余授权');
        if (!p || p.receiptConfirmedAt) {
          let key = loadKey();
          if (!key || (p?.receiptConfirmedAt && key === `completed:${p.paymentId}`)) key = makeKey();
          saveKey(key); // Persist before create: a lost response must reuse the same key after restart.
          p = await api('/orders', 'POST', { idempotencyKey: key });
        }
        if (p.amountFen !== config.amountFen) throw new Error('订单金额与本次验收配置不一致，请联系验收负责人');
        if (p.status === 'pending' && !p.clientPayment) p = await api(`/orders/${encodeURIComponent(p.paymentId)}/retry`, 'POST');
        if (p.amountFen !== config.amountFen) throw new Error('订单金额未确认，请刷新后重试');
        if (p.clientPayment) { try { await requestPayment(p.clientPayment); } catch {} }
        return refresh(p);
      })().finally(() => { inFlight = null; });
      return inFlight;
    },
    async cancel() { const p = await api('/active'); return p ? api(`/orders/${encodeURIComponent(p.paymentId)}/close`, 'POST') : null; },
    markReceipt(p) { if (p?.receiptConfirmedAt) saveKey(`completed:${p.paymentId}`); }
  };
}
module.exports = { createAcceptanceFlow };
