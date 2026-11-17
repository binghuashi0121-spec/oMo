<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { api, isMockMode } from '@/api';
import { useLatestRequest } from '@/composables/useLatestRequest';
import { useVisiblePolling } from '@/composables/useVisiblePolling';
import { useAppStore } from '@/stores/app';
import AppIcon from '@/components/AppIcon.vue';
import type { AppIconName } from '@/icons/registry';
import HealthBadge from '@/components/HealthBadge.vue';
import PageDataState from '@/components/PageDataState.vue';
import type { HealthLevel, VehicleCommand } from '@/types/domain';
import { commandKeyLabel, commandStatusLabel, hasDefinedLatency, shanghaiTime } from '@/utils/format';

const emit = defineEmits<{ ready: [] }>();
const appStore = useAppStore();
const requestState = useLatestRequest(90_000);
const commands = ref<VehicleCommand[]>([]);
const health = computed(() => appStore.health);
const componentIcons: Record<string, AppIconName> = { 'admin-api': 'monitor', cloudbase: 'layers', mqtt: 'link', 'mqtt-config': 'settings', heartbeat: 'activity', commands: 'receipt' };
const healthyCount = computed(() => health.value?.components.filter((item) => item.level === 'healthy').length || 0);

function commandTagType(status: string) {
  return status === 'acked' ? 'success' : ['timed_out', 'failed'].includes(status) ? 'danger' : status === 'pending' ? 'info' : 'primary';
}

function incidentAdvice(title: string, level: HealthLevel) {
  if (/数据库/.test(title)) return '建议检查 CloudBase 探针、访问权限与最近错误日志。';
  if (/车辆通信|心跳/.test(title)) return '核对车辆电源、网络与最后报文时间。';
  if (/MQTT/.test(title)) return '建议检查网关连接、Broker 状态及私有链路健康度。';
  return level === 'critical' ? '建议立即检查核心依赖并暂停高风险运营操作。' : '建议核对对应组件状态和最近一次成功时间。';
}

async function load() {
  if (requestState.initialLoading.value || requestState.refreshing.value) return;
  const scenicAreaId = appStore.selectedScenicAreaId;
  const category = appStore.dataCategory;
  const result = await requestState.run(() => Promise.all([
    api.systemHealth(scenicAreaId, category),
    isMockMode ? api.vehicleCommands(scenicAreaId) : Promise.resolve([]),
  ]));
  if (!result.accepted || !result.data || scenicAreaId !== appStore.selectedScenicAreaId || category !== appStore.dataCategory) return;
  appStore.health = result.data[0];
  commands.value = result.data[1];
  emit('ready');
}

async function scenario(level: HealthLevel) {
  if (!api.setMockHealthScenario) return;
  appStore.health = await api.setMockHealthScenario(level);
  ElMessage.success(`已切换为${level === 'healthy' ? '健康' : level === 'degraded' ? '降级' : '故障'}演示状态`);
}

watch(() => [appStore.selectedScenicAreaId, appStore.dataCategory], () => {
  commands.value = [];
  requestState.reset();
  void load();
}, { immediate: true });

useVisiblePolling(load, 30_000);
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
    <div class="page-stack diagnostic-page">
      <div class="diagnostic-summary-grid">
        <section class="panel system-hero" :class="`is-${health?.level || 'degraded'}`" aria-live="polite">
          <div class="panel-title"><h2><AppIcon name="monitor" />基础服务</h2><el-button text :loading="requestState.refreshing.value" aria-label="刷新诊断" @click="load"><AppIcon name="refresh" />刷新</el-button></div>
          <div class="service-summary-body"><div class="health-score"><strong>{{ healthyCount }}<small>/{{ health?.components.length || 0 }}</small></strong><span>检查通过</span></div><div class="service-summary-copy"><h2>{{ health?.summary || '正在聚合系统状态' }}</h2><small>本次检测时间 {{ shanghaiTime(health?.checkedAt) }}</small></div></div>
        </section>
        <section class="panel communication-panel vehicle-communication-panel">
          <div class="panel-title"><h2><AppIcon name="chart" />车辆通信</h2><router-link to="/map">查看车辆<AppIcon name="arrow" /></router-link></div>
          <template v-if="health?.vehicleCommunication"><div class="communication-summary"><span>正常 <strong>{{ health.vehicleCommunication.fresh }}</strong></span><span>延迟 <strong>{{ health.vehicleCommunication.delayed }}</strong></span><span>离线 <strong>{{ health.vehicleCommunication.offline }}</strong></span><span>未知 <strong>{{ health.vehicleCommunication.unknown }}</strong></span></div><p class="communication-rule">{{ health.vehicleCommunication.total }} 台车辆 · 超过1分钟延迟，超过5分钟离线</p></template>
          <p v-else class="muted-text communication-rule">尚未取得通信统计</p>
        </section>
      </div>
      <section v-if="isMockMode" class="panel"><div class="demo-scenario"><div><strong>模拟状态</strong><span>仅影响演示数据</span></div><el-button-group><el-button type="success" plain @click="scenario('healthy')">健康</el-button><el-button type="warning" plain @click="scenario('degraded')">降级</el-button><el-button type="danger" plain @click="scenario('critical')">故障</el-button></el-button-group></div></section>
      <h2 class="diagnostic-section-title">基础服务检查</h2>
      <section v-if="health" class="health-grid" :style="{ '--health-columns': Math.min(4, health.components.length) }">
        <article v-for="component in health.components" :key="component.key" class="health-card" :class="`is-${component.level}`">
          <div class="health-card-head"><span class="health-component-icon" aria-hidden="true"><AppIcon :name="componentIcons[component.key] || 'monitor'" /></span><HealthBadge :level="component.level" /></div>
          <h3>{{ component.name }}</h3><p>{{ component.message === 'Broker 已断开，HTTP 仍可访问' ? 'Broker 断开，HTTP 可访问' : component.message }}</p>
          <div class="health-card-foot"><small>{{ shanghaiTime(component.checkedAt) }}</small><span v-if="hasDefinedLatency(component.latencyMs)">{{ component.latencyMs }} ms</span></div>
        </article>
      </section>
      <section class="two-column" :class="{ 'system-readonly': !isMockMode }">
        <article class="panel diagnostic-events">
          <div class="panel-title"><h2><AppIcon name="warning" />当前事件</h2><span>{{ health?.incidents.length || 0 }} 项</span></div>
          <div v-if="health?.incidents.length" class="incident-list">
            <div v-for="incident in health.incidents" :key="incident.id" class="incident-item" :class="`is-${incident.level}`">
              <HealthBadge :level="incident.level" />
              <div>
                <strong>{{ incident.title }}</strong>
                <details class="incident-followup">
                  <summary>详情与建议</summary>
                  <p>{{ incident.detail.replace('这是第一期原型的异常演示数据', '演示数据') }}</p>
                  <p>{{ incidentAdvice(incident.title, incident.level) }}</p>
                </details>
                <small>本次检测时间 {{ shanghaiTime(incident.occurredAt) }}</small>
              </div>
            </div>
          </div>
          <div v-else class="command-empty workspace-empty compact-empty"><span class="workspace-empty-graphic" aria-hidden="true"><AppIcon name="check-circle" /></span><span>当前没有系统事件</span></div>
        </article>
        <article v-if="isMockMode" class="panel"><div class="panel-title"><h2><AppIcon name="receipt" />模拟指令回执</h2><el-tag type="warning">模拟</el-tag></div><el-table :data="commands.slice(0,6)" size="small" empty-text="尚无模拟指令"><el-table-column label="指令" min-width="130"><template #default="{ row }">{{ commandKeyLabel[row.commandKey] || row.commandKey }}</template></el-table-column><el-table-column prop="vehicleId" label="车辆" min-width="110" /><el-table-column label="状态" width="105"><template #default="{ row }"><el-tag :type="commandTagType(row.status)" size="small">{{ commandStatusLabel[row.status] || row.status }}</el-tag></template></el-table-column><el-table-column label="时间" width="155"><template #default="{ row }">{{ shanghaiTime(row.updatedAt) }}</template></el-table-column></el-table></article>
      </section>
      <details class="panel diagnostic-rules"><summary><AppIcon name="info" />状态判定规则</summary><div class="rule-grid"><div><b>健康</b><span>当前 API 请求可达、数据库读取检查通过、Broker 报告已连接，网关配置就绪。</span></div><div><b>降级</b><span>基础服务有待检查项，车辆通信单独呈现。</span></div><div><b>故障</b><span>数据库读取或私有健康接口失败，需检查对应服务。</span></div></div></details>
    </div>
  </PageDataState>
</template>
