<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import AppIcon from '@/components/AppIcon.vue';
import PageDataState from '@/components/PageDataState.vue';
import { useLatestRequest } from '@/composables/useLatestRequest';
import { useAppStore } from '@/stores/app';
import type { HistoricalOrder, HistoricalOrderQuery } from '@/types/domain';
import { money, orderStatusLabel } from '@/utils/format';

const emit = defineEmits<{ ready: [] }>();
const appStore = useAppStore();
const listRequest = useLatestRequest();
const detailRequest = useLatestRequest();
const filters = reactive({ keyword: '', scenicAreaId: '', from: '', to: '' });
const filterError = ref('');
const orders = ref<HistoricalOrder[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
let requestedPage = 1;
let appliedFilters: HistoricalOrderQuery = {};

const drawerOpen = ref(false);
const selectedId = ref('');
const selected = ref<HistoricalOrder | null>(null);
const archivedSites = reactive(new Map<string, string | undefined>());
const scenicOptions = computed(() => {
  const sites = new Map(appStore.scenicAreas.map((area) => [area.id, area.name]));
  for (const [id, name] of archivedSites) sites.set(id, name || sites.get(id) || id);
  return sites;
});

const endTimeFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
});
const paymentLabels: Record<string, string> = { paid: '已支付', pending_payment: '待支付', refunded: '已退款', success: '成功' };
const refundLabels: Record<string, string> = { none: '无退款', success: '已退款', refunded: '已退款', processing: '退款处理中' };

function statusLabel(value: string | undefined, labels: Record<string, string>) {
  if (!value) return '未知';
  const key = value.toLowerCase();
  return Object.hasOwn(labels, key) ? labels[key] : value;
}

function scenicName(id: string, name?: string) {
  return name || scenicOptions.value.get(id) || id;
}

function dateTime(value?: string) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? endTimeFormatter.format(time) : '未知';
}

function amount(cents?: number, currency?: string) {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '未知';
  if (currency === 'CNY') return money(cents);
  return `${(cents / 100).toFixed(2)} ${currency || '币种未知'}`;
}

async function load(targetPage = requestedPage) {
  requestedPage = targetPage;
  const snapshot = { ...appliedFilters, page: targetPage, pageSize };
  const result = await listRequest.run(() => api.historicalOrders(snapshot));
  if (!result.accepted) return;
  if (result.data) {
    orders.value = result.data.items;
    total.value = result.data.total;
    page.value = result.data.page;
    for (const order of orders.value) {
      if (order.scenicAreaName || !archivedSites.has(order.scenicAreaId)) {
        archivedSites.set(order.scenicAreaId, order.scenicAreaName);
      }
    }
  }
  emit('ready');
}

function search() {
  if (filters.from && filters.to && filters.from > filters.to) {
    filterError.value = '起始日期不能晚于截止日期';
    return;
  }
  filterError.value = '';
  appliedFilters = {
    keyword: filters.keyword.trim() || undefined,
    scenicAreaId: filters.scenicAreaId?.trim() || undefined,
    from: filters.from || undefined,
    to: filters.to || undefined,
  };
  drawerOpen.value = false;
  clearDetail();
  void load(1);
}

async function loadDetail() {
  if (!selectedId.value) return;
  const id = selectedId.value;
  const result = await detailRequest.run(() => api.historicalOrder(id));
  if (result.accepted && result.data) selected.value = result.data;
}

function openOrder(id: string) {
  clearDetail();
  selectedId.value = id;
  drawerOpen.value = true;
  void loadDetail();
}

function clearDetail() {
  detailRequest.reset();
  selectedId.value = '';
  selected.value = null;
}

onMounted(() => void load());
</script>

<template>
  <PageDataState
    :initial-loading="listRequest.initialLoading.value"
    :has-data="listRequest.hasData.value"
    :error="listRequest.error.value"
    :last-success-at="listRequest.lastSuccessAt.value"
    @retry="load()"
  >
    <div class="page-stack">
      <section class="panel orders-query-panel">
        <div class="panel-toolbar history-toolbar">
          <div class="query-heading"><h2><AppIcon name="file-text" />归档订单查询</h2><span class="query-result">{{ total }} 条结果</span></div>
          <form class="toolbar-controls history-filters" @submit.prevent="search">
            <el-input v-model="filters.keyword" aria-label="搜索历史订单" placeholder="订单号 / 车辆" maxlength="80" clearable class="history-keyword">
              <template #prefix><AppIcon name="search" /></template>
            </el-input>
            <el-select v-model="filters.scenicAreaId" aria-label="历史订单景区" placeholder="全部景区" filterable allow-create clearable :value-on-clear="''" class="history-site">
              <el-option v-for="[id, label] in scenicOptions" :key="id" :label="label" :value="id" />
            </el-select>
            <div class="history-date-range" role="group" aria-label="订单结束日期（北京时间）">
              <span class="muted-text">结束日期</span>
              <el-date-picker v-model="filters.from" aria-label="结束日期起始日" type="date" value-format="YYYY-MM-DD" placeholder="起始日期" class="history-date" />
              <el-date-picker v-model="filters.to" aria-label="结束日期截止日" type="date" value-format="YYYY-MM-DD" placeholder="截止日期" class="history-date" />
            </div>
            <el-button type="primary" native-type="submit" :loading="listRequest.refreshing.value"><AppIcon name="search" />查询</el-button>
          </form>
        </div>
        <el-alert v-if="filterError" :title="filterError" type="warning" :closable="false" />
        <el-table :data="orders" row-key="id" empty-text="当前条件暂无历史订单" class="data-table order-table">
          <el-table-column label="订单号" min-width="170"><template #default="{ row }"><div class="primary-cell"><strong>{{ row.orderNo }}</strong></div></template></el-table-column>
          <el-table-column label="景区" min-width="110"><template #default="{ row }">{{ scenicName(row.scenicAreaId, row.scenicAreaName) }}</template></el-table-column>
          <el-table-column label="车辆" min-width="95"><template #default="{ row }">{{ row.vehicleNo || '未知' }}</template></el-table-column>
          <el-table-column label="状态" width="95"><template #default="{ row }"><span :class="`order-state is-${row.status}`">{{ statusLabel(row.status, orderStatusLabel) }}</span></template></el-table-column>
          <el-table-column label="实付金额" width="110" align="right"><template #default="{ row }">{{ amount(row.paidAmountCents, row.currency) }}</template></el-table-column>
          <el-table-column label="退款金额" width="110" align="right"><template #default="{ row }">{{ amount(row.refundedAmountCents, row.currency) }}</template></el-table-column>
          <el-table-column label="结束时间" width="165"><template #default="{ row }">{{ dateTime(row.endAt) }}</template></el-table-column>
          <el-table-column label="详情" width="65"><template #default="{ row }"><el-button link type="primary" :aria-label="`查看订单 ${row.orderNo} 详情`" @click="openOrder(row.id)">查看</el-button></template></el-table-column>
        </el-table>
        <div class="pagination-row">
          <span>共 {{ total }} 条</span>
          <el-pagination :current-page="page" :page-size="pageSize" :total="total" layout="prev, pager, next" @update:current-page="load" />
        </div>
      </section>
    </div>
  </PageDataState>

  <el-drawer v-model="drawerOpen" title="历史订单详情" size="min(560px, 100%)" class="workspace-overlay" modal-class="workspace-modal-shade" @close="clearDetail">
    <template #header="{ titleId, titleClass }"><h2 :id="titleId" :class="[titleClass, 'workspace-overlay-heading']"><AppIcon name="file-text" />历史订单详情</h2></template>
    <PageDataState :initial-loading="detailRequest.initialLoading.value" :has-data="detailRequest.hasData.value" :error="detailRequest.error.value" @retry="loadDetail">
      <template v-if="selected">
        <div class="drawer-title-row">
          <div><h2>{{ selected.orderNo }}</h2></div>
          <span :class="`order-state is-${selected.status}`">{{ statusLabel(selected.status, orderStatusLabel) }}</span>
        </div>
        <el-descriptions :column="2" border class="detail-descriptions">
          <el-descriptions-item label="所属景区">{{ scenicName(selected.scenicAreaId, selected.scenicAreaName) }}</el-descriptions-item>
          <el-descriptions-item label="车辆">{{ selected.vehicleNo || '未知' }}</el-descriptions-item>
          <el-descriptions-item label="开始时间">{{ dateTime(selected.startAt) }}</el-descriptions-item>
          <el-descriptions-item label="结束时间">{{ dateTime(selected.endAt) }}</el-descriptions-item>
          <el-descriptions-item label="支付状态">{{ statusLabel(selected.paymentStatus, paymentLabels) }}</el-descriptions-item>
          <el-descriptions-item label="退款状态">{{ statusLabel(selected.refundStatus, refundLabels) }}</el-descriptions-item>
          <el-descriptions-item label="实付金额">{{ amount(selected.paidAmountCents, selected.currency) }}</el-descriptions-item>
          <el-descriptions-item label="退款金额">{{ amount(selected.refundedAmountCents, selected.currency) }}</el-descriptions-item>
        </el-descriptions>
      </template>
    </PageDataState>
  </el-drawer>
</template>

<style scoped>
.history-toolbar, .history-filters { flex-wrap: wrap; }
.history-keyword { width: 180px; }
.history-site { width: 150px; }
.history-date-range { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.history-date-range .history-date { width: 137px; }
</style>
