# 鸥眸首批 CloudBase 迁移

从仓库根目录执行。以下演练只用合成记录，不读取账号配置或调用云服务。

```bash
node scripts/cloudbase/phase-one-migration/rehearsal.cjs
```

已有归档时，安装 MQTT Bridge 的锁定依赖，再离线校验集合、校验和、景区关联和测试标记。

```bash
npm --prefix omo-mqtt-bridge ci
node scripts/cloudbase/phase-one-migration/base-import.cjs <归档目录> --offline
```

需要重新导出时，用已授权的旧库账号登录 CloudBase CLI。指定旧库数据库名称和仓库外的私有空目录。导出工具只查询旧库，核对两轮读取和历史支付原归属。归档包含业务记录，应留在私有目录。

```bash
python3 scripts/cloudbase/phase-one-migration/capture-history.py <私有空目录> --source-database <旧库数据库名称>
```

`base-import.cjs` 的默认模式是 `--offline`。使用 `--target-dry-run` 或 `--apply` 需将 `OMO_PHASE1_AUTH_FILE` 指向公司 CloudBase CLI 的有效认证文件。目标环境从新 AppID 的开发配置派生。`--target-dry-run` 只对账。`--apply` 需要有效的真机会话和验收样本，仅写入有确定标识的景区和车辆，再读回核对。首批导入校验要求历史订单为零。导出仍会保留符合条件的旧订单和原支付归属，供历史查阅。
