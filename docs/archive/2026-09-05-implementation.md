# 局域网实现与验证（2026-09-05，已归档）

> 本页记录当时的实现和验证范围。相关资料有[最初的局域网计划](2026-09-03-lan-web-optimization.md)和[后续优化记录](2026-09-08-optimization-plan.md)。
> 当前状态见[项目进度](../implementation-progress.md)，未完成的现场验证见[手机验收清单](../lan-acceptance-checklist.md)。

## 主要改动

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

## 当时的验证结果

```text
npm test                         163/163 通过
npm run check                    通过
git diff --check                 通过
npm audit --offline --omit=dev --audit-level=moderate  0 vulnerabilities
```

代码知识图谱已在本轮源码状态重新索引（977 nodes / 2746 edges）。

另已做过父进程/ detached child 模拟，确认默认配置、空值回退、旧配置隔离、VAPID/凭据传播，以及自定义相对 `runtime/lock/subscriptions/dedup` 路径和显式环境别名的指纹、路径一致；直接 `BridgeServer` 构造边界、直接/单次 socket 覆盖值和订阅元数据边界也有回归覆盖。

BrowserOS 本地浏览器初筛也已完成：在 320、375、390 CSS px 以及 200% 根字号下，向导没有水平
溢出；可见按钮、链接和输入框的高度均为 44px；可见图片没有缺失 `alt`；标题层级存在；
`manifest.webmanifest`、PNG/SVG 图标和已激活的 Service Worker 均可从页面读取。该结果只代表桌面
浏览器的设备仿真，不替代真实手机、VPN 路由、安装到主屏幕或读屏器验收。
