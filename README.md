# oMo 共享车平台

[仓库结构与功能索引](docs/repository-map.md) · [开发总计划](总的计划.md) · [验收记录](docs/development-progress-plan.md) · [服务器专项](docs/server-architecture-plan.md)

[![oMo 仓库结构图](docs/repository-map.svg)](docs/repository-map.md)

在本机演练可选两种模式。[桌面模拟器](docs/desktop-vehicle-simulator.md)用 `npm run sim:open` 快速试跑单车行程。[Park 三端联调](docs/park-pilot.md)用 `npm run park:open` 验证场景存档、争车、离线还车和服务重启。两种模式均使用模拟结算。

计费原始证据、离线复算、源码快照与发布记录流程见 [计费与发布整改（2026-10-15）](docs/billing-and-release-2026-10-15.md)。本地候选与线上部署分开记录；真实收费仍待供应方规则和实车验收。

后续 Git 基线、依赖锁定和 staging 025 发布结果见 [发布准备与验收记录](docs/release-readiness-2026-10-15.md)。

## 项目说明

这是一个围绕共享无人车/漫步车业务的单仓库平台，四个可独立开发和构建的项目在仓库根目录同级排列：

- `omo-mini-program/`：微信小程序、云函数和数据库初始化数据
- `omo-admin-web/`：Vue 3 桌面端运营管理台
- `omo-admin-api/`：NestJS 管理 API
- `omo-mqtt-bridge/`：MQTT 到 CloudBase 的桥接服务

普通小程序保留以下用车流程，扫码演练与独立收银台使用各自的预览入口。

`shouye2 -> jiaochejiemian -> querenyongche1 -> zhifu -> dengdaiquche -> jinhangzhong -> mingxi`

## 快速定位

- 改首页、微信登录、扫码行程和财务页面时，先看[功能对应的源文件](docs/repository-map.md#按要改的功能找代码)。
- 看到不同的订单时，核对[预览入口与数据来源](docs/repository-map.md#五种容易混淆的入口)。管理 API 默认用内存，本机 Park 用 SQLite，新 AppID 专项预览使用目标 CloudBase。
- 服务器准备请查看[独立 Park 服务](docs/park-server-foundation.md)和[原站保护与恢复](docs/server-preflight-and-recovery.md)。运行检查不会部署服务器。
- 两份实车调试脚本已[原地归档](docs/repository-map.md#归档的实车调试工具)。本机演练请选择 `sim:open` 或 `park:open`，无需运行实车脚本。

## 开发备注

- `omo-mqtt-bridge` 的安全联调与部署说明见 [omo-mqtt-bridge/README.md](omo-mqtt-bridge/README.md)
- 管理后台实施与 CloudBase dev 部署说明见 [docs/admin-system.md](docs/admin-system.md)
- 小程序调用云托管时，容器路径前缀在 [omo-mini-program/app.js](omo-mini-program/app.js) 中配置为 `/mqtt`
- 车辆搜索主键当前按 `ugvID` 使用，不按文档 `_id` 直接给用户暴露

## 上线前逐项打勾的测试清单

### 一、账号与入口

- [x] 首次进入小程序可正常登录/获取验证码
- [x] 验证码登录成功后可进入首页
- [x] 退出登录后再次进入会回到未登录状态
- [x] 登录过期后会被正确要求重新登录
- [x] 首页 `shouye2` 能正常加载车辆，不报错、不白屏
- [x] 手动输入页输入 `OMO_0008` 这类车辆 ID 可正常进入确认页

### 二、选车与用车主流程

- [x] `shouye2 -> jiaochejiemian -> querenyongche1 -> zhifu -> dengdaiquche -> jinhangzhong -> mingxi` 全链路可完整走通
- [x] 确认页能正确显示：序号=`ugvID`、核载人数=`2人`、剩余续航
- [x] 支付页点击支付后能成功创建行程并进入等待页
- [x] 等待页在正常条件下可进入进行中页
- [x] 进行中页可正常结束行程并进入明细页
- [x] 明细页能正常展示订单号、费用、时间信息

### 三、取消与恢复

- [ ] 支付页点击取消不会卡死
- [x] 等待页点击取消叫车后能正确取消行程并返回首页
- [ ] 行程中途退出小程序，再进入能恢复到正确页面
- [ ] 已有未结束行程时，再次开锁会被拦截并正确跳去处理旧行程
- [ ] 旧行程取消或结束后，可以重新发起新行程

### 四、业务边界

- [ ] 低电量车辆在选车页不会被当作可用车
- [ ] 低电量车辆即使手动输入 ID，也会在确认页被拦截
- [ ] 故障/维护状态车辆不会进入可用流程
- [ ] 临时停车“开始/结束”可正常切换
- [ ] 临时停车费用会累计，结束订单时总价正确
- [x] 固定坐标 MQTT 场景下，流程能跑通且不会报错
- [ ] 伪轨迹 MQTT 场景下，里程、轨迹、费用会增长

### 五、云端与数据

- [ ] `/mqtt/health` 返回 `cloudbase.ready=true`
- [ ] `/mqtt/health` 返回 `mqtt.connected=true`
- [ ] 云函数 `unlockVehicle` 已重新部署
- [ ] 云函数 `cancelWaitingTrip` 已重新部署
- [ ] 云函数 `startTrip` 已重新部署
- [ ] 云函数 `updateTripData` 已重新部署
- [ ] `vehicles` 集合会持续更新车辆状态
- [ ] `trips` 集合会正确创建/结束订单
- [ ] `trip_runtime` 会写入里程、位置、停车记录
- [ ] `mqtt_logs`、`command_history` 会正常落库

### 六、异常与稳定性

- [ ] MQTT 断开后恢复，页面不会崩
- [ ] 云函数失败时，页面有明确提示
- [ ] 网络较差时重复点击支付/取消，不会生成重复订单
- [ ] 页面切后台再切回前台，不会出现状态错乱
- [ ] 真机上没有新的 WXSS 本地图片报错
- [ ] 真机上没有新的 `callFunction` / `callContainer` 超时报错

### 七、上线前收尾

- [ ] 等待页“测试到达/直接进入行程”按钮在正式版不可见
- [ ] 本地和云端 `MQTT_CLIENT_ID` 不冲突
- [ ] CAM 密钥、MQTT 账号密码已轮换并妥善保存
- [ ] iPhone 真机测过一遍
- [ ] Android 真机测过一遍
- [ ] 隐私协议、用户协议、客服电话、提审材料已准备

### 上线判定

- [ ] 主流程连续成功 3 次
- [ ] 取消流程连续成功 2 次
- [ ] 低电量/未结束行程/停车这 3 个边界都验证通过
- [ ] 云端日志无新的 `[DB]`、`[MQTT]`、`[HTTP]` 失败日志

## 2026-10-15 微信支付迭代

迭代目标 2 的实现、资金规则、商户入驻阻塞与正式发布门禁见 [实施与发布清单](docs/iteration-2-wechat-payment-2026-10-15.md) 和 [验证报告](docs/payment-validation-2026-10-15.md)。上面的支付流程勾选属于历史演示验收；真实微信付款/退款与正式发布均尚未完成。新版真实订单收取 200 元押金、费用封顶 200 元，结束退差额，默认不开放真实收款。

## 2026-10-20 微信支付阶段验收

独立的200元支付/全额退款内部验收能力及本地回归已实现，资金默认关闭；尚未部署本轮改动。商户尚未申请，真实收退款、iPhone体验版和对账未验收，近期无实车，不标记整体支付上线完成。办理、部署、专项资金授权及验收步骤见 [阶段实施记录](docs/payment-acceptance-2026-10-20.md)。

## 2026-11-04 支付配置与内部验收准备

上述10月20日商户状态为历史记录。最新两侧平台截图已确认商户入驻、JSAPI开通和AppID关联；小程序与商户为不同公司主体。现阶段由用户本人（史炳华）办理凭据，使用本人微信和iPhone验收；条件齐备后另约资金窗口。现有隔离验收能力回归通过，凭据和云登录仍待办理，未启用资金或部署本轮版本。步骤、离线凭据检查及验收门槛见 [最新实施记录](docs/payment-readiness-2026-11-04.md)。
