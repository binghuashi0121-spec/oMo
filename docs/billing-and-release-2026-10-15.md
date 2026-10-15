# 计费证据与发布基线整改

日期：北京时间 2026-10-15。范围：问题 3（可核查计费）与问题 5（发布与交接）。本轮不启用真实收费，不部署、不续费，不覆盖既有工作区或混合提交既有修改。

以上为首次整改的历史范围。用户随后授权继续处理正式 Git 基线、依赖锁定、构建及测试环境部署；后续结果见 [发布准备与验收记录](release-readiness-2026-10-15.md)，不应将首次“未部署”状态当成当前状态。

## 计费的最终行为

真实订单在付款预占时固定供应方里程规则，在开始时保存起点采样。每次接受车辆遥测，在同一个数据库事务内保存车辆状态、计费样本和运行累计量。终点必须对应已落库样本。真实计费不使用手机增量里程。

新增 `trip_meter_samples`：以 runtimeId 与 sequence 为唯一关系，保存读数、设备时间、接收时间、字段、前一条摘要和本条摘要。集合仅允许后端读写，规格在 `deploy/payment/collections.json`，本轮尚未在云端创建。采样链与结算快照在正常业务入口只追加/一次生成；有数据库特权的操作者仍能改写，SHA256 不能证明供应方读数真实，也不能替代权限控制、备份和外部验收。

`trip_settlements.billingEvidence` 保存规则版本、起止时间、里程、逐次停车时间、起止采样、样本数/链摘要及所有整数分计算额。200 元封顶与现有费率保持不变。退款申请额与到账状态继续分开。

累计里程回退、非数字/空读数、超出合理速度的跳变、遥测间隔过长会将 runtime 标记为 `mileageInvalid` 并保留异常读数。后续恢复增长也不能自动清除。停车记录缺失起点、逆序、重叠或超出行程范围会拒绝自动结算。这些情况保留订单/资金/占用，待人工核查；本轮没有增加人工强行结算入口。

真实订单没有新版证据时不自动补造，进入人工核查。历史演示数据不回写；演示流程仍沿用原计价逻辑，不宣称其旧记录具备同等证据。

## 供应方必须补齐的资料

用户确认目前没有供应方确认资料。因此以下配置没有默认值，只有 `PAYMENT_ODOMETER_VERIFIED=true` 也不能收新押金：

| 配置 | 必须对应的实际证据 |
| --- | --- |
| PAYMENT_ODOMETER_FIELD | 固定 total_metre 或 odom_metre，不能中途切换 |
| PAYMENT_ODOMETER_MAX_SPEED_MPS | 含测量容差的最大合理里程增长速度，单位 m/s |
| PAYMENT_ODOMETER_MAX_GAP_MS | 可接受的设备采样最大间隔，单位 ms |
| PAYMENT_ODOMETER_EVIDENCE_REF | 经确认的供应方资料与实测验收记录的编号/位置，不含密钥 |

要求字段为累计米数、设备时间为 Unix 毫秒。当前自动结算对重启归零/回绕一律拒绝，未来支持必须新增经过验收的规则版本。上述阈值必须来自供应方资料与实测，不能复制测试中的合成阈值。

在授权实车上记录非零行驶、1.5 km 边界、超过 5 分钟停车、重启/掉线与恢复、两次重复结束。记录原始报文、样本导出、结算和参考测量；核对误差与重复结算。重启/掉线异常的验收目标是正确拦截，不是强行产生收费。

## 离线复算

从后端只读导出一笔结算与该 runtimeId 全部 `trip_meter_samples`，组成权限受限文件：

```json
{"settlement": {}, "samples": []}
```

```sh
npm run billing:replay -- .local-workspace/settlement-and-samples.json
```

工具不改数据库；核对证据版本、摘要、样本完整性/顺序/增长规则、时间和停车记录，再独立重算金额、封顶减免和应退额。缺记录、修改读数、金额不符均返回失败。复算通过不等于微信退款到账。今后费率变更须保留旧版本复算器，不能用新费率覆盖旧账单。

## 发布与交接流程

1. 修改完成后执行项目回归，记录日志。以独立目录生成源码快照，覆盖四个子项目与 scripts/docs/deploy，保存 Git HEAD/分支、工作区是否未提交、运行 Node 版本、文件 SHA256 和源码总摘要。排除依赖目录、构建产物、真实 .env、密钥、用户微信工具配置及本地备份；排除清单在 manifest 中。它是发布源码快照，不是整个磁盘或 Git 历史备份，也不包含云端运行配置。
2. 快照生成后可从 `source/` 恢复源码、锁文件与部署规格。用户 `project.config.json` / 私有配置另行保留，恢复时须重新核对 AppID、环境与打包设置。禁止覆盖原工作目录恢复。
3. 对快照执行哈希验证；用快照中的脚本、源码和锁文件构建候选，禁止再从活动工作区混入修改。新增文件、删文件或修改文件会使验证失败。
4. 发布前重新下载当前线上源码与配置、核对活动订单和流量，明确回退版本。支付候选工具支持历史 022 基线，或以既有已验证候选包作为基线并显式指定当前 staging 修订号；后一种方式会逐文件检查全部线上源码，不可强行套用旧源码。
5. 候选 manifest 保存源码快照摘要、原线上文件哈希、候选文件哈希和候选总摘要。必须先验证候选，随后部署；部署后重新下载，逐文件比较，并记录环境、服务、修订、100% 流量、配置证据摘要、验收证据摘要及回退版本。记录工具校验下载文件和提交的观察材料，不能自行证明下载来自云端或证明验收真实，需保留 CLI/控制台的实际证据。
6. 本地候选、源码匹配的部署观察、真机验收和正式发布分别记录，不根据一个成功状态推断其他状态。`deploy/staging/manifest.json` 是源码清单及初始部署模板，不能当作当前云端状态。

```sh
npm run release:snapshot -- create .local-workspace/releases/<唯一编号>/snapshot <说明>
npm run release:snapshot -- verify .local-workspace/releases/<唯一编号>/snapshot
node <snapshot>/source/scripts/payment/prepare-release.js <刚下载的线上022源码> <已核对的baseline> <新candidate目录> <snapshot>
# 后续版本使用上一次候选包及明确的线上修订号：
node <snapshot>/source/scripts/payment/prepare-release.js <刚下载的线上源码> <上次已验证candidate> <新candidate目录> <snapshot> mqtt-bridge-staging-024
npm run release:verify -- <candidate>
node scripts/release/release-record.js record <candidate> <部署后下载源码> <observation.json> <新record.json>
```

观察文件字段：`envId`、`service`、`revision`、`observedAt`（含时区）、`trafficPercent`（100）、`configurationEvidenceSha256`、`acceptanceEvidenceSha256`、`rollbackRevision`。证据文件应是实际受限保存的读回/验收记录；不要把完整凭据写进 manifest。写入记录不可覆盖旧文件。

Bridge 与 Admin API Docker 基础镜像已固定到仓库返回的多架构 SHA256，来源记录在 `deploy/release/base-images.json`。依赖继续使用 `npm ci` 与锁文件。本机没有 Docker，镜像构建尚未验证；云函数目录仍有未提供锁文件的包，跨机器依赖重建尚未全部验证，不能宣称所有组件已实现完全可复现构建。

支付处理函数可直接针对候选包回归：设置 `OMO_PAYMENT_SERVICE_UNDER_TEST` 为候选 `bridge/paymentService.js` 的绝对路径，再运行 `node --test omo-mqtt-bridge/test/payment-service.test.js`。这验证打包后的处理函数与 SDK 事务替身，不启动 MQTT，也不替代云端验收。

## Git 与环境后续事项

原有大规模未提交修改保持原样，本轮不做全仓库提交、reset 或强制覆盖。先保留准确源码快照，再按功能审查/提交，后续常规发布应采用明确 Git 提交和对应构建产物。本轮快照允许 `workspaceDirty=true`，用于保全现状，不应长期替代审查与版本提交。

10 月 15 日上一轮云端记录显示 staging 于 10 月 17 日 23:59:59 到期、自动续费关闭。本轮未重新查询或付费；仍需要核对当前套餐并决定续费/迁移。本地源码快照不能备份云数据库或避免环境到期。
