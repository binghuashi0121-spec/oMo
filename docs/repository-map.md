# 鸥眸景区共享车 · 仓库导航

[项目首页](../README.md) · [开发计划](../总的计划.md) · [验收记录](development-progress-plan.md) · [服务器专项](server-architecture-plan.md)

![应用、工具与演练入口](repository-map.svg)

## 按要改的功能找代码

| 要改什么 | 从这里开始 | 相关代码与边界 |
| --- | --- | --- |
| 首页、扫码入口、登录弹窗 | [首页逻辑](../omo-mini-program/pages/shouye2/shouye2.js) 和 [模板](../omo-mini-program/pages/shouye2/shouye2.wxml) | [应用启动](../omo-mini-program/app.js) 与 [运行环境选择](../omo-mini-program/config/environments.js) 决定调用目标 |
| 微信手机号登录 | [云函数入口](../omo-mini-program/cloudfunctions/loginWithPhone/index.js) 与 [手机号处理](../omo-mini-program/cloudfunctions/loginWithPhone/wechatPhoneLogin.js) | 新预览调用名为 `loginWithPhonePg`，操作名为 `wechatPhoneLogin`。源码目录名为 `loginWithPhone` |
| 游客用车页面 | [确认用车](../omo-mini-program/pages/querenyongche1/) → [等待取车](../omo-mini-program/pages/dengdaiquche/) → [行程中](../omo-mini-program/pages/jinhangzhong/) → [明细](../omo-mini-program/pages/mingxi/) | [普通接口](../omo-mini-program/utils/bridgeApi.js) 和 [扫码演练覆盖文件](../scripts/cloudbase/scan-ride-preview/) 分开维护 |
| 订单列表、财务、历史订单 | [Web 页面](../omo-admin-web/src/views/) → [请求实现](../omo-admin-web/src/api/real.ts) → [业务控制器](../omo-admin-api/src/business/) | [数据访问](../omo-admin-api/src/database/) 决定数据来源。[历史订单](../omo-admin-api/src/database/historical-orders.repository.ts) 限超级管理员只读 |
| 改计费公式 | [计费源文件](../omo-mini-program/utils/tripPricing.js) | [同步脚本](../scripts/sync-trip-pricing.js) 把规则复制到 Bridge 与 `endTrip`，独立 Park [行程模块](../omo-admin-api/src/park/trip.ts) 直接引用源文件 |
| 查真实支付、退款与账单 | [租赁支付](../omo-mqtt-bridge/paymentService.js)、[独立收银台](../deploy/payment/device-acceptance/)、[内部服务](../deploy/payment/internal-service/) | [商户账单核对](../scripts/payment/reconcile-bill.js) 与 [行程计费复算](../scripts/payment/replay-settlement.js) 的数据来源不同 |
| 车辆指令、位置、回执 | [Bridge 入口](../omo-mqtt-bridge/app.js)、[行程网关](../omo-mqtt-bridge/tripGateway.js) | 先查 [MQTT 运行限制](../omo-mqtt-bridge/mqttRuntimePolicy.js) 和 [协议](../omo-mqtt-bridge/protocolEnvelope.js)。[虚拟车内核](../omo-mqtt-bridge/vehicleSimulatorCore.js) 可离线复用 |
| 数据库迁移、集合、索引 | [首批迁移说明](../scripts/cloudbase/phase-one-migration/README.md) 与 [管理 API 模型](../omo-admin-api/cloudbase/schema/) | [索引定义](../scripts/cloudbase/index-specs.json) 要结合使用它的脚本和目标环境核对。仓库中的导入样例无法证明线上数据范围 |

## 一笔订单经过哪些模块

下图按调用关系区分现有接口、云端专项预览和本机演练。不同模式可以共用页面和计费规则。核对订单前，先确认启动入口和数据源。

```mermaid
flowchart TB
  subgraph cloud["新环境专项预览与同单查询"]
    P["游客端 · 独立开发预览"] --> L["微信手机号登录"]
    P --> R["模拟订单或扫码行程云函数"]
    P --> C["独立收银台"]
    C --> W["微信支付"]
    W -->|通知与查询结果| C
    L --> D[("目标 CloudBase")]
    R --> D
    C --> D
    V["运营 Web"] --> A["NestJS 管理 API"]
    A -->|选用 cloudbase 驱动| D
    A -->|默认 memory 驱动| M[("本进程样例数据")]
  end
  subgraph bridge["常规用车代码"]
    H["小程序 bridgeApi"] --> B["MQTT Bridge"]
    B --> T["行程、计费和支付"]
    B <--> Q["配置指定的 MQTT Broker"]
  end
  subgraph local["本机模拟 · 实扣为零"]
    U["开发者工具、驾驶控制台、只读运营页"] --> S["桌面模拟器"]
    U --> K["Park 本机试点"]
    S --> F[("本机场景与归档")]
    K --> SQL[("本机 SQLite")]
  end
```

**同一页面看到不同订单时**，先看 [Web API 选择逻辑](../omo-admin-web/src/api/index.ts) 和 [后端数据驱动](../omo-admin-api/src/database/repository.service.ts)。普通管理 API 默认使用内存，选择 `DATA_DRIVER=cloudbase` 才会按指定环境连接。模拟器复用 Web 的订单与财务页面，通过 [本机 API](../scripts/desktop-simulator/ui/admin-api.js) 读场景数据。跨场景、跨数据库的订单不会自动同步。

## 五种容易混淆的入口

| 目的 | 入口 | 数据和限制 |
| --- | --- | --- |
| 普通小程序 | [小程序主工程](../omo-mini-program/project.config.json) | 仍保留原 AppID。新 AppID 的开发版和体验版使用单独的环境选择逻辑，正式环境配置待完成 |
| 新 AppID 专项预览 | [组装脚本](../scripts/cloudbase/phase-one-simulation-preview/assemble.cjs) | 默认生成模拟订单预览，`--ride` 生成首页扫码预览，`--cashier` 生成独立收银台预览。分别对应 `phaseOneSimulationPg`、`scanRideSimulationPg`、`deviceCashierAcceptance`。收银台涉及真实资金，需单独授权 |
| 桌面单车 | [模拟器](../scripts/desktop-simulator/start.js) · `npm run sim:open` | [操作手册](desktop-vehicle-simulator.md)。本机控制台、只读 Web 和游客端分别用 64561、64562、64563，支持归档复算 |
| Park 本机三端 | [试点入口](../omo-admin-api/scripts/park-pilot/start.cjs) · `npm run park:open` | [操作手册](park-pilot.md)。使用 64601、64602、64603 及本机 SQLite，适合争车、断网、重启与同单恢复 |
| Park 独立服务 | [独立运行入口](../omo-admin-api/src/park/runtime.ts) · `npm run server:check` | 命令只做离线构建与隔离测试。[管理 API 的 AppModule](../omo-admin-api/src/app.module.ts) 没有加载 Park。真实身份、目标 PG 事务和部署均待验证 |

## 目录树

下面列出根目录全部入口和各子项目的主要目录。图片、逐页文件、依赖锁和其他配置可以从对应目录继续展开。需要逐文件核对时，在仓库根目录执行 `git -c core.quotePath=false ls-tree -r --name-only HEAD`。

```text
oMo/
├── omo-mini-program/                   游客端
│   ├── app.js · app.json · app.wxss    启动、页面注册和全局样式
│   ├── pages/                          首页、登录、用车、明细、个人中心等
│   ├── components/ · styles/ · pictures/
│   ├── config/ · utils/                环境、业务调用、计费和地图
│   ├── cloudfunctions/                 登录、身份、行程等云函数
│   ├── database_import/ · .cloudbase/  导入文件与开发配置
│   └── tests/                          小程序与预览回归
├── omo-admin-web/                      Vue 3 运营前端
│   ├── src/
│   │   ├── main.ts · App.vue · router/ · layouts/
│   │   ├── views/                      总览、地图、订单、历史、财务、系统、登录
│   │   ├── api/ · stores/ · composables/ · utils/ · types/
│   │   └── components/ · assets/ · icons/ · styles/
│   └── tests/ · e2e/ · e2e-real/       单元测试与浏览器验收
├── omo-admin-api/                      NestJS 服务端
│   ├── src/
│   │   ├── main.ts · app.module.ts · bootstrap.ts
│   │   ├── auth/ · common/ · types/    会话、权限、公共定义
│   │   ├── business/ · domain/         接口与业务规则
│   │   ├── database/                   数据驱动与历史订单
│   │   └── park/                       独立模拟服务、事务、会话与后台任务
│   ├── cloudbase/schema/               集合及索引
│   ├── scripts/                        初始化、迁移、park-pilot/ 及服务检查
│   └── test/                           管理 API 测试
├── omo-mqtt-bridge/                    Node.js 车辆通信服务
│   ├── app.js · tripGateway.js         通信入口与行程接口
│   ├── commandPolicy.js · telemetryPolicy.js · protocolEnvelope.js
│   ├── paymentService.js · wechatPayProvider.js · billingEvidence.js
│   ├── vehicleSimulatorCore.js         模拟车辆状态
│   └── test/                           服务与规则测试
├── scripts/                            从开发机运行的工具
│   ├── cloudbase/                      导入、校验及三种云端专项预览
│   ├── desktop-simulator/              mini/ 游客端、ui/ 控制台与只读后台、test/
│   ├── mini-preview/                   界面预览与模拟运行时
│   ├── mqtt-bridge/ · real-device/     通信服务与实车辅助
│   ├── payment/ · staging/ · release/  对账、环境准备、发布检查
│   ├── server-prep/ · site-restore/    离线构建与恢复检查
│   └── sync-trip-pricing.js · vehicle_simulator.js
├── deploy/                             可部署的源码和配置
│   ├── admin/ · staging/ · release/    管理端配置示例、环境清单与基础镜像
│   ├── cloudbase/                      模拟订单、扫码行程云函数
│   ├── payment/                        独立收银台、内部服务与集合定义
│   └── lighthouse-health/              健康探针与反向代理模板
├── docs/                               进度、架构、操作手册、历史验收
├── README.md · 总的计划.md             仓库入口与开发路线
├── PRODUCT.md · DESIGN.md              产品和设计约定
├── package.json                        跨项目命令
├── osm_mqtt_viewer.py · send_manual_mode.py   实车调试工具（已归档）
└── .gitignore · .vscode/                      忽略规则与编辑器设置
```

## 归档的实车调试工具

以下两份脚本保留在根目录，方便现场团队回查。它们可以向车辆发送 MQTT 指令，本机模拟和自动化回归均无需运行。现场人员是否仍在使用，留待后续核实。

- [osm_mqtt_viewer.py](../osm_mqtt_viewer.py) 提供地图、车辆消息与调试操作。
- [send_manual_mode.py](../send_manual_mode.py) 用于切换手动驾驶模式。脚本按所在目录定位 Bridge 的本地配置，移动前须同步检查路径。

## 本地验证

本机演练使用 Node.js 22.23.3，并依赖 Web 与 API 子项目的开发依赖。各子项目按各自锁文件安装。以下命令在仓库根目录运行。

| 范围 | 命令 |
| --- | --- |
| 小程序、Web 与管理 API | `npm run mini:test`、`npm run admin:check` |
| 桌面模拟器与本机 Park | `npm run sim:test`、`npm run sim:build`、`npm run park:test` |
| 独立 Park 与恢复样例 | `npm run server:check`、`npm run site:test` |
| 车辆模拟内核 | `node --test scripts/staging/vehicle-simulator-core.test.js` |

修改时以源码目录为准。预览、候选包和演练存档在本机 `.local-workspace/`，依赖和构建产物在各自项目中生成。真实环境、密钥、站点清单与支付证据留在受控位置。服务器相关的示例值见[恢复手册](server-preflight-and-recovery.md)。
