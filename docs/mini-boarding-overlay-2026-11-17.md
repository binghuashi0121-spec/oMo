# 确认用车、押金与支付成功提示

本轮按已选 B「费用清晰型」实施。主工程为 `omo-mini-program`，通过 `npm run mini:ui:preview` 同步桌面现有 `oMo小程序-界面预览`；没有另建工程。

## 本轮调整

- 确认用车：原车图和参数卡、车型条保留；计费规则分为时间费用、起步价、超出里程、预付款四组。完整保留原费率、计价单位、进位规则和退差额说明。长编号可换行。
- 押金：动态应预付金额、原车图和车型说明居中；原退款条款分行展示。模拟条件、待确认消息、支付及取消绑定保留。按钮采用弹性底部布局，页面可自然增长。
- 行程地图：只恢复停车提示条的深色半透明背景、白字和橙色计时；保留桃色地图边框和当前地图尺寸、坐标、缩放及控制逻辑。
- 支付成功：共享地图上层卡片，点击卡片、继续按钮或遮罩关闭，不自动关闭、不透传点击。安全、停车提醒及结算等弹层优先。
- 删除独立支付成功页注册和该页四个代码文件，原图片保留。预览目录换成等待页、行程页的支付成功弹窗状态。

## 支付提示与原流程的边界

`utils/paymentSuccessNotice.js` 只做展示信息传递，不授予用车资格。仅现有 `paymentFlow.pay/recover` 得到的后台结果可创建提示：成功、履约就绪、有订单、有支付标识、等待接驾或行程中、非模拟车辆且没有退款状态。

原有订单保存、车辆指令及导航顺序保留。等待接驾分支只在原指令成功回调中排入提示；指令失败沿用原处理，不排入成功提示。导航失败清理对应提示。

临时信息仅在内存中存在，有效期5分钟，目标页需匹配订单、车辆和状态。持久化的最多100个已展示支付标识只用于抑制重复提示，不作为付款凭据。存储失败不影响原流程。关闭提示只更新页面展示状态。

## 修改文件

- `pages/querenyongche1/querenyongche1.wxml`、`pages/zhifu/zhifu.wxml`、`styles/passenger-boarding.wxss`
- `styles/passenger-posttrip.wxss`
- `pages/zhifu/zhifu.js`、等待页和行程页的 JS/WXML/WXSS
- `components/payment-success/content.wxml`、`styles/payment-success.wxss`、`utils/paymentSuccessNotice.js`
- `app.json`、移除的 `pages/zhifuchenggong` 四个文件
- `scripts/mini-preview/{build.cjs,scenes.cjs,runtime.js,preview.test.cjs}`、`tests/payment-success-notice.test.js`

预览更新仍只复制主工程视觉，使用本地隔离交互；真实付款辅助模块不会复制到预览。生成器仅清理已退役页面的已知生成文件，保留其他本地文件与设置。当前生成36页、71种状态。

## 验证结果

以下集中检查共21项通过：

```sh
node --test omo-mini-program/tests/payment-success-notice.test.js omo-mini-program/tests/payment-flow.test.js omo-mini-program/tests/position-lifecycle.test.js omo-mini-program/tests/trip-page-scroll.test.js scripts/mini-preview/preview.test.cjs
```

覆盖付款提示资格、退款/模拟/未知状态排除、订单与车辆及目标匹配、过期、持久化去重、存储失败、指令失败及导航失败、原命令顺序、关闭不产生业务调用、预览页面隔离、页面滚动规则和原定位生命周期。

微信开发者工具实际检查（均为隔离展示数据）：

- 402×874：确认用车、押金、等待页支付成功弹窗、关闭后留在等待页、深色临时停车提示。
- 375×812：长车辆编号与完整费用；发现参数标签挤压后加宽，430宽度复查无标签换行。
- 390×844：押金页含“支付结果待确认”状态，金额、规则和按钮完整。
- 430×932：长编号确认页，内容和底部按钮完整。

截图与测试输出在 `.local-workspace/mini-boarding-overlay-20261117/`；开始前源文件备份在其 `source/` 目录。`payment-overlay-crop.png`、`parking-crop.png`、`deposit-pending-390-crop.png`、`confirm-long-430-crop.png` 为本轮实际截图裁切。`directory-navigation-attempt-430.png` 记录工具后续导航未成功的目录状态，不作为行程弹窗验收截图。

## 保留差异与未验证项

- 仍用原车辆与Logo；押金页原Logo素材本身颜色较淡，不替换品牌素材。原顶部导航/胶囊安全区保留，与概念稿略有差异。
- 浮动“导航”只属于预览，仍可能局部覆盖页面边缘，不存在于主工程。
- 开发者工具后续目录点击未响应，未完成短窗口和行程页弹窗的额外截图；行程页共享弹窗的展示/关闭逻辑已隔离验证。
- 未进行真实资金、实车操作、真机键盘和 iPhone/Android 原生地图叠层验收。预览成功不等于真实支付流程验收。
- 未发布、上传或更改云端配置。

查看方式：在已导入的独立预览工程点击“编译”，目录选择“确认用车”“支付押金”“等待接驾 · 支付成功弹窗”“行程中 · 临时停车”。后续修改主工程后仍使用同一刷新命令同步。

## 2026-11-17 后续：采用 A「微信简洁款」

用户选定 A 后，已更新共享支付成功模板与样式：使用 WeUI 原始 `success-circle` 路径导出的橙色透明 PNG，移除钱袋图形和大“继续”按钮；白色圆角卡片、黑色标题，底部仅留“轻触任意位置继续”。此处替代上文旧弹窗外观描述，付款判断及关闭事件未改。

源 SVG、192×192 PNG、原许可及来源说明保存于 `pictures/zhifu_success/`，通过既有生成器同步到独立预览。未安装组件库、未替换其他素材。

相关11项隔离检查通过；模板、样式、图片与许可两端逐字节一致。开发者工具 iPhone 14/15 Pro Max 中已实际显示新版等待页弹窗，点击后关闭且留在等待页。截图与测试结果：`.local-workspace/payment-dialog-a-20261117/`。截图为隔离预览数据，捕获时鼠标停在图标附近；真机地图叠层及真实支付仍未验收。
