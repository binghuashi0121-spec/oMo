# 原站保护与部署前检查

[总计划](../总的计划.md) · [服务器总体架构](server-architecture-plan.md) · [独立服务](park-server-foundation.md)

**2026 年 12 月 18 日，离线检查通过。** 真实主机的快照、独立恢复、重启回退与 HTTPS 仍待验证。

公开版本用示例值保护运维信息。域名为 `api-test.example.invalid`，站点目录为 `example-site`，链接为 `example-alias`，加密卷为 `OMO-Site-Example`。仅用于离线演练。实际操作前在受控副本中统一核对路径、卷名、域名、证书和授权来源，并同步更新对应断言，保留默认拒绝与校验逻辑。

## 备份与独立恢复

1. 维护开始前核对操作范围、成本与回退责任人。记录现有路由、链接目标、模块和配置依赖、文件清单、摘要、权限、属主、ACL 与扩展属性。
2. 确认系统盘快照成功，另存一份加密副本。保留链接与目标，独立保护证书和密钥。数据库需要独立备份。
3. [源端工具](../scripts/site-restore/capture.py) 的 `--check` 只读检查清单，`--stream` 仅向管道写归档。通过已授权的加密通道传送。[接收工具](../scripts/site-restore/receive.py) 校验挂载的加密映像、接收大小和摘要。源端成功后才确认文件，保留已有副本。
4. 在隔离空目录恢复。核对两份独立的离线目录、Nginx 配置与引用、链接、站点首页与静态资源，另验媒体范围请求、重定向、未知 Host 及原站路由。禁止在运行中的系统根目录解包。
5. 取得恢复证据后再安排变更。上线前后对比原站、管理入口和测试子域。若有异常，撤回新增入口和探针，恢复已核实的配置并重新检查原站。

### 本机恢复检查工具

- 在根目录执行 `npm run site:test`。使用合成素材，以本机 tar 独立打包、解包，结束后清理本轮临时目录。12 月 17 日第二轮通过 **8/8**，覆盖原有五项、父目录权限与模块、越界及敏感文件拒绝、接收端摘要与不覆盖。新增用例需要 Python 3.9 以上，本轮使用 Mac 自带 Python 和 tar。
- 获准后，在隔离机器上仅对两份已解包的非敏感离线树使用 `node scripts/site-restore/verify.js <基准副本根目录> <独立恢复根目录>`。根目录下应有 `var/www` 与 `etc/nginx`。工具只读比较指定子树、链接文本、文件摘要、权限、属主及属组，只输出汇总和比对摘要。假设站点有非空 index.html 和 projects.json，启用配置位于 sites-enabled。遇到不符合条件的站点先复核基线。
- [校验工具](../scripts/site-restore/verify.js)不提取归档，不跟随站点链接，不连接云端。常见密钥文件会触发停止，输入仍须由负责人预先筛查。工具无法单独证明源副本可信、包含所有外部依赖、ACL 和受限材料齐全、Nginx 可启动或公网可用。**真实站点尚未归档、恢复或做 HTTP 验收。**

## S3 离线准备结果

- [主机只读脚本](../scripts/server-prep/ubuntu-readonly.sh) 用于获准后的 Ubuntu 资源、服务和端口核对。本次仅做语法检查。
- [健康探针](../deploy/lighthouse-health/) 只提供回环健康检查。运行 `npm run server:prepare` 验证两个版本、只读容器约束和 [Nginx 模板](../deploy/lighthouse-health/api-test.conf.template)。候选文件生成在本机忽略目录，不启动 Docker，不更改云资源。
- `npm run server:check` 同时检查 TypeScript、[构建清单](../scripts/server-prep/build-park.cjs) 和独立服务的隔离测试。部署时先验证无业务探针的启动、退出重启和回退。新增 HTTPS 入口须独立核实域名、证书、来源和现有路由。Park 服务需要后续单独验证。
