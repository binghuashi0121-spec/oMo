import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RepositoryService } from '../database/repository.service';
import { aggregateHealth } from '../domain/rules';
import { communicationState } from '../domain/data-quality';
import type { DataCategoryFilter, DataScope, HealthLevel } from '../domain/models';

@Injectable()
export class SystemService {
  constructor(@Inject(RepositoryService) private readonly repository: RepositoryService, @Inject(ConfigService) private readonly config: ConfigService) {}

  private async mqttHealth(dataCategory?: DataCategoryFilter) {
    const checkedAt = new Date().toISOString();
    const url = this.config.get<string>('MQTT_BRIDGE_HEALTH_URL');
    const base = { key: 'mqtt', name: dataCategory ? 'MQTT Broker' : 'MQTT 网关', checkedAt };
    if (!url) return { ...base, level: 'degraded' as HealthLevel, message: '未配置同环境私有健康探针', configReady: null };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const token = this.config.get<string>('MQTT_BRIDGE_INTERNAL_TOKEN');
      const response = await fetch(url, { signal: controller.signal, headers: token ? { authorization: `Bearer ${token}` } : {} });
      const body: any = await response.json();
      if (!response.ok) return { ...base, level: 'critical' as HealthLevel, message: `健康接口返回 HTTP ${response.status}`, configReady: null };
      const configReady = typeof body?.cloudbase?.ready === 'boolean' ? body.cloudbase.ready : null;
      if (!dataCategory && !configReady) return { ...base, level: 'critical' as HealthLevel, message: 'MQTT 网关无法访问 CloudBase', configReady };
      return { ...base, configReady,
        level: (body?.mqtt?.connected ? 'healthy' : 'degraded') as HealthLevel,
        message: body?.mqtt?.connected ? (dataCategory ? '网关探针报告 Broker 已连接' : 'Broker 与 CloudBase 连接正常') : 'HTTP 可访问，但 MQTT Broker 已断开',
      };
    } catch (error) {
      return { ...base, level: 'degraded' as HealthLevel, configReady: null, message: error instanceof Error ? `健康探针失败：${error.message}` : '健康探针失败' };
    } finally { clearTimeout(timeout); }
  }

  async health(scenicAreaId: string, dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter) {
    const checkedAt = new Date().toISOString();
    const db = await this.repository.ping();
    const adminApi = { key: 'admin-api', name: 'Admin API', level: 'healthy' as HealthLevel,
      message: dataCategory ? '当前请求可达' : '响应正常', checkedAt };
    const cloudbase = { key: 'cloudbase', name: 'CloudBase 数据库', level: (db.ok ? 'healthy' : 'critical') as HealthLevel,
      message: db.ok ? (dataCategory ? '读取检查通过' : '读写探针正常') : db.message || '数据库读取失败', checkedAt, latencyMs: db.latencyMs };
    const mqtt = await this.mqttHealth(dataCategory);
    const gatewayConfig = { key: 'mqtt-config', name: '网关配置', checkedAt,
      level: (mqtt.configReady === true ? 'healthy' : 'degraded') as HealthLevel,
      message: mqtt.configReady === true ? 'CloudBase 必要配置已就绪' : mqtt.configReady === false ? 'CloudBase 必要配置未就绪' : '未取得配置就绪状态' };
    const scenicIds = scenicAreaId === 'all' ? (await this.repository.listScenicAreas(dataScope, dataCategory)).map(item => item.id) : [scenicAreaId];
    const vehicles = (await Promise.all(scenicIds.map(id => this.repository.listVehicles(id, dataScope, dataCategory)))).flat();
    const counts = { fresh: 0, delayed: 0, offline: 0, unknown: 0 };
    for (const vehicle of vehicles) counts[communicationState(dataCategory ? vehicle.communication?.reportedAt || null : vehicle.heartbeatAt)]++;
    const stale = counts.offline;
    const heartbeat = { key: 'heartbeat', name: '车辆通信', checkedAt,
      level: (stale ? stale === vehicles.length ? 'critical' : 'degraded' : counts.delayed || counts.unknown ? 'degraded' : 'healthy') as HealthLevel,
      message: dataCategory ? (vehicles.length ? `正常 ${counts.fresh} · 延迟 ${counts.delayed} · 离线 ${counts.offline} · 未知 ${counts.unknown}` : '当前分类无车辆')
        : stale ? `${stale} 台车辆超过 5 分钟未上报` : `${vehicles.length} 台车辆心跳正常` };
    const components = dataCategory ? [adminApi, cloudbase, mqtt, gatewayConfig] : [adminApi, cloudbase, mqtt, heartbeat];
    if (!dataCategory && dataScope !== 'live') {
      const commands = await this.repository.listCommands(scenicAreaId);
      const failures = commands.filter(item => Date.now() - new Date(item.createdAt).getTime() < 30 * 60_000 && ['failed', 'timed_out'].includes(item.status)).length;
      components.push({ key: 'commands', name: '模拟指令回执', checkedAt, level: failures ? 'degraded' : 'healthy',
        message: failures ? `近 30 分钟 ${failures} 条模拟指令失败或超时` : '近 30 分钟无失败' });
    }
    const level = aggregateHealth(components.map(item => item.level));
    const incidentComponents = dataCategory ? [...components, heartbeat] : components;
    const incidents = incidentComponents.filter(item => item.level !== 'healthy').map(item => ({
      id: item.key, title: `${item.name}异常`, level: item.level, occurredAt: checkedAt, detail: item.message,
      group: item.key === 'heartbeat' ? 'vehicle' as const : 'service' as const,
    }));
    return { level, summary: dataCategory
      ? level === 'healthy' ? '基础服务检查正常' : level === 'degraded' ? '基础服务存在待处理项' : '基础服务读取异常'
      : level === 'healthy' ? '全部核心服务运行正常' : level === 'degraded' ? '系统可用，但存在需要关注的异常' : '核心服务故障，请立即处理',
      checkedAt, dataFreshnessAt: checkedAt, components, incidents,
      ...(dataCategory ? { vehicleCommunication: { ...counts, total: vehicles.length, level: heartbeat.level, message: heartbeat.message } } : {}),
    };
  }
}
