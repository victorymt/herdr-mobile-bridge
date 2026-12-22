# Herdr Mobile Bridge 项目指南

[中文使用说明](../README.zh-CN.md) · [English guide](../README.md) · [项目进度](implementation-progress.md) · [手机验收清单](lan-acceptance-checklist.md)

## 按任务查文档

| 要做的事 | 从这里开始 |
| --- | --- |
| 首次连接手机 | [安装并链接](../README.zh-CN.md#安装并链接)，再用[一次性配对码](../README.zh-CN.md#手机端登录与配对)登录 |
| 阅读对话、回复或操作终端 | [手机端控制](../README.zh-CN.md#手机端控制) · [启用 Codex 原生消息](../README.zh-CN.md#启用-codex-原生消息可选) |
| 保持手机连接，调整按键或样式 | [热更新终端按键和样式](../README.zh-CN.md#热更新终端按键和样式) |
| 配置手机推送 | [Caddy 局域网 HTTPS 示例](Caddyfile.lan.example) · [推送投递](../README.zh-CN.md#推送投递) |
| 临时转发本机端口 | 用浏览器打开 [socat 连接指南](socat-phone-connection.html) |
| 配对失败或页面无法连接 | [生命周期与故障排查](../README.zh-CN.md#生命周期与故障排查) · [配对目录问题记录](reports/2026-11-18-pair-bridge-not-running-analysis.md) |
| 接手开发 | [本地检查](../README.zh-CN.md#开发) · [最近改动和待办](implementation-progress.md) |

## 请求如何到达当前任务

```text
手机浏览器
  └─ 电脑的局域网入口（内置 HTTP 代理、临时 socat 或 HTTPS 反向代理）
       └─ Bridge（默认 127.0.0.1:8787）
            ├─ Herdr 套接字 → 窗格状态、终端输出、输入和电脑焦点
            └─ Codex 本机控制套接字 → 读取已加载的对话摘要，实时跟进当前轮次
```

手机选定回复目标，Bridge 通过 Herdr 向对应窗格发送。一个窗格可以先后运行多个 Codex 对话。
Bridge 从实时窗格信息生成 `conversation_key`，再根据标题末尾的编号、工作目录和会话状态核对摘要。
遇到审批、读取失败或匹配不唯一时，手机显示终端。

发送请求带有 `conversation_key` 时，Bridge 会复核对话。若两次都无法识别对话，只能核对窗格。
目标变化时，Bridge 返回 `409 conversation_changed`，手机重新同步，用户核对后再发送。

通知走另一条路径。Herdr 的状态事件通过插件钩子进入 Bridge。网页通过服务器发送事件（SSE）得知状态变化，
Web Push 则使用本地投递队列。通知定位到窗格，消息正文由登录后的页面按需读取。

## 从哪里改、怎么测

下面是常用入口和对应的回归测试。命令从仓库根目录执行。

| 范围 | 代码入口 | 相关测试 |
| --- | --- | --- |
| 插件启动和目录选择 | [插件清单](../herdr-plugin.toml)、[向导](../scripts/configure.js)、[目录解析](../src/plugin-paths.js)、[启动器](../src/launcher.js) | [向导](../test/configure.test.js)、[启动与配置](../test/config-launcher.test.js) |
| 监听地址和访问限制 | [配置](../src/config.js)、[局域网代理](../src/lan-proxy.js)、[网段](../src/network-acl.js)、[限流](../src/rate-limit.js) | [代理](../test/lan-proxy.test.js)、[网段](../test/network-acl.test.js)、[限流](../test/rate-limit.test.js) |
| 登录和控制 | [服务入口](../src/index.js)、[HTTP 路由](../src/server.js)、[认证](../src/auth.js)、[Herdr 客户端](../src/herdr-client.js) | [配对](../test/pairing.test.js)、[接口](../test/bridge.test.js)、[Herdr](../test/herdr-client.test.js) |
| 原生消息与目标校验 | [Codex 客户端](../src/codex-client.js)、[会话匹配与消息筛选](../src/codex-conversation.js) | [协议](../test/codex-client.test.js)、[消息](../test/codex-conversation.test.js)、[读写校验](../test/codex-output.test.js) |
| 会话页和手势 | [页面](../public/index.html)、[交互](../public/app.js)、[抽屉与主题](../public/shell.js)、[布局](../public/styles.css) | [页面行为](../test/web-behavior.test.js)、[手势](../test/shell.test.js)、[控件](../test/web-ui.test.js) |
| 按键和样式热更新 | [配置](../public/ui.json)、[更新逻辑](../public/ui-updates.js)、[离线缓存](../public/sw.js) | [连接和草稿](../test/web-behavior.test.js)、[缓存](../test/service-worker.test.js) |
| 消息与终端排版 | [Markdown](../public/conversation.js)、[消息样式](../public/conversation.css)、[代码配色](../public/code-color.js)、[终端颜色](../public/ansi.js) | [消息排版](../test/conversation.test.js)、[配色](../test/code-color.test.js)、[终端](../test/ansi.test.js) |
| 状态、通知和离线更新 | [钩子](../src/event-hook.js)、[事件](../src/event-bus.js)、[状态存储](../src/state-store.js)、[推送](../src/push-worker.js)、[离线缓存](../public/sw.js) | [事件](../test/event-bus.test.js)、[持久化](../test/state-store-atomic.test.js)、[投递](../test/push-reliability.test.js)、[缓存](../test/service-worker.test.js) |

例如，只检查原生消息从读取到显示的过程，可以运行下面的命令。

```bash
node --test test/codex-client.test.js test/codex-conversation.test.js test/codex-output.test.js test/conversation.test.js
```

发布新版 HTML 或 JavaScript 时，同步更新 HTML 引用、模块导入、`public/ui.json` 的 `shell` 和 Service Worker 缓存版本。升级内置的 Marked 前，
先核对[发布包与许可证](../README.md#development)。完整回归使用 `pnpm run check` 和 `pnpm test`。
手机触摸、系统剪贴板、推送和辅助技术另按[真机清单](lan-acceptance-checklist.md)验收。

## 历史资料

历史文档保留当时的实现、测试结果和限制。当前操作以使用说明为准。

- [2026-11-18　Web 界面信息最小化审查与实施记录](reports/2026-11-18-web-ui-information-minimization-audit.md)
- [2026-11-18　配对命令误报 Bridge 未运行](reports/2026-11-18-pair-bridge-not-running-analysis.md)
- [2026-09-08　可靠性与界面优化](archive/2026-09-08-optimization-plan.md)
- [2026-09-05　局域网实现与验证](archive/2026-09-05-implementation.md)
- [2026-09-03　局域网与 Web 优化计划](archive/2026-09-03-lan-web-optimization.md)
