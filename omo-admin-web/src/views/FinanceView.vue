<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { init, use, type ECharts } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api';
import { useVisiblePolling } from '@/composables/useVisiblePolling';
import { useLatestRequest } from '@/composables/useLatestRequest';
import { useAppStore } from '@/stores/app';
import type { CashOrderRecord, FinanceSummary, FinancialAdjustment, Settlement } from '@/types/domain';
import { money, relativeFreshness, shanghaiTime } from '@/utils/format';
import AppIcon from '@/components/AppIcon.vue';
import MetricCard from '@/components/MetricCard.vue';
import DataCategoryTag from '@/components/DataCategoryTag.vue';
import CategoryBreakdown from '@/components/CategoryBreakdown.vue';
import { emptyCategoryTotals } from '@/utils/data-category';
import PageDataState from '@/components/PageDataState.vue';
import AcceptanceCashLookup from '@/components/AcceptanceCashLookup.vue';
import { cashStatus, refundReceiptStatus } from '@/utils/cash';

function settlementStatus(value: unknown) { const row = value as Settlement; if (props.localReadOnly && row.paymentProvider === 'demo') return '模拟结算'; if (row.dataCategory === 'unverified' && row.paymentProvider !== 'wechat') return '支付依据待核实'; return ({demo_paid:'测试已支付',demo_pending:'测试待支付',demo_refunded:'测试退款',paid:'微信支付记录',pending_payment:'待付款'} as Record<string,string>)[row.paymentStatus] || '待核验'; }

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);
const props = defineProps<{ localReadOnly?: boolean }>();
const emit = defineEmits<{ ready: [] }>();
const appStore = useAppStore();
const requestState = useLatestRequest(300_000);
const summary = ref<FinanceSummary | null>(null);
const rows = ref<Settlement[]>([]);
const total = ref(0);
const categoryTotals = ref(emptyCategoryTotals());
const categoryAmounts = ref(emptyCategoryTotals());
const chartEl = ref<HTMLElement>();
const query = reactive({ keyword: '', page: 1, pageSize: 10 });
const selected = ref<Settlement | null>(null);
const drawerOpen = ref(false);
let detailRequestId = 0;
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
  if (summary.value?.settlementCount === 0) return '暂无已核实业务结算';
  const points = summary.value?.trend || [];
  if (!points.length) return '近 7 日暂无结算趋势数据。';
  const first = points[0];
  const last = points.at(-1)!;
  const peak = points.reduce((highest, item) => item.amountCents > highest.amountCents ? item : highest, first);
  const direction = last.amountCents > first.amountCents ? '上升' : last.amountCents < first.amountCents ? '下降' : '持平';
  return `近 7 日有效结算由 ${money(first.amountCents)} ${direction}至 ${money(last.amountCents)}，峰值为 ${peak.date.slice(5)} 的 ${money(peak.amountCents)}。`;
});

async function load(mode: 'manual' | 'poll' = 'manual') {
  const scenicAreaId = appStore.selectedScenicAreaId;
  const dataCategory = appStore.dataCategory;
  const snapshot = { scenicAreaId, dataCategory, ...query };
  const result = await requestState.run(() => Promise.all([
    api.financeSummary(scenicAreaId, dataCategory),
    api.settlements(snapshot),
  ]), mode);
  if (!result.accepted || !result.data || scenicAreaId !== appStore.selectedScenicAreaId || dataCategory !== appStore.dataCategory) return;
  const [summaryResult, listResult] = result.data;
  summary.value = summaryResult;
  rows.value = listResult.items;
  total.value = listResult.total;
  categoryTotals.value = listResult.categoryTotals || emptyCategoryTotals();
  categoryAmounts.value = listResult.categoryAmounts || emptyCategoryTotals();
  await renderChart();
  emit('ready');
}

function search() {
  query.page = 1;
  void load();
}

async function renderChart() {
  await nextTick();
  if (!chartEl.value || !summary.value || !summary.value.settlementCount) { resizeObserver?.disconnect(); resizeObserver = null; chart?.dispose(); chart = null; return; }
  chart ||= init(chartEl.value);
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(() => chart?.resize());
    resizeObserver.observe(chartEl.value);
  }
  chart.setOption({
    animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    animationDuration: 550, animationDurationUpdate: 180,
    grid: { left: 12, right: 18, top: 20, bottom: 10, containLabel: true },
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => money(Number(value)) },
    xAxis: { type: 'category', data: summary.value.trend.map((item) => item.date.slice(5)), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: '#626b75', fontSize: 12 } },
    yAxis: { type: 'value', axisLabel: { formatter: (value: number) => `¥${value / 100}`, color: '#626b75', fontSize: 12 }, splitLine: { lineStyle: { color: '#edf0f3' } } },
    series: [{ type: 'line', smooth: false, showSymbol: false, symbolSize: 6, data: summary.value.trend.map((item) => item.amountCents), lineStyle: { width: 3, color: '#ef5b24' }, itemStyle: { color: '#ef5b24' }, areaStyle: { color: 'rgba(239,91,36,.05)' } }],
  });
}

async function openSettlement(value: unknown) {
  const row = value as Settlement;
  try {
    const category = appStore.dataCategory;
    const detailId = ++detailRequestId;
    const detail = await api.settlement(row.id);
    if (detailId !== detailRequestId || category !== appStore.dataCategory) return;
    if (row.scenicAreaId !== appStore.selectedScenicAreaId && appStore.selectedScenicAreaId !== 'all') return;
    selected.value = detail;
    drawerOpen.value = true;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '结算详情加载失败');
  }
}

function startAdjustment() {
  if (props.localReadOnly) return;
  form.type = 'credit';
  form.amountYuan = 0;
  form.reason = '';
  adjustOpen.value = true;
}

async function submitAdjustment() {
  if (props.localReadOnly) return;
  if (!selected.value || form.amountYuan <= 0 || form.reason.trim().length < 4) {
    ElMessage.warning('请填写有效金额和至少 4 个字的原因');
    return;
  }
  if (previewCents.value < 0) {
    ElMessage.error('调账后最终应收不得小于 0');
    return;
  }
  await ElMessageBox.confirm(`调整前 ${money(selected.value.effectiveAmountCents)}，调整后 ${money(previewCents.value)}。流水保存后不可编辑或删除。`, '调账二次确认', { confirmButtonText: '确认新增流水', cancelButtonText: '取消', type: 'warning', customClass: 'workspace-overlay workspace-confirm' });
  saving.value = true;
  requestState.invalidate();
  detailRequestId++;
  try {
    const original = selected.value;
    const result = await api.adjustSettlement(original.id, { type: form.type, amountCents: Math.round(form.amountYuan * 100), reason: form.reason.trim(), idempotencyKey: crypto.randomUUID() });
    if (selected.value?.id !== original.id) return;
    selected.value = { ...result, dataCategory: original.dataCategory, categoryReason: original.categoryReason };
    adjustOpen.value = false;
    ElMessage.success('调账流水已追加');
    await load();
  } finally {
    saving.value = false;
  }
}

async function reverse(adjustment: FinancialAdjustment) {
  if (props.localReadOnly) return;
  if (!selected.value || saving.value) return;
  const original = selected.value;
  saving.value = true;
  requestState.invalidate();
  detailRequestId++;
  try {
    const { value } = await ElMessageBox.prompt('请输入撤销原因', '撤销调账', { confirmButtonText: '下一步', cancelButtonText: '取消', customClass: 'workspace-overlay workspace-confirm', inputValidator: (text) => String(text || '').trim().length >= 4 || '至少输入 4 个字' });
    await ElMessageBox.confirm(`将新增 ${money(-adjustment.amountCents)} 的反向流水，确认继续？`, '撤销二次确认', { type: 'warning', confirmButtonText: '确认撤销', customClass: 'workspace-overlay workspace-confirm' });
    if (selected.value?.id !== original.id) return;
    const result = await api.reverseAdjustment(original.id, adjustment.id, value.trim(), crypto.randomUUID());
    if (selected.value?.id !== original.id) return;
    selected.value = { ...result, dataCategory: original.dataCategory, categoryReason: original.categoryReason };
    ElMessage.success('反向流水已追加');
    await load();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error instanceof Error ? error.message : '撤销失败，请重试');
  } finally {
    saving.value = false;
  }
}

function isReversed(adjustment: FinancialAdjustment) {
  return selected.value?.adjustments?.some((item) => item.reversedAdjustmentId === adjustment.id);
}

watch(() => [appStore.selectedScenicAreaId, appStore.dataCategory], () => {
  query.page = 1;
  detailRequestId++;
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

async function refreshVisible() {
  if (saving.value || adjustOpen.value || requestState.initialLoading.value || requestState.refreshing.value) return;
  const scope = appStore.selectedScenicAreaId;
  const category = appStore.dataCategory;
  const selectedId = drawerOpen.value ? selected.value?.id : undefined;
  await load('poll');
  if (!selectedId || selected.value?.id !== selectedId || !drawerOpen.value || saving.value || adjustOpen.value) return;
  if (scope !== appStore.selectedScenicAreaId || category !== appStore.dataCategory) return;
  const detailId = ++detailRequestId;
  try {
    const detail = await api.settlement(selectedId);
    if (detailId !== detailRequestId || selected.value?.id !== selectedId || !drawerOpen.value || saving.value || adjustOpen.value) return;
    if (scope !== appStore.selectedScenicAreaId || category !== appStore.dataCategory) return;
    selected.value = detail;
  } catch {
    // Preserve the current detail while the next visible poll retries.
  }
}
useVisiblePolling(refreshVisible, 15_000);

</script>

<template>
  <AcceptanceCashLookup v-if="!props.localReadOnly && (appStore.dataCategory === 'all' || appStore.dataCategory === 'acceptance')" :scenic-area-id="appStore.selectedScenicAreaId" />
  <PageDataState
    :initial-loading="requestState.initialLoading.value"
    :has-data="requestState.hasData.value"
    :error="requestState.error.value"
    :stale="requestState.isStale.value"
    :last-success-at="requestState.lastSuccessAt.value"
    @retry="load()"
  >
    <div class="page-stack finance-page">
      <div class="workspace-toolbar"><span>业务应收 · 已核实业务</span><el-button text :loading="requestState.refreshing.value" aria-label="刷新财务" @click="load()"><AppIcon name="refresh" />刷新</el-button></div>
      <section v-if="summary" class="metric-strip" aria-label="业务应收">
        <MetricCard icon="coin-stack" label="业务原始应收" :value="money(summary.originalAmountCents)" note="原始结算金额" />
        <MetricCard icon="adjustment" label="调账净额" :value="money(summary.adjustmentAmountCents)" note="已追加的调整流水" />
        <MetricCard icon="trend" label="业务有效应收" :value="money(summary.effectiveAmountCents)" note="原始应收与调账合计" />
        <MetricCard icon="receipt" label="结算笔数" :value="summary.settlementCount" note="已核实业务" />
      </section>
      <div class="finance-analysis-grid">
        <section class="panel chart-panel">
          <div class="panel-title"><h2><AppIcon name="trend" />近 7 日已核实业务结算</h2><span>{{ updatedText }}更新</span></div>
          <div v-if="summary?.settlementCount === 0" class="command-empty workspace-empty compact-empty"><span class="workspace-empty-graphic" aria-hidden="true"><AppIcon name="receipt" /></span><span>暂无已核实业务结算</span></div>
          <div v-else ref="chartEl" class="finance-chart" role="img" :aria-label="trendSummary" />
          <p v-if="summary?.settlementCount" class="chart-summary">{{ trendSummary }}</p>
        </section>
        <section class="panel finance-source-panel">
          <div class="panel-title"><h2><AppIcon name="layers" />当前查询分类</h2><span>笔数 / 有效应收</span></div>
          <CategoryBreakdown :totals="categoryTotals" :amounts="categoryAmounts" />
        </section>
      </div>
      <section class="panel settlement-panel">
        <div class="panel-toolbar"><div class="query-heading"><h2><AppIcon name="receipt" />结算明细</h2><span class="query-result">{{ total }} 条结果</span></div><div class="toolbar-controls"><el-input v-model="query.keyword" aria-label="搜索结算订单号" placeholder="搜索订单号" clearable style="width:230px" @keyup.enter="search"><template #prefix><AppIcon name="search" /></template></el-input><el-button type="primary" :loading="requestState.refreshing.value" @click="search"><AppIcon name="search" />查询</el-button></div></div>
        <el-table :empty-text="appStore.dataCategory === 'business' ? '暂无已核实业务结算' : '当前条件暂无结算'" :data="rows" class="data-table">
          <el-table-column prop="orderNo" label="订单号" min-width="220"><template #default="{ row }"><div class="primary-cell"><strong>{{ row.orderNo }}</strong><DataCategoryTag :category="row.dataCategory" :reason="row.categoryReason" /></div></template></el-table-column>
          <el-table-column label="原始金额" width="125" align="right"><template #default="{ row }">{{ money(row.originalAmountCents) }}</template></el-table-column>
          <el-table-column label="调账净额" width="125" align="right"><template #default="{ row }"><span :class="row.adjustmentAmountCents < 0 ? 'amount-negative' : 'amount-positive'">{{ money(row.adjustmentAmountCents) }}</span></template></el-table-column>
          <el-table-column label="有效应收" width="130" align="right"><template #default="{ row }"><strong>{{ money(row.effectiveAmountCents) }}</strong></template></el-table-column>
          <el-table-column label="支付状态" min-width="145"><template #default="{ row }"><el-tag :type="row.paymentProvider === 'wechat' ? 'success' : 'warning'" effect="plain">{{ settlementStatus(row) }}</el-tag></template></el-table-column>
          <el-table-column label="结算时间" min-width="175"><template #default="{ row }">{{ shanghaiTime(row.settledAt) }}</template></el-table-column>
          <el-table-column label="操作" width="72"><template #default="{ row }"><el-button link type="primary" @click="openSettlement(row)">详情</el-button></template></el-table-column>
        </el-table>
        <div class="pagination-row"><span>共 {{ total }} 条</span><el-pagination v-model:current-page="query.page" :page-size="query.pageSize" :total="total" layout="prev, pager, next" @current-change="load()" /></div>
      </section>
      <section v-if="summary?.cash" class="panel cash-panel">
        <div class="panel-title"><h2><AppIcon name="coin-stack" />已记录微信收退款</h2><el-tag type="warning">未对账</el-tag></div>
        <el-alert v-if="summary.cash.truncated" title="记录超过统计上限，当前合计不完整，请按日期对账" type="error" :closable="false" />
        <div class="cash-metrics">
          <div><span>已记录微信收款</span><strong>{{ money(summary.cash.receivedFen) }}</strong><small>含押金及优惠券，未扣手续费</small></div>
          <div><span>已记录微信退款</span><strong>{{ money(summary.cash.refundedFen) }}</strong><small>微信成功结果</small></div>
          <div><span>退款处理中</span><strong>{{ money(summary.cash.pendingRefundFen) }}</strong><small>尚未确认到账</small></div>
          <div><span>支付订单净额</span><strong>{{ money(summary.cash.netReceivedFen) }}</strong><small>收款减成功退款，未扣手续费</small></div>
        </div>
        <div class="cash-reconciliation"><span>账单确认金额 <strong>{{ typeof summary.billConfirmedAmountCents === 'number' ? money(summary.billConfirmedAmountCents) : '—' }}</strong></span><span>待核查 {{ summary.cash.issueCount }} 项</span><small>最多展示200笔</small></div>
        <div class="acceptance-summary"><DataCategoryTag category="acceptance" /><strong>{{ summary.cash.acceptancePaymentCount || 0 }} 笔</strong><span>收款 {{ money(summary.cash.acceptanceReceivedFen || 0) }}</span><span>退款 {{ money(summary.cash.acceptanceRefundedFen || 0) }}</span></div>
        <el-table :data="summary.cash.records" empty-text="暂无微信收退款记录">
          <el-table-column label="分类" width="116"><template #default="{ row }"><DataCategoryTag :category="row.dataCategory" :reason="row.categoryReason" /></template></el-table-column>
          <el-table-column label="用途" min-width="140"><template #default="{ row }">{{ row.kind === 'payment_acceptance' ? '资金验收' : '用车收款记录' }}</template></el-table-column>
          <el-table-column label="付款人到账核对" min-width="150"><template #default="{ row }">{{ refundReceiptStatus(row as CashOrderRecord) }}</template></el-table-column>
          <el-table-column prop="outTradeNo" label="商户支付单号" min-width="190" />
          <el-table-column prop="tripId" label="行程ID" min-width="180" />
          <el-table-column prop="transactionId" label="微信交易号" min-width="190" />
          <el-table-column label="金额" width="110" align="right"><template #default="{ row }">{{ money(row.amountFen) }}</template></el-table-column>
          <el-table-column label="状态" width="120"><template #default="{ row }">{{ cashStatus(row.status) }}</template></el-table-column>
          <el-table-column label="退款记录" min-width="210"><template #default="{ row }"><div v-for="r in row.refunds" :key="r.refundNo">{{ r.refundNo }} / {{ r.wechatRefundId || '等待受理' }} · {{ money(r.amountFen) }} · {{ cashStatus(r.status) }}</div></template></el-table-column>
        </el-table>
      </section>
    </div>
  </PageDataState>

  <el-drawer v-model="drawerOpen" :title="props.localReadOnly ? '模拟结算详情' : '结算与调账流水'" size="600px" class="workspace-overlay" modal-class="workspace-modal-shade">
    <template #header="{ titleId, titleClass }"><h2 :id="titleId" :class="[titleClass, 'workspace-overlay-heading']"><AppIcon name="receipt" />{{ props.localReadOnly ? '模拟结算详情' : '结算与调账流水' }}</h2></template>
    <template v-if="selected">
      <div class="drawer-title-row"><div><p class="settlement-provider">{{ selected.paymentProvider === 'wechat' ? '微信关联结算' : '业务结算记录' }}</p><h2>{{ selected.orderNo }}</h2></div><el-tag type="info">{{ settlementStatus(selected) }}</el-tag></div>
      <p class="source-detail"><DataCategoryTag :category="selected.dataCategory" />{{ selected.categoryReason }}</p>
      <el-descriptions v-if="selected.fare || selected.simulationPaidCents !== undefined" title="行程计费明细" :column="2" border class="detail-descriptions">
        <template v-if="selected.fare">
          <el-descriptions-item label="时长费">{{ selected.fare.timeCents === null ? '未记录' : money(selected.fare.timeCents) }}</el-descriptions-item>
          <el-descriptions-item label="里程费">{{ selected.fare.distanceCents === null ? '未记录' : money(selected.fare.distanceCents) }}</el-descriptions-item>
          <el-descriptions-item label="临停费">{{ selected.fare.parkingCents === null ? '未记录' : money(selected.fare.parkingCents) }}</el-descriptions-item>
        </template>
        <el-descriptions-item v-if="selected.simulationPaidCents !== undefined" label="模拟行程实付">{{ money(selected.simulationPaidCents) }}</el-descriptions-item>
      </el-descriptions>
      <div class="finance-equation"><div><span>原始金额</span><strong>{{ money(selected.originalAmountCents) }}</strong></div><b>+</b><div><span>调账净额</span><strong>{{ money(selected.adjustmentAmountCents) }}</strong></div><b>=</b><div class="result"><span>有效应收</span><strong>{{ money(selected.effectiveAmountCents) }}</strong></div></div>
      <el-button v-if="!props.localReadOnly" type="primary" class="full-button" @click="startAdjustment"><AppIcon name="adjustment" />新增人工调账</el-button>
      <div v-if="!props.localReadOnly" class="subsection"><div class="subsection-head"><h3><AppIcon name="clock" />不可变流水</h3><span class="muted-text">{{ selected.adjustments?.length || 0 }} 条</span></div>
        <el-timeline v-if="selected.adjustments?.length" class="adjustment-list"><el-timeline-item v-for="item in selected.adjustments" :key="item.id" :timestamp="`${item.createdBy} · ${shanghaiTime(item.createdAt)}`" :type="item.type === 'reversal' ? 'warning' : item.amountCents < 0 ? 'success' : 'primary'"><div class="adjustment-item"><div><strong>{{ item.type === 'reversal' ? '反向撤销' : item.type === 'credit' ? '减免调账' : '补收调账' }} · {{ money(item.amountCents) }}</strong><p>{{ item.reason }}</p></div><el-button v-if="item.type !== 'reversal' && !isReversed(item)" link type="danger" @click="reverse(item)">撤销</el-button><el-tag v-else-if="isReversed(item)" type="info" size="small">已撤销</el-tag></div></el-timeline-item></el-timeline>
        <el-empty v-else description="暂无调账流水" :image-size="76" />
      </div>
    </template>
  </el-drawer>
  <el-dialog v-if="!props.localReadOnly" v-model="adjustOpen" title="新增人工调账" width="520px" class="workspace-overlay" modal-class="workspace-modal-shade">
    <template #header="{ titleId, titleClass }"><h2 :id="titleId" :class="[titleClass, 'workspace-overlay-heading']"><AppIcon name="adjustment" />新增人工调账</h2></template>
    <el-alert title="只追加，不覆盖" description="确认后保留原始结算，并生成不可编辑、不可删除的新流水。" type="warning" :closable="false" show-icon />
    <el-form label-position="top" class="dialog-form"><el-form-item label="调账类型"><el-radio-group v-model="form.type"><el-radio-button value="credit">减免</el-radio-button><el-radio-button value="charge">补收</el-radio-button></el-radio-group></el-form-item><el-form-item label="金额（元）"><el-input-number v-model="form.amountYuan" :min="0" :precision="2" :step="1" controls-position="right" style="width:100%" /></el-form-item><el-form-item label="调账原因"><el-input v-model="form.reason" type="textarea" :rows="3" maxlength="160" show-word-limit /></el-form-item></el-form>
    <div class="adjustment-preview"><span>调整前 {{ money(selected?.effectiveAmountCents || 0) }}</span><AppIcon name="arrow" /><strong :class="{ danger: previewCents < 0 }">调整后 {{ money(previewCents) }}</strong></div>
    <template #footer><el-button @click="adjustOpen=false">取消</el-button><el-button type="primary" :loading="saving" @click="submitAdjustment">下一步：二次确认</el-button></template>
  </el-dialog>
</template>
