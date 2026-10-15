<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { init, use, type ECharts } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api';
import { useLatestRequest } from '@/composables/useLatestRequest';
import { useAppStore } from '@/stores/app';
import type { FinanceSummary, FinancialAdjustment, Settlement } from '@/types/domain';
import { money, relativeFreshness, shanghaiTime } from '@/utils/format';
import AppIcon from '@/components/AppIcon.vue';
import MetricCard from '@/components/MetricCard.vue';
import PageDataState from '@/components/PageDataState.vue';

function cashStatus(status: string) { return ({success:'成功',pending:'待付款',closed:'已关闭',requested:'申请中',processing:'处理中',failed:'失败'} as Record<string,string>)[status] || status; }
function settlementStatus(value: unknown) { const row = value as Settlement; return ({demo_paid:'演示已支付',demo_pending:'演示待支付',demo_refunded:'演示退款',paid:'微信已确认',pending_payment:'待付款'} as Record<string,string>)[row.paymentStatus] || '待核验'; }

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);
const appStore = useAppStore();
const requestState = useLatestRequest(300_000);
const summary = ref<FinanceSummary | null>(null);
const rows = ref<Settlement[]>([]);
const total = ref(0);
const chartEl = ref<HTMLElement>();
const query = reactive({ keyword: '', page: 1, pageSize: 10 });
const selected = ref<Settlement | null>(null);
const drawerOpen = ref(false);
const adjustOpen = ref(false);
const saving = ref(false);
const form = reactive<{ type: 'charge' | 'credit'; amountYuan: number; reason: string }>({ type: 'credit', amountYuan: 0, reason: '' });
let chart: ECharts | null = null;
let resizeObserver: ResizeObserver | null = null;

const previewCents = computed(() => selected.value
  ? selected.value.effectiveAmountCents + (form.type === 'credit' ? -1 : 1) * Math.round(Math.abs(form.amountYuan) * 100)
  : 0);
const updatedText = computed(() => {
  void requestState.isStale.value;
  return requestState.lastSuccessAt.value ? relativeFreshness(requestState.lastSuccessAt.value) : '尚未更新';
});
const trendSummary = computed(() => {
  const points = summary.value?.trend || [];
  if (!points.length) return '近 7 日暂无结算趋势数据。';
  const first = points[0];
  const last = points.at(-1)!;
  const peak = points.reduce((highest, item) => item.amountCents > highest.amountCents ? item : highest, first);
  const direction = last.amountCents > first.amountCents ? '上升' : last.amountCents < first.amountCents ? '下降' : '持平';
  return `近 7 日有效结算由 ${money(first.amountCents)} ${direction}至 ${money(last.amountCents)}，峰值为 ${peak.date.slice(5)} 的 ${money(peak.amountCents)}。`;
});

async function load() {
  const scenicAreaId = appStore.selectedScenicAreaId;
  const snapshot = { scenicAreaId, ...query };
  const result = await requestState.run(() => Promise.all([
    api.financeSummary(scenicAreaId),
    api.settlements(snapshot),
  ]));
  if (!result.accepted || !result.data || scenicAreaId !== appStore.selectedScenicAreaId) return;
  const [summaryResult, listResult] = result.data;
  summary.value = summaryResult;
  rows.value = listResult.items;
  total.value = listResult.total;
  await renderChart();
}

function search() {
  query.page = 1;
  void load();
}

async function renderChart() {
  await nextTick();
  if (!chartEl.value || !summary.value) return;
  chart ||= init(chartEl.value);
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(() => chart?.resize());
    resizeObserver.observe(chartEl.value);
  }
  chart.setOption({
    grid: { left: 12, right: 18, top: 20, bottom: 10, containLabel: true },
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => money(Number(value)) },
    xAxis: { type: 'category', data: summary.value.trend.map((item) => item.date.slice(5)), axisLine: { lineStyle: { color: '#ddd8d1' } }, axisLabel: { color: '#74736f' } },
    yAxis: { type: 'value', axisLabel: { formatter: (value: number) => `¥${value / 100}`, color: '#74736f' }, splitLine: { lineStyle: { color: '#eeeae5' } } },
    series: [{ type: 'line', smooth: true, symbolSize: 7, data: summary.value.trend.map((item) => item.amountCents), lineStyle: { width: 3, color: '#ef5b24' }, itemStyle: { color: '#ef5b24' }, areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(239,91,36,.28)' }, { offset: 1, color: 'rgba(239,91,36,.02)' }] } } }],
  });
}

async function openSettlement(value: unknown) {
  const row = value as Settlement;
  try {
    const detail = await api.settlement(row.id);
    if (row.scenicAreaId !== appStore.selectedScenicAreaId && appStore.selectedScenicAreaId !== 'all') return;
    selected.value = detail;
    drawerOpen.value = true;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '结算详情加载失败');
  }
}

function startAdjustment() {
  form.type = 'credit';
  form.amountYuan = 0;
  form.reason = '';
  adjustOpen.value = true;
}

async function submitAdjustment() {
  if (!selected.value || form.amountYuan <= 0 || form.reason.trim().length < 4) {
    ElMessage.warning('请填写有效金额和至少 4 个字的原因');
    return;
  }
  if (previewCents.value < 0) {
    ElMessage.error('调账后最终应收不得小于 0');
    return;
  }
  await ElMessageBox.confirm(`调整前 ${money(selected.value.effectiveAmountCents)}，调整后 ${money(previewCents.value)}。流水保存后不可编辑或删除。`, '调账二次确认', { confirmButtonText: '确认新增流水', cancelButtonText: '取消', type: 'warning' });
  saving.value = true;
  try {
    selected.value = await api.adjustSettlement(selected.value.id, { type: form.type, amountCents: Math.round(form.amountYuan * 100), reason: form.reason.trim(), idempotencyKey: crypto.randomUUID() });
    adjustOpen.value = false;
    ElMessage.success('调账流水已追加');
    await load();
  } finally {
    saving.value = false;
  }
}

async function reverse(adjustment: FinancialAdjustment) {
  if (!selected.value) return;
  const { value } = await ElMessageBox.prompt('撤销通过新增反向流水完成，原流水仍会保留。请输入撤销原因：', '撤销调账', { confirmButtonText: '下一步', cancelButtonText: '取消', inputValidator: (text) => String(text || '').trim().length >= 4 || '至少输入 4 个字' });
  await ElMessageBox.confirm(`将新增 ${money(-adjustment.amountCents)} 的反向流水，确认继续？`, '撤销二次确认', { type: 'warning', confirmButtonText: '确认撤销' });
  selected.value = await api.reverseAdjustment(selected.value.id, adjustment.id, value.trim(), crypto.randomUUID());
  ElMessage.success('反向流水已追加');
  await load();
}

function isReversed(adjustment: FinancialAdjustment) {
  return selected.value?.adjustments?.some((item) => item.reversedAdjustmentId === adjustment.id);
}

watch(() => appStore.selectedScenicAreaId, () => {
  query.page = 1;
  selected.value = null;
  drawerOpen.value = false;
  summary.value = null;
  rows.value = [];
  total.value = 0;
  requestState.reset();
  void load();
}, { immediate: true });

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  chart?.dispose();
});
</script>

<template>
  <PageDataState
    :initial-loading="requestState.initialLoading.value"
    :has-data="requestState.hasData.value"
    :error="requestState.error.value"
    :stale="requestState.isStale.value"
    :last-success-at="requestState.lastSuccessAt.value"
    @retry="load"
  >
    <div class="page-stack">
      <el-alert title="结算与真实资金分开核对" description="历史演示结算不计微信收款。人工调账仅改变业务应收，不执行扣款或退款。退款到账以微信成功记录为准；尚未核对微信账单。" type="warning" :closable="false" show-icon />
      <section v-if="summary?.cash" class="panel">
        <h2>微信真实资金（含押金）</h2>
        <el-alert v-if="summary.cash.truncated" title="记录超过统计上限，当前合计不完整，请按日期对账" type="error" :closable="false" />
        <div class="metric-strip">
          <MetricCard icon="coin" label="微信支付订单额" :value="money(summary.cash.receivedFen)" note="含押金及优惠券，未扣手续费" />
          <MetricCard icon="adjustment" label="退款成功" :value="money(summary.cash.refundedFen)" note="仅微信成功结果" />
          <MetricCard icon="receipt" label="退款处理中" :value="money(summary.cash.pendingRefundFen)" note="尚未确认到账" />
          <MetricCard icon="trend" label="支付订单净额" :value="money(summary.cash.netReceivedFen)" note="订单额减成功退款，未扣手续费" />
        </div>
        <p>待核查异常 {{ summary.cash.issueCount }} 项；微信账单尚未核对。以下最多显示200笔，可按订单关联交易及退款。</p>
        <el-table :data="summary.cash.records" stripe>
          <el-table-column prop="outTradeNo" label="商户支付单号" min-width="190" />
          <el-table-column prop="tripId" label="行程ID" min-width="180" />
          <el-table-column prop="transactionId" label="微信交易号" min-width="190" />
          <el-table-column label="金额" width="110"><template #default="{ row }">{{ money(row.amountFen) }}</template></el-table-column>
          <el-table-column label="状态" width="120"><template #default="{ row }">{{ cashStatus(row.status) }}</template></el-table-column>
          <el-table-column label="退款记录" min-width="210"><template #default="{ row }"><div v-for="r in row.refunds" :key="r.refundNo">{{ r.refundNo }} / {{ r.wechatRefundId || '等待受理' }} · {{ money(r.amountFen) }} · {{ cashStatus(r.status) }}</div></template></el-table-column>
        </el-table>
      </section>
      <section class="metric-strip" v-if="summary">
        <MetricCard icon="coin" label="原始结算" :value="money(summary.originalAmountCents)" note="业务结算，含历史演示" />
        <MetricCard icon="adjustment" tone="blue" label="调账净额" :value="money(summary.adjustmentAmountCents)" note="追加式不可变流水" />
        <MetricCard icon="trend" tone="green" label="有效应收" :value="money(summary.effectiveAmountCents)" note="业务应收，不代表现金" />
        <MetricCard icon="receipt" label="结算笔数" :value="summary.settlementCount" note="当前景区范围" />
      </section>
      <section class="panel chart-panel">
        <div class="panel-title"><div><h2>近 7 日有效结算趋势</h2><p>金额单位为人民币元 · 财务数据更新于 {{ updatedText }}</p></div><el-tag type="info">业务结算</el-tag></div>
        <div ref="chartEl" class="finance-chart" role="img" :aria-label="trendSummary" />
        <p class="chart-summary">{{ trendSummary }}</p>
      </section>
      <section class="panel">
        <div class="panel-toolbar"><div><h2>结算明细</h2><p>支持追加人工调账和反向撤销，不提供导出</p></div><div class="toolbar-controls"><el-input v-model="query.keyword" placeholder="搜索订单号" clearable style="width:210px" @keyup.enter="search"><template #prefix><AppIcon name="search" /></template></el-input><el-button type="primary" :loading="requestState.refreshing.value" @click="search"><AppIcon name="search" />查询</el-button></div></div>
        <el-table :data="rows" stripe class="data-table"><el-table-column prop="orderNo" label="订单号" min-width="175"><template #default="{ row }"><div class="primary-cell"><strong>{{ row.orderNo }}</strong><el-tag v-if="row.isDemo" size="small" type="warning">演示</el-tag></div></template></el-table-column><el-table-column label="原始金额" width="125"><template #default="{ row }">{{ money(row.originalAmountCents) }}</template></el-table-column><el-table-column label="调账净额" width="125"><template #default="{ row }"><span :class="row.adjustmentAmountCents < 0 ? 'amount-negative' : 'amount-positive'">{{ money(row.adjustmentAmountCents) }}</span></template></el-table-column><el-table-column label="有效应收" width="130"><template #default="{ row }"><strong>{{ money(row.effectiveAmountCents) }}</strong></template></el-table-column><el-table-column label="支付状态" width="120"><template #default="{ row }"><el-tag :type="row.paymentProvider === 'wechat' ? 'success' : 'warning'" effect="plain">{{ settlementStatus(row) }}</el-tag></template></el-table-column><el-table-column label="结算时间" min-width="175"><template #default="{ row }">{{ shanghaiTime(row.settledAt) }}</template></el-table-column><el-table-column label="操作" width="72"><template #default="{ row }"><el-button link type="primary" @click="openSettlement(row)">详情</el-button></template></el-table-column></el-table>
        <div class="pagination-row"><span>共 {{ total }} 条</span><el-pagination v-model:current-page="query.page" :page-size="query.pageSize" :total="total" layout="prev, pager, next" @current-change="load" /></div>
      </section>
    </div>
  </PageDataState>

  <el-drawer v-model="drawerOpen" title="结算与调账流水" size="560px"><template v-if="selected"><div class="drawer-title-row"><div><p class="eyebrow">{{ selected.paymentProvider === 'wechat' ? 'WECHAT SETTLEMENT' : 'DEMO SETTLEMENT' }}</p><h2>{{ selected.orderNo }}</h2></div><el-tag type="info">{{ settlementStatus(selected) }}</el-tag></div><div class="finance-equation"><div><span>原始金额</span><strong>{{ money(selected.originalAmountCents) }}</strong></div><b>+</b><div><span>调账净额</span><strong>{{ money(selected.adjustmentAmountCents) }}</strong></div><b>=</b><div class="result"><span>有效应收</span><strong>{{ money(selected.effectiveAmountCents) }}</strong></div></div><el-button type="primary" class="full-button" @click="startAdjustment">新增人工调账</el-button><div class="subsection"><div class="subsection-head"><h3>不可变流水</h3><span class="muted-text">{{ selected.adjustments?.length || 0 }} 条</span></div><el-timeline v-if="selected.adjustments?.length" class="adjustment-list"><el-timeline-item v-for="item in selected.adjustments" :key="item.id" :timestamp="`${item.createdBy} · ${shanghaiTime(item.createdAt)}`" :type="item.type === 'reversal' ? 'warning' : item.amountCents < 0 ? 'success' : 'primary'"><div class="adjustment-item"><div><strong>{{ item.type === 'reversal' ? '反向撤销' : item.type === 'credit' ? '减免调账' : '补收调账' }} · {{ money(item.amountCents) }}</strong><p>{{ item.reason }}</p></div><el-button v-if="item.type !== 'reversal' && !isReversed(item)" link type="danger" @click="reverse(item)">撤销</el-button><el-tag v-else-if="isReversed(item)" type="info" size="small">已撤销</el-tag></div></el-timeline-item></el-timeline><el-empty v-else description="暂无调账流水" :image-size="76" /></div></template></el-drawer>
  <el-dialog v-model="adjustOpen" title="新增人工调账" width="520px"><el-alert title="只追加，不覆盖" description="本操作不会修改原始结算；确认后生成不可编辑、不可删除的新流水。" type="warning" :closable="false" show-icon /><el-form label-position="top" class="dialog-form"><el-form-item label="调账类型"><el-radio-group v-model="form.type"><el-radio-button value="credit">减免</el-radio-button><el-radio-button value="charge">补收</el-radio-button></el-radio-group></el-form-item><el-form-item label="金额（元）"><el-input-number v-model="form.amountYuan" :min="0" :precision="2" :step="1" controls-position="right" style="width:100%" /></el-form-item><el-form-item label="调账原因"><el-input v-model="form.reason" type="textarea" :rows="3" maxlength="160" show-word-limit /></el-form-item></el-form><div class="adjustment-preview"><span>调整前 {{ money(selected?.effectiveAmountCents || 0) }}</span><b>→</b><strong :class="{ danger: previewCents < 0 }">调整后 {{ money(previewCents) }}</strong></div><template #footer><el-button @click="adjustOpen=false">取消</el-button><el-button type="primary" :loading="saving" @click="submitAdjustment">下一步：二次确认</el-button></template></el-dialog>
</template>
