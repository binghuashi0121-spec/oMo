<script setup lang="ts">
import { ref, watch } from 'vue';
import { api } from '@/api';
import { useLatestRequest } from '@/composables/useLatestRequest';
import type { CashOrderRecord } from '@/types/domain';
import { cashStatus, refundReceiptStatus } from '@/utils/cash';
import { money, shanghaiTime } from '@/utils/format';

const props = defineProps<{ scenicAreaId: string }>();
const outTradeNo = ref('');
const record = ref<CashOrderRecord | null>(null);
const request = useLatestRequest();
const purposeLabel = { cancel: '真机取消', pay: '真机实付' };

watch([outTradeNo, () => props.scenicAreaId], () => {
  request.reset();
  record.value = null;
}, { flush: 'sync' });

async function lookup() {
  const number = outTradeNo.value.trim();
  if (!number) return;
  const result = await request.run(() => api.acceptanceCashOrder(number, props.scenicAreaId));
  if (result.accepted) record.value = result.data ?? null;
}
</script>

<template>
  <section class="panel cash-lookup" aria-label="资金验收单核对">
    <div class="panel-toolbar">
      <h2>资金验收单核对</h2>
      <form class="toolbar-controls" @submit.prevent="lookup">
        <el-input v-model="outTradeNo" aria-label="验收单商户支付单号" placeholder="输入完整商户支付单号" maxlength="32" clearable />
        <el-button native-type="submit" type="primary" :disabled="!outTradeNo.trim()" :loading="request.initialLoading.value || request.refreshing.value">{{ record ? '刷新结果' : '查询' }}</el-button>
      </form>
    </div>
    <p v-if="scenicAreaId !== 'all'" class="muted-text">核对平台验收单时，请在顶部选择「全部场地」。</p>
    <p v-if="request.error.value" role="alert">{{ request.error.value }}</p>
    <div v-if="record" aria-live="polite">
      <dl class="cash-details">
        <div><dt>商户支付单号</dt><dd>{{ record.outTradeNo }}</dd></div>
        <div><dt>验收用途</dt><dd>{{ record.devicePurpose ? purposeLabel[record.devicePurpose] : '资金验收' }}</dd></div>
        <div><dt>支付状态</dt><dd>{{ cashStatus(record.status) }}</dd></div>
        <div><dt>订单金额</dt><dd>{{ money(record.amountFen) }}</dd></div>
        <div><dt>付款人实付</dt><dd>{{ typeof record.payerAmountFen === 'number' ? money(record.payerAmountFen) : '待核实' }}</dd></div>
        <div><dt>微信交易号</dt><dd>{{ record.transactionId || '—' }}</dd></div>
        <div><dt>微信支付成功通知</dt><dd>{{ record.paymentNotification ? '已验签并入库' : '尚无已验签通知' }}</dd></div>
        <div v-if="record.paymentNotification"><dt>支付通知事件号与首收时间</dt><dd>{{ record.paymentNotification.id }} · {{ shanghaiTime(record.paymentNotification.at) }}</dd></div>
        <div><dt>已退款</dt><dd>{{ money(record.refundedFen) }}</dd></div>
        <div v-if="record.refundedFen > 0"><dt>原路退款到账</dt><dd>{{ refundReceiptStatus(record) }}</dd></div>
      </dl>
      <dl v-for="refund in record.refunds" :key="refund.refundNo" class="cash-details refund-details">
        <div><dt>商户退款单号</dt><dd>{{ refund.refundNo }}</dd></div>
        <div><dt>微信退款单号</dt><dd>{{ refund.wechatRefundId || '—' }}</dd></div>
        <div><dt>退款金额与状态</dt><dd>{{ money(refund.amountFen) }} · {{ cashStatus(refund.status) }}</dd></div>
        <div><dt>微信退款通知</dt><dd>{{ refund.refundNotification ? refund.refundNotification.id + ' · ' + shanghaiTime(refund.refundNotification.at) : '尚无已验签通知' }}</dd></div>
      </dl>
    </div>
  </section>
</template>

<style scoped>
.cash-lookup { margin-bottom: 16px; }
.cash-lookup h2 { margin: 0; font-size: 16px; }
.cash-lookup > p, .cash-lookup > div[aria-live] { margin: 12px 20px; }
.cash-lookup [role=alert] { color: var(--el-color-danger); }
.cash-lookup .toolbar-controls { flex: 1 1 260px; max-width: 440px; }
.cash-details { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin: 12px 0; }
.cash-details dt { color: var(--el-text-color-secondary); font-size: 13px; }
.cash-details dd { margin: 4px 0 0; overflow-wrap: anywhere; }
.refund-details { padding-top: 12px; border-top: 1px solid var(--el-border-color-light); }
@media (max-width: 640px) {
  .cash-lookup .panel-toolbar { flex-wrap: wrap; gap: 8px; }
}
</style>
