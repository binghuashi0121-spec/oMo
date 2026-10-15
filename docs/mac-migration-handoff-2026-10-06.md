# oMo Mac 迁移交接与测试环境发布验收记录

记录日期：2026-10-06，时间口径为北京时间。工作目录 `/Users/a1234/Desktop/omo-platform`。

## 阶段结论

Mac 开发环境已恢复，小程序已导入并完成 staging 手机号登录和只读查询。此前通过 106 项本地回归、Web/API 构建、API 脚本类型检查，以及 Microsoft Edge 24 项桌面测试和 1 项本地真实 API 浏览器测试。

本轮按用户确认的页面计费规则修改代码。小程序 41 项、Bridge 18 项、staging 16 项相关回归共 75 项通过；另对实际独立发布包运行 16 项计费集成测试，全部通过。计费修复已发布到测试环境 Bridge 与 endTrip，下载回来的源码校验一致。小程序开发版本 `2026.10.06.1` 上传成功。

用户随后授权接管并发布现有腾讯云开发测试环境。云端管理后台已用真实 API 登录并验收地图、订单、财务、系统状态与刷新。开发者工具提示本次上传覆盖既有体验版，随后上传成功；体验版状态的独立平台核验和手机体验版验收仍待完成。车辆未开机，本轮未创建实车订单、调用结束行程接口或发送车辆控制指令。

## 系统与业务入口

| 目录 | 当前职责 |
| --- | --- |
| omo-mini-program | 原生微信小程序；登录/SMS 云函数；通过 CloudBase 私有通道请求 Bridge |
| omo-mqtt-bridge | Express、MQTT、CloudBase；车辆读取、订单生命周期、协议控制、行程结算 |
| omo-admin-api | NestJS；管理员认证、地图、订单、财务、模拟控制；支持 memory / CloudBase |
| omo-admin-web | Vue 3、TypeScript、Vite、Element Plus、Pinia、ECharts 管理后台 |

Bridge 承担订单业务，不能只按 MQTT 转发器理解。行程状态主要为 `waiting_pickup → active → completed`，等待取车时可取消；车辆以 `activeOrderId` 关联占用订单。

管理员控制接口当前是模拟业务，不能据此认定真实车辆指令已发送。财务使用整数分并保留调整与冲销记录；统计按北京时间日界线处理。现有押金支付、退款状态包含演示口径，尚未验收真实支付。

车辆原始 WGS84 与地图显示 GCJ02 分开处理。固定 OSM 路线文件为 `gps2osm_20260911_214337.osm`。当前自动驾驶流程先切换模式，再请求路线规划；规划成功后发送启动，启动确认前不能判断接驾完成。

## GitHub 历史与迁移边界

远程仓库：[binghuashi0121-spec/oMo](https://github.com/binghuashi0121-spec/oMo)。交接检查时远程 `web-admin-system` 与本机一致，HEAD 为 `e368c1386fbe57c5047344d937d606672cef0385`。

| 分支 | 检查时提交 | 含义 |
| --- | --- | --- |
| main | 3ca52249f5c9a6c6212632fdc48ecb5714efbb37 | 旧代码，同时仍是远程默认分支 |
| web-admin-system | e368c1386fbe57c5047344d937d606672cef0385 | 当前主目录使用的开发分支 |
| staging-map-key | 711631666d159ce87b03cf6427db15a6482a1f65 | 另含地图密钥构建、遥测新鲜度与无效坐标修复 |
| staging-phase-a-20260919 | 63f826943337504bb4da1a0c84bd370dd54d52be | 较早 staging 工作分支 |

`web-admin-system` 与 `staging-map-key` 存在分叉，尚未自动合并。当前分支中已包含部分相同问题的实现，后续整合需要逐项审查，不能直接覆盖当前代码。

Windows 迁移只复制了当前主目录。旧 worktree 元数据仍指向不存在的 Windows 路径；分支代码仍在 Git 中。项目外的部署备份、发布截图和旧工作区未跟踪配置未随迁移恢复，需要从仍可访问的旧 Windows 电脑取回。

迁移原有工作区约 317 个文件显示修改，主要是换行符差异。开始本轮修改前，忽略行尾差异的实质修改只有 `omo-mini-program/project.config.json`（7 行新增、9 行删除）；本轮保留了这项原有改动，未重置工作区。

## Mac 环境

Node 22.23.3（darwin-arm64）安装于 `~/.local/opt/node-v22.23.3-darwin-arm64`，npm 10.9.9。下载自 Node 官方网站并核验 SHA256；新登录终端 PATH 已生效。三个 Node 项目的依赖已按原锁文件重新安装，解决了 Windows 依赖与 Mac Rollup 原生包不兼容的问题。

本机启动器与记录位于被 Git 忽略的 `.local-workspace`：

- `启动本地管理后台.command`：双击启动 Web 与 memory API，监听 127.0.0.1。
- Web：`http://127.0.0.1:4173`，默认 Mock；账号 admin，密码为任意不少于 6 位的内容。
- API 健康：`http://127.0.0.1:3001/api/admin/v1/live`，本轮复查 OK/alive。
- `node .local-workspace/mac-admin-dev.cjs --real`：使用真实本地 API 和内存数据，隐藏输入一次性管理员密码，首次登录需改密。重启后内存数据重置。

本地启动器清除云端/MQTT 连接变量，API 使用已构建的 dist。修改 API 后需重新构建并重启；Web 支持热更新。历史 Express/MySQL 服务和 Python MQTT 工具不是上述验收的必要依赖，本次未恢复运行。

## 小程序与 staging 的实际检查

微信开发者工具 Stable 2.02.2608080，项目 oMo，AppID `wx6443442c17eb3220`。基础库 3.14.3。develop / trial 使用 `omo-platform-staging-d5a30d0fd8f` 和 `mqtt-bridge-staging`；release 使用独立生产环境与服务。

用户在模拟器中完成手机号登录；记录未保存手机号、验证码或 token。随后经正常 `wx.cloud.callContainer` 通道执行 GET 查询：

| 接口 | 结果 |
| --- | --- |
| /vehicles/available | HTTP 200、code 0；扫描 1 辆，返回可用车辆 0 辆 |
| /trip/active | HTTP 200、code 0；当前账号无进行中订单 |
| /trips/completed | HTTP 200、code 0；当前账号无已完成订单 |
| /health | HTTP 200、ok true；MQTT connected、vendor_real、CloudBase ready |

车辆 `OMO_0008` 被排除原因为 `timestamp_stale`。有效期 60 秒；车辆上报时间为 2024-06-20 17:59:37，Bridge 最近接收消息时间为 2026-09-30 20:28:31。Broker 连接成功不等于车辆正在上报；开机后仍需确认设备时间戳是否正确。

健康接口检查时显示 `commands.enabled=true`，控制窗口截止 `2030-12-31T15:59:59Z`。此前只读阶段未改变云端配置、创建订单或发送车辆指令；后续发布记录见下文。后续联调不能把此 staging 环境假定为隔离模拟器。

此前点击登录入口时，3.14.3 曾报告 clickCheckTask / webviewScriptError，堆栈指向微信基础库。修改后热重载首页及进入个人页时观察到 0 错误；这不能证明原问题彻底修复，尚未独立复现。未为消除提示而变更认证或权限设置。

## 本轮计费修复

用户确认以页面口径为准：时间费每分钟 0.5 元，向上取整，总行程时间包含停车；里程前 1.5km 为 10 元，之后每不足或满 1km 增加 5 元；每次停车前 5 分钟免费，之后每不足或满 5 分钟增加 8 元。

新结算版本 `v2_20261006_page`。已同步 Bridge 和 endTrip 云函数，并修复以下差异：

- 使用停车记录 startAt，避免定期同步刷新 lastUpdateAt 导致停车费少算。
- 正在停车时结束行程计入该停车段，避免漏算和重复计费；保留旧无停车记录数据的 lastUpdateAt 回退。
- 页面恢复行程时恢复服务端开始时间、原始里程、已结束停车段费用及正在停车状态。
- 关闭停车开关时即时算费，不依赖前一秒的页面定时器。
- 里程按原始米数计算，避免 1.500001km 显示为 1.50km 后漏算费用。
- 新结算保留整数分、押金退款/补款和计价版本字段；历史账单未改写。

示例：总行程 20 分钟、里程 1.5km、停车 6 分钟，时间费 10 元、里程费 10 元、停车费 8 元，合计 28 元。

计费源码在 `omo-mini-program/utils/tripPricing.js`。小程序、Docker 和云函数分别打包，部署副本必须保持一致；修改源码后执行 `node scripts/sync-trip-pricing.js`。测试自动检查三个副本一致，并运行真实结算处理函数与页面方法，使用本地数据库替身，不连接云端或车辆。

## 腾讯云开发接管与发布（2026-10-06）

唯一操作环境为 `omo-platform-staging-d5a30d0fd8f`，小程序 AppID 为 `wx6443442c17eb3220`。CloudBase CLI 3.8.5 安装在本机独立目录，并通过 Microsoft Edge 完成腾讯云登录与用户确认授权。未创建环境、升级套餐或操作生产资源。

### 实际资源清单

| 资源 | 实际结果 |
| --- | --- |
| 环境 | omo-platform-staging；ap-shanghai；NORMAL；数据库 RUNNING |
| 套餐 | 个人版、预付费；未自动续费；到期 2026-10-17 23:59:59 |
| Bridge | mqtt-bridge-staging；端口 3000；0.25 CPU / 0.5 GB；实例最小/最大 1/1；PUBLIC、MINIAPP |
| 管理 API | admin-api-staging；在线修订 010；端口 3001；实例 1/1；PUBLIC；本轮未发布 |
| 云函数 | 10 个，均 Nodejs20.19：wechatLogin、sendSms、loginWithPhone、checkActiveTrip、cancelWaitingTrip、startTrip、unlockVehicle、updateTripData、endTrip、listCompletedTrips |
| 静态托管 | online；135 个文件全部下载备份；入口 index.html；本轮未发布 |
| 路由 | 默认上海 HTTPS 服务域名 `/` → staticstore，`/api` → admin-api-staging |
| 数据库 | 16 个集合；22 个非默认索引，与仓库业务/管理规格的字段、方向和唯一性一致 |

集合为 User、SmsCode、Session、vehicles、trips、trip_runtime、trip_settlements、mqtt_logs、command_history、scenic_areas、admin_users、admin_sessions、admin_audit_logs、admin_order_notes、financial_adjustments、vehicle_commands。两个景区种子仍存在，实际车辆为 OMO_0008；旧检查脚本期望的 OMO_STAGING_0001 不存在，因此不能把完整种子断言失败当作需要重新初始化的证据。本轮没有初始化、迁移或改写历史账单。

实际 MQTT 配置为 vendor_real、连接及授权命令开关开启、移动控制关闭、车辆白名单 OMO_0008、速度单位 unknown、坐标系 wgs84、订阅 device/response。认证采用平台 API Key 引用，运行认证开关保持原值；用户名、密码和密钥只在权限受限的本地备份中保存，报告不列出其内容。旧 manifest 中 blocked、坐标系 unknown、空白名单等配置没有覆盖在线配置。小程序关联证据为开发者工具 AppID、当前 cloudfunctions 环境及正常 callContainer 查询；尚未另行取得平台关联关系清单。

### 备份、来源与最小发布包

本地备份目录：`/Users/a1234/Desktop/omo-platform/.local-workspace/cloud-handoff-2026-10-06`，已被 Git 忽略。目录权限 700，配置及备份文件权限 600；不要把该目录提交或公开发送。

- `cloud-code/bridge`、`cloud-code/admin`：下载的原在线服务代码。
- `cloud-code/endTrip`、`cloud-code/functions/*`：原 10 个云函数代码。
- `cloud-code/hosting`：完整 135 个静态文件，已逐一核对无缺失。
- `*-detail.json`、`*-version.json`、`bridge-records.json`：运行配置、修订、镜像与流量快照。
- `backup-sha256.json`、`release-sha256.json`：文件 SHA256；`local-input-manifest.json`：本轮本机代码输入及 Git 提交。
- `progress.json`、`inventory-redacted.json`、回归日志及发布/回退日志：过程与验证证据。脱敏清单的最终版本以 progress.json 为准。

对照下载源码、本机及 staging-map-key 后，保留在线 app.js 的车辆指令封装及现有地图/遥测处理；本轮 Bridge 发布包仅替换 tripGateway.js 并新增 tripPricing.js。在线 app.js 与本机 protocolEnvelope 重构存在差异，该重构没有随本轮计费发布混入。endTrip 发布包仅更新 index.js、新增 tripPricing.js，保留原 package.json；旧配置只部署两个登录函数，本轮没有使用全量函数部署命令。

### 发布结果与一次回退

1. 发布前两次检查 active / waiting_pickup 总数均为 0。Bridge 原修订 016、流量 100%；首次计费发布为 017，源码 SHA256 与发布包一致，配置无差异，MQTT 重连后健康。
2. 首次 endTrip 使用 COS 上传，出现 60 秒上传超时。代码未提交，函数仍为原修改时间。立即停止后续发布，将 Bridge 回退到 016、流量 100%，并核实回退成功；小程序当时尚未上传。
3. 准备官方支持的 ZIP 直传（源文件共约 9 KB），重新按顺序发布。Bridge 018 复用已验证的 017 镜像；最终流量 100%，所有服务配置与原快照一致，HTTP 200、MQTT connected、CloudBase ready。
4. endTrip ZIP 更新成功，Active，修改时间 2026-10-06 14:09:40。重新下载 index.js、tripPricing.js、package.json 校验一致；运行时、Handler、超时、内存、环境变量和其他运行配置未变化。新结算使用 v2_20261006_page。
5. 小程序编译后显示 0 Errors；上传版本 2026.10.06.1，备注含计价版本。开发者工具明确提示上传将覆盖既有体验版，随后显示“代码上传成功”；云函数与本地测试文件未混入小程序包。未提交正式审核。
6. 发布后再次检查 active / waiting_pickup 总数为 0。

最终 Bridge 镜像标签 `mqtt-bridge-staging-017-20261006135648`，镜像摘要 `sha256:5ecb1323f773f12f85fcef1354df70cb9a17a52f1c9579c29a9795fc4251aebd`，由在线修订 018 使用。构建及部署过程日志已保存；它们不是应用 stdout 启动日志，本轮没有另行取得容器 stdout。运行源码/镜像、配置一致性与健康检查已验证。

### 验收证据与边界

| 验收项 | 结果 |
| --- | --- |
| 本地计费及相关回归 | 75/75；实际发布包结算集成检查另 16/16；不连接云端/车辆 |
| 免费期、多停车段、停车中结束、恢复、原始里程、押金补退款 | 本地真实处理函数与页面方法通过 |
| 小程序模拟器 | 原 staging 手机号登录仍有效；历史订单页返回空，0 Errors；此前车辆和当前订单只读接口成功 |
| 云端管理员 | 用户在 Edge 自行登录，真实 CloudBase API；会话及页面刷新正常 |
| 地图 | 腾讯底图加载；GCJ02 展示；OMO_0008 标记心跳过期、暂无有效位置，展示 0/1 辆位置 |
| 订单 | 34 条历史订单，当前无进行中；没有追加备注或强制结束 |
| 财务 | 4 笔演示结算，原始/有效应收均 43.50 元，调账净额 0；没有调账或真实退款 |
| 系统 | Admin API、数据库、MQTT 健康；唯一故障为车辆心跳超时，与车辆未开机一致 |
| 真实云端结算 | 未调用 endTrip 或 Bridge 结束接口制造测试数据，留待实车阶段 |
| 手机体验版 | 尚未验收；独立平台确认体验版本状态也尚未完成 |

微信公众平台 https://mp.weixin.qq.com/ 被电脑操作工具明确限制访问，并要求结束该浏览器操作会话；未尝试绕过。上传成功不能替代手机体验版测试。微信开发者工具还有资源预加载警告和主包大小、JS 压缩、按需注入、媒体体积等质量建议；它们未阻止本次上传，不能据此宣称已完成正式上线质量验收。

### 逐组件回退步骤

所有命令必须显式包含 `-e omo-platform-staging-d5a30d0fd8f`。先检查进行中订单，避免跨计价口径回退。

- **Bridge**：运行 `tcb -e omo-platform-staging-d5a30d0fd8f cloudrun version rollback -s mqtt-bridge-staging --rollback-version-name mqtt-bridge-staging-016 --current-version-name mqtt-bridge-staging-018 --force --json`；等待平台任务完成后，用 detail 核实 016 流量 100%，比较配置并检查 MQTT/CloudBase 健康。016 已在本轮实际恢复成功。
- **endTrip**：从备份 `cloud-code/endTrip` 的原 index.js 与 package.json 准备独立目录，勿加入新 tripPricing.js；使用本地 `function-code-only.json` 和 `tcb ... fn code update endTrip --dir <原代码目录> --deployMode zip --json`，保持代码更新命令；随后下载代码核验并比较原运行配置。不要调用函数制造订单。
- **管理 API**：本轮未改变，原在线修订 admin-api-staging-010；若后续需要回退，对该组件单独用 version rollback，随后核实原 100% 流量及认证配置。
- **Web**：本轮未改变；若后续需要恢复，确认目标路径后，以完整备份 cloud-code/hosting 单独部署静态文件，并重新核验入口及 /api 路由；本轮未测试该恢复动作。
- **小程序**：需要在微信公众平台确认原体验版本记录并切回已验证版本，或从可核验的旧发布源码重新上传开发/体验版本。旧 Windows 发布资料尚未取回，不能把本机 HEAD 自动当作旧体验版的确切来源；正式发布版本未改变。此项回退来源与平台操作尚未独立核验。

CLI 操作依据：[腾讯官方云函数代码管理](https://docs.cloudbase.net/cli-v1/functions/management)、[云函数代码更新](https://docs.cloudbase.net/cli-v1/functions/code-update)、[云托管管理](https://docs.cloudbase.net/api-reference/manager/node/cloudrun)，并核对本机 3.8.5 CLI 实现与 help。ZIP 方式绕开此次 COS 超时，不改变结算业务或认证。

## 下一阶段待完成

本轮云端计费发布与管理后台验收已完成；完整“测试环境发布并验收”尚余独立体验版状态核验和手机体验版登录/只读验收。用户可在本机微信公众平台确认 2026.10.06.1 为体验版，用手机体验码验证登录、首页车辆查询、当前订单及历史订单；不点击确认用车、开锁、启动或结束行程。过期遥测下可用车辆为空是预期。

车辆开机后另行验收：设备时间与新鲜遥测、WGS84/GCJ02 位置、供应方速度单位、车辆占用与订单状态、开锁、路线规划/自动驾驶、停车/恢复/结束结算及整数分押金补退款。开始实车测试前重新核查控制窗口、授权车辆和命令范围。真实支付仍未验收。电量不拦截是用户确认的临时策略，正式规则未定。

测试套餐在 2026-10-17 到期，未自动续费；需要用户安排后续环境使用。旧 Windows 的部署配置及发布证据仍需取回。当前改动未提交或推送 Git；原迁移换行符差异与用户已有 project.config.json 修改保留。
