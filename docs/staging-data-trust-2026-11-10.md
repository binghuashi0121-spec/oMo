# staging 管理端数据可信度改造

本轮完成读取时的数据分类、车辆通信显示和统计口径调整。分类结果由原始记录及关联证据计算，当前历史记录中没有可认定为已核实业务的证据。所有分类保留在同一页面，默认显示全部。

## 数据口径

| 值 | 页面标签 | 依据 |
|---|---|---|
| business | 已核实业务 | 本轮未新增核实或自动认定入口，当前数据没有此类记录 |
| test | 测试 | 原始测试标记、演示景区、演示结算、项目专用模拟车辆或关联测试订单 |
| acceptance | 资金验收 | `kind=payment_acceptance` 或明确关联资金验收记录 |
| unverified | 待核实 | 缺少以上原始证据的历史记录，支付成功字段也不足以认定真实运营 |

归一化生成的 `isDemo`、`paymentProvider=demo` 等兼容字段不参与新分类。分类证据重叠时每条记录仍只计一次。原始测试证据优先，随后为验收证据，最后为待核实。

列表先按景区范围、搜索和业务状态缩小范围，计算分类数量及结算金额，随后按分类筛选并分页。返回的 `total` 是选中分类的结果数，`categoryTotals` 是应用分类筛选前的四类数量。结算 `categoryAmounts` 采用追加调账后的有效金额，单位为分。

总览车辆、订单和结算主指标仅计已核实业务。分类数量、其他类别结算金额及全部车辆通信数量并列呈现。切换分类影响最近订单及明细，主指标口径继续保持已核实业务。景区下拉独立显示当前管理员可访问的景区，超级管理员可访问全部景区。

## 车辆通信与数据质量

| 上报年龄 | 状态 |
|---|---|
| ≤60秒 | 正常 |
| ＞60秒且≤300秒 | 延迟 |
| ＞300秒 | 离线 |
| 缺失、无效或超过5秒超前容差 | 未知 |

有效时间依次取 `lastReportAt`、`heartbeatAt`、`lastMessageAt`、最近报文头时间。普通 `updatedAt` 和 `updateTime` 不作为新通信状态的依据。旧 `heartbeatAt` 字段的兼容格式保留，新页面统一使用 `communication.reportedAt`。

前端每秒计龄，失败轮询保留上次有效报文并继续更新通信状态。新报文到达后重新判断。离线或未知车辆的自有车辆图片灰显，选中外环继续保持橙色。业务状态保留，定位入口在通信异常时显示“查看上报位置”。

电量缺失或无效、速度单位未知时显示“—”。没有有效定位的车辆保留在列表并提示缺少定位，地图不生成该车辆的覆盖物。SDK 视角只在进入、切换景区和主动定位时调整，数据刷新、通信老化和覆盖物重绘保持视角。

路线读取通过 SDK 的 JSON 序列化恢复标准 GeoJSON。与初始化几何一致的线路标记为 `preset`，其余为 `unverified`，审核状态均为 `pending`。

## 主要代码文件

| 文件 | 内容 |
|---|---|
| `omo-admin-api/src/domain/data-quality.ts` | 原始来源分类、通信与遥测有效性 |
| `omo-admin-api/src/database/repository.service.ts` | 分类关联、筛选汇总、详情及 SDK 几何读取 |
| `omo-admin-api/src/business/overview.service.ts` | 已核实业务主指标及独立分类统计 |
| `omo-admin-api/src/business/finance.controller.ts` | 业务应收与分类金额 |
| `omo-admin-api/src/business/system.service.ts` | 服务探针与车队通信分组 |
| `omo-admin-web/src/api/real.ts`、`src/types/domain.ts` | 新读取参数及兼容类型 |
| `omo-admin-web/src/utils/telemetry.ts`、`src/composables/useTelemetryClock.ts` | 页面持续计龄与未知值显示 |
| `omo-admin-web/src/components/DataCategoryTag.vue`、`CategoryBreakdown.vue`、`DataCategorySelect.vue` | 分类标签、汇总及筛选 |
| `omo-admin-web/src/components/TencentMap.vue`、`src/views/MapView.vue` | 灰显最后位置、联动与详情 |
| `omo-admin-web/src/views/OverviewView.vue`、`OrdersView.vue`、`FinanceView.vue`、`SystemView.vue` | 各页新口径 |

## 读取接口兼容扩展

以下路径均位于 `/api/admin/v1`。

| 接口 | 新参数与返回 |
|---|---|
| GET `/scenic-areas` | 可选 `dataCategory` 启用分类元数据，景区注册表不按业务分类隐藏；增加 `routeSource`、`routeVerification` |
| GET `/map/vehicles` | 可选 `dataCategory`，数组结构保留；每辆增加分类、`communication`、`telemetryQuality` |
| GET `/orders` | 可选 `dataCategory`，增加分类及 `categoryTotals` |
| GET `/orders/:id` | 可选 `dataCategory`，使用相同分类与筛选规则 |
| GET `/finance/settlements` | 可选 `dataCategory`，增加 `categoryTotals`、`categoryAmounts` |
| GET `/finance/settlements/:id` | 可选 `dataCategory`，与列表一致 |
| GET `/overview` | 可选 `dataCategory`，新模式主指标只计已核实业务；增加 `dataBreakdown`、独立通信统计 |
| GET `/finance/summary` | 新模式业务应收只计已核实业务；增加分类汇总及 `billConfirmedAmountCents=null` |
| GET `/system/health` | 新模式基础服务 `level` 与 `vehicleCommunication` 分开；事件增加 `group` |

`dataCategory` 可为 `all/business/test/acceptance/unverified`。不传此参数的旧调用继续沿用 `dataScope` 行为。新版 Web 显式请求 `dataScope=all` 和分类参数。地图请求全部分类，再基于服务端分类结果结合当前搜索和业务状态筛选，保留原数组接口。

新分类请求在 CloudBase 空景区库时返回空注册表，读取错误直接报错，不回退预置景区。普通请求和旧 `dataScope=live` 的兼容性已有回归覆盖。

财务继续以已有微信支付、退款集合计算“已记录微信收退款”。分类筛选同步作用于父支付及关联退款，避免人为产生孤立退款。资金验收单独列示。缺少官方账单核对证据时标记“未对账”，账单确认金额为“—”。

诊断中 API 显示“当前请求可达”，数据库显示“读取检查通过”。网关 CloudBase 配置是否就绪与 Broker 是否连接分别展示。车辆通信异常独立于基础服务级别，事件时间统一标为“本次检测时间”。

## 2026-11-10 云端只读核对

以下是新分类实现读取 staging 原始数据的结果，核对时间约14:00（北京时间）。

| 对照项 | 结果 |
|---|---|
| 订单 | 49条，测试7条，待核实42条，已核实业务0条，资金验收0条 |
| 结算 | 6条，全部测试，合计6600分，即¥66.00 |
| 车辆 | `OMO_0008` 为待核实，业务可用，通信离线 |
| 最近上报 | 2026-11-09 22:23:58（北京时间） |
| 遥测质量 | 电量有效，速度未知，最后位置有效 |
| 当前路线 | 天马山5点预置路线，待审核 |
| 微信收退款记录 | 支付、退款记录合计均为0，尚无官方账单核对结果 |

本轮云端业务数据检查全部使用读取操作，分类不回填数据库。

## 验证

- 管理 API 60项单元与接口回归通过，包含49条快照、分类继承、重叠证据去重、筛选分页、空库和读取失败、GeoJSON、时间边界、无效时间及未知遥测。
- Web 41项回归通过，覆盖通信持续计龄、新报文恢复、SDK 灰显、无定位覆盖物排除、刷新视角保持，以及原有登录、图标与请求行为。
- Edge 隔离环境完成本地真实 API 登录及首次改密、总览、地图、订单分类筛选、财务空分组与未对账、诊断、退出的路径测试。
- 现有地图与管理端15个端到端场景通过。因新异常规则同时包含延迟和离线，原单车异常断言已调整为两车并复跑通过。
- 前后端构建通过。Web 仍有既有 ECharts 大分包和依赖注释构建提示。
- 1440×900及1280×720截图位于 `.oil-ui/data-trust-2026-11-10/`。截图采用本地隔离夹具，文件名包含 `isolated`，用于界面与交互验收。
- 当前已登录 Edge 页触发工具访问限制，人工 staging 浏览器走查受阻。云端业务核对使用只读数据库读取，SDK 投影及标记行为使用隔离测试验证。

## staging 发布及本地入口

管理 API 以实施时活动版本 `admin-api-staging-012` 源码为基线，仅合入本轮11个读取、分类与诊断源文件。原托管静态页面和其他源码逐文件保留。

候选构建与59项原有及新增回归通过后，以零流量灰度创建 `admin-api-staging-013`。核对环境变量、访问范围、端口、实例数量、网络配置与原活动版本一致后切换到100%流量，发布任务已完成。上线后的额外现金分类关联回归在相同源码上通过，管理 API 回归总数为60项。

staging 存活接口返回200，未登录读取受保护订单接口返回401。本地 Web 与代理存活检查均返回200，本地新版页面入口为 `http://localhost:4173`。

## 预置路线显示调整

2026-11-10 按界面反馈移除 Web 地图中的预置路线线条、柔光和沿线扫光，同时移除地图上的“预置路线 · 待审核”提示。SDK 和未连接底图时的位置示意均只绘制车辆位置，首次视角及主动定位按车辆位置取景。原始路线元数据继续由读取接口返回，当前页面不将其绘制为行驶轨迹。

## 后续材料

正式线路导入需要景区确认的可行驶路线、坐标系和审核依据。账单确认金额需要微信官方账单及核对结果。历史待核实记录的核实入口进入下一阶段。
