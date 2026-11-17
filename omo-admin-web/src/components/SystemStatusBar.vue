<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import type { AppIconName } from '@/icons/registry';
import type { SystemHealth } from '@/types/domain';
import { relativeFreshness } from '@/utils/format';

const props = withDefaults(defineProps<{ health: SystemHealth | null; refreshing?: boolean }>(), { refreshing: false });
defineEmits<{ refresh: [] }>();
const icon = computed<AppIconName>(() => props.health?.level === 'healthy' ? 'check-circle' : props.health?.level === 'critical' ? 'x-circle' : 'warning');
const label = computed(() => props.health?.level === 'healthy' ? '基础服务正常' : props.health?.level === 'critical' ? '基础服务异常' : '基础服务待检查');
</script>

<template>
  <div class="system-bar" :class="`is-${health?.level || 'loading'}`" role="status" aria-live="polite">
    <div class="system-summary"><AppIcon :name="icon" /><strong :title="health?.summary">{{ health ? label : '状态检查中' }}</strong></div>
    <div class="system-meta" v-if="health"><span>{{ relativeFreshness(health.dataFreshnessAt) }}更新</span><span v-if="health.vehicleCommunication && (health.vehicleCommunication.offline || health.vehicleCommunication.unknown)">通信离线 {{ health.vehicleCommunication.offline }} · 未知 {{ health.vehicleCommunication.unknown }}</span><router-link to="/system">查看诊断</router-link><el-button text circle aria-label="刷新系统状态" :loading="refreshing" @click="$emit('refresh')"><AppIcon v-if="!refreshing" name="refresh" /></el-button></div>
  </div>
</template>
