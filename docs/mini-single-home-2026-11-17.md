# 唯一首页与登录返回修复

2026-11-17。本地代码交付，未发布或上传。

## 完成内容

- 保留当前 `shouye2` 首页及其界面、地图、用车入口、订单恢复规则。旧 `shouye1` 没有独有业务功能，其已登录按钮原本不会跳转；已删除四个页面文件及注册项。共享图片未删除。
- 手机号正式登录与微信游客登录完成后统一 `reLaunch` 到当前首页，不再尝试返回来源页或兜底“我的”。游客身份、正式登录凭据处理及云函数调用保持原样。
- 首页重新显示时重置登录遮罩/加载态；跳转登录失败后可重试；重复点击只安排一次跳转。页面隐藏/卸载会取消等待中的跳转并清理加载提示，旧请求回调不会污染重新显示的首页。
- 预览移除旧首页的数据、入口及路由；微信游客登录在预览中进入未登录首页示例。正式认证代码仍不进入独立预览。
- 生成器只清理旧首页的四个已知生成文件，在已有预览标识检查后执行；保留本地设置、笔记及其他文件。两端已同步为37页、69种展示状态。

## 主要文件

- `omo-mini-program/app.json`、`pages/shouye1/`（移除）。
- `omo-mini-program/pages/shouye2/shouye2.js`、`pages/dengluyemian/dengluyemian.js`。
- `scripts/mini-preview/build.cjs`、`scenes.cjs`、`runtime.js`及既有预览测试。
- 新增 `omo-mini-program/tests/home-login-navigation.test.js`。

## 验证

12项测试通过：首页登录防重复、失败重试、离页取消、过期回调隔离、登录遮罩重置、正式/游客登录成功与失败、首页入口和订单恢复分支、位置请求生命周期、全预览场景及绑定动作、资源/业务隔离、定向清理和保留本地文件。

执行：`node --test omo-mini-program/tests/home-login-navigation.test.js omo-mini-program/tests/position-lifecycle.test.js scripts/mini-preview/preview.test.cjs`。

已运行 `npm run mini:ui:preview`；直接检查主工程和桌面预览的旧首页注册及文件均已移除，当前首页WXML/WXSS保持并同步。回归输出与修改前副本位于 `.local-workspace/single-home-20261117/`。

开发者工具本次停留在“设置”窗口，未完成本批模拟器人工点击走查。真实短信登录、真机、支付及车辆控制均未执行；隔离测试不代替这些验收。

## 查看与兼容边界

打开桌面 `oMo小程序-界面预览` 工程，点击“编译”，目录中仅保留当前首页和其不同展示状态。以后仍使用已有“刷新预览.command”同步。

按用户确认彻底退役旧首页，没有保留旧路径兼容壳；历史外部链接若仍指向 `pages/shouye1/shouye1` 将不再有效。其他旧弹窗、支付成功页和资金验收界面未作本轮调整。
