<script setup lang="ts">
import ParkingBadge from '@/components/ParkingBadge.vue';
import { totalParking } from '@/utils/trip-progress';
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api';
import { useTelemetryClock } from '@/composables/useTelemetryClock';
import { useVisiblePolling } from '@/composables/useVisiblePolling';
import { useLatestRequest } from '@/composables/useLatestRequest';
import { useAppStore } from '@/stores/app';
import type { Order, OrderNote } from '@/types/domain';
import { money, orderStatusLabel, shanghaiTime } from '@/utils/format';
import AppIcon from '@/components/AppIcon.vue';
import DataCategoryTag from '@/components/DataCategoryTag.vue';
import CategoryBreakdown from '@/components/CategoryBreakdown.vue';
import { emptyCategoryTotals } from '@/utils/data-category';
import PageDataState from '@/components/PageDataState.vue';

const props = defineProps<{ localReadOnly?: boolean }>();
const emit = defineEmits<{ ready: [] }>();
const appStore = useAppStore();
const now = useTelemetryClock();
const requestState = useLatestRequest(20_000);
const orders = ref<Order[]>([]);
const total = ref(0);
const categoryTotals = ref(emptyCategoryTotals());
const query = reactive({ keyword: '', status: '', page: 1, pageSize: 10 });
const selected = ref<Order | null>(null);
const drawerOpen = ref(false);
let detailRequestId = 0;
const noteText = ref('');
const savingNote = ref(false);
const deletingNoteId = ref('');
const activeCount = computed(() => orders.value.filter((item) => item.status === 'active').length);
const completedCount = computed(() => orders.value.filter((item) => item.status === 'completed').length);
const scenicName = (id: string) => appStore.scenicAreas.find((item) => item.id === id)?.shortName || id;

async function load(mode: 'manual' | 'poll' = 'manual') {
  const scenicAreaId = appStore.selectedScenicAreaId;
  const dataCategory = appStore.dataCategory;
  const snapshot = { scenicAreaId, dataCategory, ...query };
  const result = await requestState.run(() => api.orders(snapshot), mode);
  if (!result.accepted || !result.data || scenicAreaId !== appStore.selectedScenicAreaId || dataCategory !== appStore.dataCategory) return;
  orders.value = result.data.items;
  total.value = result.data.total;
  categoryTotals.value = result.data.categoryTotals || emptyCategoryTotals();
  emit('ready');
}

function search() {
  query.page = 1;
  void load();
}

async function openOrder(value: unknown) {
  const order = value as Order;
  try {
    const category = appStore.dataCategory;
    const detailId = ++detailRequestId;
    const detail = await api.order(order.id);
    if (detailId !== detailRequestId || category !== appStore.dataCategory) return;
    if (order.scenicAreaId !== appStore.selectedScenicAreaId && appStore.selectedScenicAreaId !== 'all') return;
    selected.value = detail;
    drawerOpen.value = true;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '订单详情加载失败');
  }
}

async function saveNote() {
  if (props.localReadOnly || savingNote.value || deletingNoteId.value) return;
  if (!selected.value || noteText.value.trim().length < 2) {
    ElMessage.warning('请输入至少 2 个字的内部备注');
    return;
  }
  savingNote.value = true;
  requestState.invalidate();
  detailRequestId++;
  try {
    const original = selected.value;
    const result = await api.addOrderNote(original.id, noteText.value.trim());
    if (selected.value?.id !== original.id) return;
    selected.value = { ...result, dataCategory: original.dataCategory, categoryReason: original.categoryReason };
    noteText.value = '';
    ElMessage.success('内部备注已追加且不可覆盖');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '内部备注保存失败');
  } finally {
    savingNote.value = false;
  }
}

async function deleteNote(note: OrderNote) {
  const order = selected.value;
  if (props.localReadOnly || !order || deletingNoteId.value || savingNote.value) return;
  const scenicAreaId = appStore.selectedScenicAreaId;
  const category = appStore.dataCategory;
  deletingNoteId.value = note.id;
  try {
    await ElMessageBox.confirm(`删除后无法恢复。\n${note.content.slice(0, 80)}${note.content.length > 80 ? '…' : ''}`, '删除内部备注', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning',
      customClass: 'workspace-overlay workspace-confirm order-note-confirm',
    });
    if (selected.value?.id !== order.id || !drawerOpen.value || appStore.selectedScenicAreaId !== scenicAreaId || appStore.dataCategory !== category) return;
    requestState.invalidate();
    detailRequestId++;
    const result = await api.deleteOrderNote(order.id, note.id);
    if (appStore.selectedScenicAreaId !== scenicAreaId || appStore.dataCategory !== category) return;
    if (selected.value?.id === order.id) {
      selected.value = { ...result, dataCategory: order.dataCategory, categoryReason: order.categoryReason };
    }
    orders.value = orders.value.map(item => item.id === order.id ? { ...item, noteCount: result.noteCount } : item);
    ElMessage.success('内部备注已删除');
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error instanceof Error ? error.message : '内部备注删除失败，请重试');
  } finally {
    deletingNoteId.value = '';
  }
}

watch(() => [appStore.selectedScenicAreaId, appStore.dataCategory], () => {
  query.page = 1;
  detailRequestId++;
  selected.value = null;
  drawerOpen.value = false;
  orders.value = [];
  total.value = 0;
  requestState.reset();
  void load();
}, { immediate: true });

async function refreshVisible() {
  if (savingNote.value || Boolean(deletingNoteId.value) || requestState.initialLoading.value || requestState.refreshing.value) return;
  const scope = appStore.selectedScenicAreaId;
  const category = appStore.dataCategory;
  const selectedId = drawerOpen.value ? selected.value?.id : undefined;
  await load('poll');
  if (!selectedId || selected.value?.id !== selectedId || !drawerOpen.value || savingNote.value || Boolean(deletingNoteId.value)) return;
  if (scope !== appStore.selectedScenicAreaId || category !== appStore.dataCategory) return;
  const detailId = ++detailRequestId;
  try {
    const detail = await api.order(selectedId);
    if (detailId !== detailRequestId || selected.value?.id !== selectedId || !drawerOpen.value || savingNote.value || Boolean(deletingNoteId.value)) return;
    if (scope !== appStore.selectedScenicAreaId || category !== appStore.dataCategory) return;
    selected.value = detail;
  } catch {
    // Preserve the current detail while the next visible poll retries.
  }
}
useVisiblePolling(refreshVisible, 5_000);

</script>

<template>
  <PageDataState
    :initial-loading="requestState.initialLoading.value"
    :has-data="requestState.hasData.value"
    :error="requestState.error.value"
    :stale="requestState.isStale.value"
    :last-success-at="requestState.lastSuccessAt.value"
    @retry="load()"
  >
    <div class="page-stack">
      <section class="panel orders-query-panel">
        <div class="panel-toolbar">
          <div class="query-heading"><h2><AppIcon name="file-text" />订单查询</h2><span class="query-result">{{ total }} 条结果</span></div>
          <div class="toolbar-controls">
            <el-input v-model="query.keyword" aria-label="搜索订单" placeholder="订单号 / 车辆 / 手机" clearable style="width: 220px" @keyup.enter="search"><template #prefix><AppIcon name="search" /></template></el-input>
            <el-select v-model="query.status" aria-label="订单状态" placeholder="全部状态" clearable value-on-clear="" style="width: 132px" @change="search"><el-option label="全部状态" value="" /><el-option v-for="item in ['waiting_pickup','active','completed','cancelled','unknown']" :key="item" :label="orderStatusLabel[item]" :value="item" /></el-select>
            <el-button type="primary" :loading="requestState.refreshing.value" @click="search"><AppIcon name="search" />查询</el-button>
          </div>
        </div>
        <CategoryBreakdown :totals="categoryTotals" label="订单" />
        <el-table :empty-text="appStore.dataCategory === 'business' ? '暂无已核实业务订单' : '当前条件暂无订单'" :data="orders" class="data-table order-table">
          <el-table-column prop="orderNo" label="订单号" min-width="170"><template #default="{ row }"><div class="order-primary"><div class="primary-cell"><strong>{{ row.orderNo }}</strong><DataCategoryTag :category="row.dataCategory" :reason="row.categoryReason" /></div><small v-if="row.noteCount">{{ row.noteCount }} 条内部备注</small></div></template></el-table-column>
          <el-table-column v-if="appStore.selectedScenicAreaId === 'all'" label="景区" width="92"><template #default="{ row }">{{ scenicName(row.scenicAreaId) }}</template></el-table-column>
          <el-table-column prop="vehicleNo" label="车辆" width="105" />
          <el-table-column prop="userMasked" label="用户" width="115" />
          <el-table-column label="状态" width="130"><template #default="{ row }"><span :class="`order-state is-${row.status}`">{{ orderStatusLabel[row.status] }}</span><ParkingBadge :progress="row.tripProgress" :now="now" /></template></el-table-column>
          <el-table-column label="里程 / 时长" min-width="120"><template #default="{ row }">{{ row.distanceKm.toFixed(2) }} km<br><span class="table-secondary">{{ row.durationMinutes }} 分钟</span></template></el-table-column>
          <el-table-column label="有效金额" width="105" align="right"><template #default="{ row }"><strong>{{ money(row.effectiveAmountCents) }}</strong></template></el-table-column>
          <el-table-column label="创建时间" width="160"><template #default="{ row }">{{ shanghaiTime(row.createdAt) }}</template></el-table-column>
          <el-table-column label="操作" width="62"><template #default="{ row }"><el-button link type="primary" @click="openOrder(row)">详情</el-button></template></el-table-column>
        </el-table>
        <div class="pagination-row"><div class="pagination-summary"><span>共 {{ total }} 条</span><span><span>当前页进行中</span> {{ activeCount }} · <span>当前页已完成</span> {{ completedCount }}</span></div><el-pagination v-model:current-page="query.page" :page-size="query.pageSize" :total="total" layout="prev, pager, next" @current-change="load()" /></div>
      </section>
    </div>
  </PageDataState>

  <el-drawer v-model="drawerOpen" title="订单详情" size="560px" class="workspace-overlay" modal-class="workspace-modal-shade">
    <template #header="{ titleId, titleClass }"><h2 :id="titleId" :class="[titleClass, 'workspace-overlay-heading']"><AppIcon name="file-text" />订单详情</h2></template>
    <template v-if="selected"><div class="drawer-title-row"><div><h2>{{ selected.orderNo }}</h2></div><span :class="`order-state is-${selected.status}`">{{ orderStatusLabel[selected.status] }}</span><ParkingBadge :progress="selected.tripProgress" :now="now" /></div><p class="source-detail"><DataCategoryTag :category="selected.dataCategory" />{{ selected.categoryReason }}</p><el-descriptions :column="2" border class="detail-descriptions"><el-descriptions-item label="所属景区">{{ scenicName(selected.scenicAreaId) }}</el-descriptions-item><el-descriptions-item label="车辆">{{ selected.vehicleNo }}</el-descriptions-item><el-descriptions-item label="用户">{{ selected.userMasked }}</el-descriptions-item><el-descriptions-item label="金额">{{ money(selected.effectiveAmountCents) }}</el-descriptions-item><el-descriptions-item label="开始时间">{{ shanghaiTime(selected.startAt) }}</el-descriptions-item><el-descriptions-item label="结束时间">{{ shanghaiTime(selected.endAt) }}</el-descriptions-item><el-descriptions-item label="里程">{{ selected.distanceKm.toFixed(2) }} km</el-descriptions-item><el-descriptions-item label="累计停车">{{ totalParking(selected.tripProgress, now) }}</el-descriptions-item><el-descriptions-item label="时长">{{ selected.durationMinutes }} 分钟</el-descriptions-item></el-descriptions><div v-if="!props.localReadOnly" class="subsection"><div class="subsection-head"><h3><AppIcon name="message" />内部备注</h3><span class="muted-text">仅管理员可见</span></div><el-timeline v-if="!props.localReadOnly && selected.notes?.length" class="notes-timeline">
          <el-timeline-item
            v-for="note in selected.notes"
            :key="note.id"
            :timestamp="`${note.createdBy} · ${shanghaiTime(note.createdAt)}`"
            type="primary"
          >
            <div class="order-note-row">
              <span>{{ note.content }}</span>
              <el-button
                link
                type="danger"
                :loading="deletingNoteId === note.id"
                :disabled="Boolean(deletingNoteId && deletingNoteId !== note.id) || savingNote"
                @click="deleteNote(note)"
              >删除</el-button>
            </div>
          </el-timeline-item>
        </el-timeline><el-empty v-else description="暂无内部备注" :image-size="72" /></div><div v-if="!props.localReadOnly" class="note-compose"><el-input v-model="noteText" type="textarea" :rows="3" maxlength="300" show-word-limit placeholder="追加一条内部备注，保存后不覆盖历史内容" /><el-button type="primary" :loading="savingNote" :disabled="Boolean(deletingNoteId)" @click="saveNote">追加备注</el-button></div></template></el-drawer>
</template>
