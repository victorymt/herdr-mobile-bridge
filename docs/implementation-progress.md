# Herdr Mobile Bridge 实现进度

最后更新于 2026-12-18

## 2026-12-18 手机端 Markdown 审查修复

根据 Open Code Review 对 `788eb83` 的审查和手机宽度复测，修复了长回复的排版、横滑和复制问题。

- `dd1aa42` 单独限制表格单元格和代码配色数量。日志里的竖线不再影响正文，超限表格单独显示原文，
  配色用尽后仍保留代码块和复制按钮。移除了旧浏览器可能无法解析的正则后行断言。
- 宽表格和长代码可以横滑。内容放得下时，从左边缘右滑可以打开会话列表。旋转屏幕或字体加载后重新检查宽度。
- 本地文件引用保留路径和行号。末尾代码块被消息长度限制截断时，用「代码已截断」替换该段的复制按钮。
  之前完整的代码仍可单独复制，整段复制保留收到的 Markdown 原文和截断提示。
- 离线缓存更新到 `herdr-mobile-v41`。已模拟从 v39 和 v40 升级并离线加载页面。
  已启用原生消息的手机保存草稿后刷新整页即可，无需重启 Bridge 或重新配对。

本机 `node --test` 通过 365 项，`node scripts/check.js` 通过 28 个 JavaScript 文件，`git diff --check` 通过。
隔离 Chromium 覆盖 320 × 568、390 × 844、桌面、横竖屏和深浅色，另用隔离的 Herdr、Codex CLI
和本地模拟模型验证了两轮中文对话。尚未用实体手机验证系统剪贴板、滑动手感和旧版 Safari。

## 2026-12-18 手机端 Markdown 阅读

在 `39a4c84` 的原生消息视图中，只对 Codex 回复做 Markdown 排版。用户输入、原始终端和控制流程保持原样。

- 本地打包 Marked 18.4.2，前端只用它解析结构，再用文本节点和允许的元素生成页面。
  图片只显示占位符，链接只允许 HTTP 和 HTTPS。回复过于复杂时显示原文，防止单条消息影响整个对话。
- 标题、列表、引用、表格和代码适配深浅色。宽表格和长代码可以单独横滑，表格遇到多余列时保留原文。
  `public/code-color.js` 为常用语言提供基础配色。代码块可单独复制，复制整段对话保留角色和原始 Markdown。
- 离线缓存更新为 `herdr-mobile-v39`。已启用原生消息的用户保存草稿后刷新整页即可。无需重启或重新配对。

本机 `pnpm test` 通过 348 项，`pnpm run check` 通过 28 个 JavaScript 文件，`git diff --check` 通过。
Chromium 模拟 320 × 568、390 × 844 和 1280 × 800，验证横滑、代码复制、主题、切换视图和草稿。
隔离 Herdr 和 Codex 配合本地模拟模型，验证了配对、中文回复、两轮 Markdown 显示和刷新。
本机与局域网入口的静态文件均已核对。实际手机的滚动手感和剪贴板仍需真机确认。

## 2026-12-18 移动会话第二阶段

手机默认优先显示 Codex 原生消息，终端分隔线和状态栏不会进入对话。**⋯ → 显示内容** 可切回原始终端。
本机共享 Codex 后台服务时，Herdr 钩子有时会把会话报到另一个窗格，因此没有用钩子、标题文字或目录猜测对话。

- `1a96f2e` 通过本机 Codex 控制套接字只读查询已加载会话。要求终端标题末尾的 `thread-id` 唯一匹配，
  且目录、来源和状态符合要求。配置见 [中文说明](../README.zh-CN.md#启用-codex-原生消息可选)，新建或恢复会话后生效。
- `ca70540` 区分实时 Codex 窗格的空绑定与历史显示标签。发送前复核对话，遇到变化则停发并重新同步。
  两次均无可验证绑定时仍只有窗格级识别。Herdr 的核对与发送是两次独立操作。
- `public/conversation.js` 只渲染最近最多 8 轮用户消息和最终回复，代码块独立横向滚动。
  审批、等待输入、无法识别或读取失败时使用 Herdr 终端。回复和按键仍走原有控制接口。
- 草稿按窗格和对话保存在页面内存。未确认所属对话的草稿需核对后找回。离线缓存 `herdr-mobile-v37`
  不保存原生消息和对话标识。完整历史、工具步骤和文件差异未接入。

本机 `pnpm test` 通过 333 项，`pnpm run check` 通过 26 个 JavaScript 文件，`git diff --check` 通过。
隔离 Herdr 0.9.1、Codex CLI 0.179.0 和后台服务 0.178.0 配合本地模拟模型，
覆盖同目录同名窗格、分叉、新建、恢复和运行态。390 × 844 Chromium 完成配对、切换显示、
发送中文和自动读回两轮对话。另测了 320 × 568、桌面、深浅色和横滑。浏览器模拟不能代替手机真机验收。

## 2026-12-18 移动会话第一阶段

手机端把任务标题、最近输出和回复框放在同一页。左侧抽屉负责搜索、筛选和切换任务。
手机选中的任务与电脑焦点独立。通知优先打开指定任务，目标失效时停用发送。
切回前台或网络恢复后，页面先核验最新状态，再允许发送。

- `ca67548` 分开了回复、仅输入文字和单发回车。终端按键不会附带草稿。
- `public/app.js` 管理选中任务、输出、草稿和连接。`public/shell.js` 管理主题、弹窗、滑动手势和键盘可见区域。
- 沿用现有接口读取最近 80 行 ANSI 输出。向上翻看会暂停更新。草稿仅存于当前页面内存，刷新、退出或通知重载页面都会清空草稿。
- 前端缓存已更新到 `herdr-mobile-v36`。这次没有改动服务端、依赖或配置。完整历史、工具步骤和文件差异视图留待后续评估。

本机 `node --test` 通过 287 项，`node scripts/check.js` 通过 23 个 JavaScript 文件，`git diff --check` 通过。
隔离 Chromium 和模拟服务验证了配对、通知定位、切换任务、回复、终端按键、电脑显示和主题。
覆盖 320 与 390 像素宽的竖屏、640 × 320 横屏、桌面及键盘弹出后仅剩 220 像素高的场景。
真机输入法、真实推送投递和局域网连接仍需实机验收。

## 2026-09-05 阶段记录

以下记录保留当时的工作区状态和验证结果。另见 [项目优化计划与实施记录](optimization-plan.md)。

已完成批准方案中的代码实现，主要包括：

- LAN 代理显式 CIDR ACL：支持 JSON、环境变量和 CLI，严格校验地址，拒绝连接时直接关闭 TCP。
- 统一限流：API、登录和 LAN 连接使用 token bucket；返回 `429` 与 `Retry-After`，有容量上限和凭据哈希隔离。
- 请求体防护：绝对读取超时、大小限制、`408 request_body_timeout`、`413 body_too_large`，并关闭未消费请求连接。
- 配置指纹：基于有效非秘密配置计算；父子进程配置不一致时返回 `restartRequired/config_mismatch`。
- 启动器与嵌入式启动：传播 ACL、限流、请求体、VAPID、凭据及内部解析后的绝对路径；注入配置可绕过旧 `bridge.json`，避免父子配置分叉。
- Loopback、IPv4/IPv6（含映射地址）识别、IPv6 URL 展示、代理目标地址和 SSRF/请求边界校验已补强。
- 追加边界修复：CLI 显式空值会进入统一校验，`config:null`/继承的文件隔离标记在父子进程保持一致；`stop`/`status` 与 `ensure` 共用配置类型语义。
- 直接构造 `BridgeServer` 时也拒绝 `false`、字符串、数组等伪配置；launcher 注入配置的相对
  `configDir/stateDir/runtime/lock/subscriptions/dedup/socket` 及显式环境别名统一按
  `options.cwd` 解析，避免 detached child 与父进程寻址漂移。
- 推送端点补充展开/映射 IPv6、保留/文档网段、NAT64/6to4 字面量与重定向阻断；自定义持久化路径会自动创建父目录，事件钩子会读取 launcher 传播的 runtime marker 路径。
- 最终边界审计补充：直接 `BridgeServer` 与 loader 对显式空 listener、`lanProxyTargetHost:null`、`~`/相对
  `socketPath` 保持一致；`HerdrSocketClient` 的单次 socket 覆盖值不再把显式空值/非字符串静默回退到默认路径。
- 启动器不会把文件读取的长期 token/secret 无条件放入 detached child 环境；只有注入配置、显式环境/选项或
  不持久化生成场景才传播凭据，并会清除旧别名。推送订阅的 `expirationTime` 现在仅接受有限的非负数标量。
- 启动器注入配置对 `host`、`port`、`lanProxyHost`、`lanProxyPort` 和 `socketPath` 的显式空值统一
  fail-closed，与异步/同步配置加载及直接 `BridgeServer` 构造保持一致，不再静默套用默认监听值。
- 输出接口支持显式的 `source`、`format` 和 `strip_ansi` 读取参数；移动端使用 Herdr 的
  `recent_unwrapped` ANSI 快照，并通过安全的文本节点渲染器保留常见颜色、粗体、下划线等样式，
  复制时自动还原为纯文本。光标移动、备用屏幕和其他未支持的终端控制会降级为可读文本。
- Cookie 的 `Secure` 属性按实际请求协议生成；全局启用 `cookieSecure` 时，HTTPS 仍保持安全属性，
  HTTP-only LAN 访问也不会在登录成功后因浏览器拒发 Cookie 而立即回到登录页。
- README、README.zh-CN.md、socat 连接文档及 TODO 清单已同步更新；两份 README 均说明
  LAN CLI 参数的非持久性、`status` 的 loopback URL 与 detached 启动状态。
- 已提供可选的 Caddy LAN HTTPS 示例和独立的真机/辅助技术验收清单。
- 推送可靠性已补齐：已接收事件先写入有界持久化队列，网络/超时/429/5xx 按退避重试，重启后恢复；
  404/410 会移除失效订阅，状态变化会取消未发送的旧提醒，并提供受保护的 `/api/push/status`。
- 一次性配对码已补齐：`node src/launcher.js pair` 在本机生成 8 位、5 分钟有效、最多使用一次的数字码；
  手机登录页默认使用配对码，访问令牌登录仍可回退。

### 验证结果

最近一次验证结果：

```text
npm test                         163/163 通过
npm run check                    通过
git diff --check                 通过
npm audit --offline --omit=dev --audit-level=moderate  0 vulnerabilities
```

代码知识图谱已在本轮源码状态重新索引（977 nodes / 2746 edges）。

另已做过父进程/ detached child 模拟，确认默认配置、空值回退、旧配置隔离、VAPID/凭据传播，以及自定义相对 `runtime/lock/subscriptions/dedup` 路径和显式环境别名的指纹、路径一致；直接 `BridgeServer` 构造边界、直接/单次 socket 覆盖值和订阅元数据边界也有回归覆盖。

本轮新增推送可靠性和配对回归测试；当前全量测试为 `163/163` 通过。

BrowserOS 本地浏览器初筛也已完成：在 320、375、390 CSS px 以及 200% 根字号下，向导没有水平
溢出；可见按钮、链接和输入框的高度均为 44px；可见图片没有缺失 `alt`；标题层级存在；
`manifest.webmanifest`、PNG/SVG 图标和已激活的 Service Worker 均可从页面读取。该结果只代表桌面
浏览器的设备仿真，不替代真实手机、VPN 路由、安装到主屏幕或读屏器验收。

### 仍未完成或需要人工验收

以下项目不适合仅靠本地单元测试完成，仍需真实主机、手机或浏览器环境：

- 手机 VPN 关闭/开启时的真实 LAN 连接验证。
- 一次性配对码在真实 LAN 上的 CLI 生成、手机输入和过期提示体验。
- 同 Wi‑Fi、VPN 绕行、Basic Auth/token 代理等真实设备访问验证。
- 真实手机上的 320/375/390/桌面/200% 缩放视觉检查（BrowserOS 仿真已通过初筛）。
- 键盘操作与屏幕阅读器可访问性检查（DOM/ARIA 初筛已完成，仍需实际辅助技术）。
- 主流手机浏览器中的 PWA、Service Worker、图标安装行为检查（资源与注册初筛已完成）。
- 主机防火墙端口 `18787` 验证。
- `cookieSecure` 在 HTTP 场景下的人工确认。
- `allowedOrigin` 精确 LAN Origin 的人工确认。

这些项目对应 `todo/lan-web-optimization.md` 中尚未勾选的条目；代码侧 ACL、限流和请求体超时条目已经勾选完成。

### 建议的后续顺序

1. 按 [`docs/lan-acceptance-checklist.md`](lan-acceptance-checklist.md) 在真实手机/同网环境完成
   网络、登录、控制和 VPN 验收。
2. 配置侧已将 `rateLimitMaxEntries` 的下限设为 2（认证 API 同时维护来源与凭据 bucket），并将
   `config:null` 明确定义为“未注入配置”；通用 `TokenBucketLimiter` 仍可供单 bucket 的嵌入场景使用。
3. 自定义 hostname 的推送端点不做运行时 DNS 解析；若启用 `allowCustomPushEndpoints`，需在
   受信 relay 与出口防火墙/代理层固定解析并重复阻断内网目标，不能把静态校验当作 DNS
   rebinding 的充分防护。
4. 运行完整测试和静态检查后，再提交 Git commit；不要覆盖 `public/icon.svg` 的现有用户修改。

### 关键文件

- 配置与指纹：`src/config.js`
- 启动器：`src/launcher.js`
- HTTP 服务与请求体/限流：`src/server.js`
- ACL：`src/network-acl.js`
- 限流器：`src/rate-limit.js`
- TODO 清单：`todo/lan-web-optimization.md`
