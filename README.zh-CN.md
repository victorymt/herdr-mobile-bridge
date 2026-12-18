# Herdr Mobile Bridge

[English](README.md) · [简体中文](README.zh-CN.md)

`Herdr Mobile Bridge` 是一个仅支持 Linux 的 Herdr 插件。登录后，你可以在手机上阅读 Codex
对话或终端输出、回复智能体、发送新任务，或切换电脑显示的工作区和窗格。插件监听 Herdr 的
状态变化，通过 Web Push 发送通知。通知不包含对话内容或终端输出。

这个插件就是一组普通的可执行代码。它以当前用户身份运行，但桥接客户端只暴露下文列出的
明确白名单方法，不提供通用的 socket 方法代理。链接或安装前请先阅读源代码。

## 要求

- Linux
- Herdr 0.7.0 或更高版本
- 使用 pnpm 11.25.0 安装依赖需要 Node.js 22.13 或更高版本，开发默认使用 Node.js 24；
  安装后的应用支持 Node.js 20 或更高版本。
- Corepack，用于选择 `package.json` 固定的 pnpm 版本
- 手机与主机之间有可信的局域网连接。可以使用内置 LAN proxy，或手动启动 `socat`
  转发。需要浏览器 Web Push 时，可以把 HTTPS 反向代理绑定到 LAN/VPN 网卡；不需要
  暴露公网端点。

服务默认监听 `127.0.0.1:8787`。建议保持网关只监听回环地址，由反向代理提供 HTTPS；
普通的局域网 HTTP 来源会被浏览器禁用 Web Push。`127.0.0.1` 是运行服务的电脑的回环地址，
所以在手机上打开它时，指向的是手机自己，而不是这台电脑上的服务。

## 安装并链接

在此目录执行：

```bash
corepack enable
pnpm install --frozen-lockfile
herdr plugin link /data/project/herdr-mobile-bridge
herdr plugin config-dir herdr.mobile-bridge
herdr plugin list --plugin herdr.mobile-bridge
```

Herdr 启动时，插件的启动钩子会幂等地启动本地网关。钩子会很快退出，网关则由
`src/launcher.js` 作为独立进程管理。

## 快速配置（推荐）

不熟悉 `bridge.json` 时，直接运行交互式向导：

```bash
pnpm run configure
```

向导会用中文逐步询问访问方式、端口、LAN 网卡和可选的安全设置，自动探测可用网卡，
并把结果安全地写入插件配置目录。已有 `bridge.json` 会先备份为 `bridge.json.bak`，
因此可以重复运行向导；token、桥接密钥和 VAPID 私钥仍由程序单独生成，不会写进这个配置文件。
即使从普通 shell 运行，向导也会自动定位已注册的 Herdr 插件目录；如果要故意使用独立实例，
可传入 `--config-dir` 和 `--state-dir` 覆盖目录。向导结束时会显示电脑/LAN 地址、token 以及
实际使用的目录，等待 Bridge 真正就绪；端口冲突或 LAN proxy 失败时会报告错误，不会误报成功。
配置成功后，普通 shell 中的 `node src/launcher.js pair`、`status`、`token`、`stop` 和 `ensure`
也会自动定位同一个 Herdr 插件目录，无需重复传入路径。

## 首次设置

首次设置会在 Herdr 的插件配置目录中生成高熵浏览器令牌、私有事件桥接密钥和 VAPID 密钥。
如需明确打印设置详情，请执行以下命令（令牌不会写入插件日志）：

```bash
PLUGIN_CONFIG_DIR="$(herdr plugin config-dir herdr.mobile-bridge)"
PLUGIN_STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/herdr.mobile-bridge"
node src/launcher.js setup --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
node src/launcher.js token --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
node src/launcher.js ensure --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
node src/launcher.js status --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
```

`setup` 只负责生成或确认配置和令牌；`ensure` 才会启动 Bridge。浏览器在电脑上访问
`status` 输出的 `url`，默认是 `http://127.0.0.1:8787`。只有当 `status` 显示
`running:true` 时服务才真正就绪。`ensure` 会等待回环监听器成功建立；启用 LAN proxy 时还会
等待代理就绪，然后才发布 `runtime.json` 并返回 `started:true`。启动失败时命令会失败，并可在
状态目录的 `startup-error.log` 中查看原因。
如果出现 `runtime_stale:true`，表示 runtime 标记属于已退出的进程，解决错误后可以忽略它。

在电脑浏览器中打开 `http://127.0.0.1:8787`，在登录表单中输入打印出的令牌。这个地址只能
在运行 Bridge 的电脑上使用。登录后，在右上角 **⋯ → 任务提醒** 中申请通知权限并注册
Web Push 订阅。

`status` 中的 `lan_proxy_host` 如果是 `null`，表示没有启动局域网代理。此时不要打开
`http://电脑局域网地址:18787`；只有用 `--lan-host`/`--lan-port` 启动代理或把它们写入
`bridge.json` 后，该地址才可用。

如需在局域网内使用 HTTPS，可以配置本地反向代理（例如 Caddy），把 LAN 地址上的 HTTPS
请求转发到 `http://127.0.0.1:8787`。监听器只能绑定到 LAN/VPN 网卡，不要发布到互联网。
如果代理会改写 `Host` 请求头，请显式设置代理来源：

可以直接从 [`docs/Caddyfile.lan.example`](docs/Caddyfile.lan.example) 开始，替换其中的
LAN 地址，并让手机信任 Caddy 的本地 CA。示例只绑定指定的 LAN 地址，Basic Auth 仍然是
可选项；证书安装、手机信任和主机防火墙需要根据实际环境完成。

```json
{
  "allowedOrigin": "https://192.168.1.20",
  "cookieSecure": true
}
```

将上述内容保存为 `bridge.json`，位置就是
`node src/launcher.js setup` 输出的目录，然后重启网关。多个可信代理来源可以用逗号分隔。
网关仍应只监听回环地址，绝不要直接把网关发布到公网。

如果只是临时建立可信局域网控制连接，可以用 `socat` 把主机的某个 LAN 地址转发到回环网关：

```bash
socat TCP-LISTEN:18787,bind=192.168.1.20,reuseaddr,fork TCP:127.0.0.1:8787
```

将 `192.168.1.20` 替换为电脑的 LAN 地址，然后在手机上打开
`http://192.168.1.20:18787`。这是原始 HTTP 转发，只能用于可信网络；请限制主机防火墙，
用完后停止转发。需要通知时，应改用 HTTPS 代理。
HTTP 是明文传输，能够观察局域网流量的设备可能读取 Bridge 令牌、会话 Cookie，以及（如果在
其他代理中启用）Basic Auth 凭据。`lanProxyAllowedCidrs` 只对内置 Node proxy 生效；`socat`
不会执行该 ACL，因此必须在主机防火墙或受信反向代理中重复限制来源。
对于这条纯 HTTP 链路，请不要设置 `cookieSecure`，或将其设为 `false`。即使全局启用了该选项，
Bridge 也只会在实际 HTTPS 请求中添加 `Secure`，不会出现 HTTP 登录成功后会话立即失效的情况。
如果显式配置了 `allowedOrigin`，请加入准确的 LAN 来源（例如 `http://192.168.1.20`）；也可以
删除该覆盖项，让同主机访问使用默认值。

启动器也可以直接管理内置 LAN proxy，不必另起一个 `socat` 进程。它会把 LAN 监听器转发到
回环网关，而网关负责代理健康检查和生命周期清理：

```bash
node src/launcher.js ensure --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js status --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js stop
```

在手机上使用 `http://192.168.1.20:18787` 地址。代理是可选功能，应绑定到可信的 LAN 网卡；
它不提供 HTTPS，需要 Web Push 时请使用本地 HTTPS 反向代理。

`--lan-host` 和 `--lan-port` 只对本次命令生效，launcher 不会把它们写入 `bridge.json`。
如果希望 Herdr 重启后仍启用 LAN proxy，请将它们写入
`node src/launcher.js setup` 输出目录中的 `bridge.json`，或设置
`HERDR_LAN_PROXY_HOST` 和 `HERDR_LAN_PROXY_PORT`：

```json
{
  "lanProxyHost": "192.168.1.20",
  "lanProxyPort": 18787
}
```

如果使用一次性的 CLI 参数，请在 `status` 中重复相同的监听器和安全参数。`status` 的 `url`
字段始终描述回环 Bridge（`http://127.0.0.1:8787`）；手机应使用单独的 LAN proxy 地址。
`ensure` 会启动 detached 进程，但会等待回环监听器就绪；启用代理时也会等待
`lan_proxy_running:true`，成功后 `runtime.json` 才会出现。如果启动失败，请检查插件日志和
端口冲突。`pending:true` 表示
另一个 launcher 调用当前持有启动锁；请稍等后轮询 `status`，不要再启动一个副本。

### LAN ACL、限流和请求体超时

内置 Node LAN proxy 可以在 TCP 层根据真实 socket 来源限制网段。在 `bridge.json` 中配置
时，`lanProxyAllowedCidrs` 必须是非空数组；省略这个字段则保持兼容行为，也就是只依靠绑定
地址和主机防火墙：

```json
{
  "lanProxyHost": "192.168.1.20",
  "lanProxyPort": 18787,
  "lanProxyAllowedCidrs": ["192.168.1.0/24", "fd00:1234::/64"],
  "rateLimitPerMinute": 120,
  "rateLimitBurst": 30,
  "rateLimitMaxEntries": 4096,
  "requestBodyTimeoutMs": 10000
}
```

CIDR 也可以通过 `HERDR_LAN_PROXY_ALLOWED_CIDRS`（逗号分隔）、其
`BRIDGE_LAN_PROXY_ALLOWED_CIDRS` 别名或重复使用 `--lan-allow-cidr` 传入。限流相关环境变量分别是
`HERDR_BRIDGE_RATE_LIMIT_PER_MINUTE`、`HERDR_BRIDGE_RATE_LIMIT_BURST`、
`HERDR_BRIDGE_RATE_LIMIT_MAX_ENTRIES` 和
`HERDR_BRIDGE_REQUEST_BODY_TIMEOUT_MS`（对应的 `BRIDGE_*` 别名也支持）。请求体超时上限为
60 秒，`rateLimitMaxEntries` 至少为 2（API 会同时维护来源和凭据两个 bucket）。显式提供的
ACL 或这四个安全整数如果为空或非法，启动会被拒绝。

登录请求按来源固定限制为每分钟 5 次。受保护的 API 使用 IP 和已认证会话分别维护令牌桶；
超过限制时返回 `429`、`error.code=rate_limited` 以及 `Retry-After`。速度过慢或过大的 JSON
请求体分别返回 `408 request_body_timeout` 或 `413 body_too_large`，然后关闭连接。

内置 proxy 是透明的 L4 转发，不信任 `X-Forwarded-For`。经过这条路径时，Bridge 通常只能
看到来自 loopback 的请求。因此，按真实手机 IP 进行的连接级限制由 proxy 执行，HTTP 请求级
限制由 Bridge 的 IP/会话 bucket 执行。如果需要 L7 的客户端 IP 语义，必须让外部 Caddy 等
受信代理自行清理转发头，并实施 ACL/限流。修改这些启动配置后，launcher 不会复用旧进程；
请先执行 `node src/launcher.js stop`，再执行 `ensure`。

在手机上打开 HTTPS 代理地址或 LAN 地址。首次访问时，输入电脑上通过
`node src/launcher.js pair` 生成的一次性配对码。浏览器会保持已认证会话。
使用 HTTPS 时，点 **⋯ → 任务提醒 → 开启提醒** 即可申请推送权限。

## 手机端登录与配对

手机登录页默认使用一次性配对码。电脑上在项目目录执行：

```bash
node src/launcher.js pair
```

命令要求 Bridge 正在运行，并通过本机 owner token 生成 8 位数字码。配对码只在终端显示，
5 分钟内有效且只能使用一次；它不会写入配置、日志、URL 或二维码。手机输入配对码后会换取
当前已有的短期浏览器会话。Bridge 重启后配对码会失效。

也可以在登录页切换为“使用访问令牌”，输入 `node src/launcher.js token` 输出的长期令牌。

使用访问令牌登录会创建 owner 会话，配对码登录只创建普通任务会话。仅 owner 会话可在
**⋯ → 高级诊断** 查看桥接服务和 Herdr 版本、协议、监听地址、socket 与配置目录、内部
workspace/pane ID、持久化状态和推送队列。普通任务界面不显示这些内部标识符。配对会话访问
`/api/diagnostics` 会返回 `403`。

公开的 `/api/discovery` 只提供登录入口所需的 LAN URL、代理就绪状态和 HTTPS 状态；完整网络
拓扑和手工 `socat` 转发命令只出现在 owner 诊断中。

## 手机端控制

手机连接到一个 Herdr 会话。重新打开首页时，浏览器会恢复上次查看且仍可用的任务。
没有可恢复的任务时，优先显示需要介入的任务，再依次尝试电脑当前显示的任务和列表首项。

- 要**切换任务**，点左上角菜单或顶部标题，或从屏幕左边缘向右滑，打开会话抽屉。
  角标表示其他待处理任务的数量。列表优先显示待处理任务，可以按任务名或工作区搜索，也可以按状态筛选。
  点选任务才会切换手机的回复目标，电脑显示保持不变。
- **回复前**先核对顶部的任务名和工作区。在底部输入文字后点向上箭头，终端会收到文字和回车。
  空白回复无法发送。
- 点输入框左侧的 **＋** 打开**终端按键**，可单发回车、方向键、Esc、Tab、退格或 `Ctrl+C`。
  在原生消息视图中，打开按键会先显示终端，读取成功后才能按键。收起按键后继续自动显示消息。
  这些按键都不会附带草稿，发送 `Ctrl+C` 前需要确认。选 **仅输入文字** 可把草稿填入终端，暂不回车。
- 点右上角的铅笔图标，向当前智能体**发送新任务**。输入任务后核对目标并确认。
  如果智能体正在等待选择或输入，请直接回复或使用终端按键。
- 在 **⋯ → 电脑显示** 中选择任务或工作区，点 **在电脑中打开**。手机的回复目标保持不变。
- 在 **⋯ → 外观** 中选择跟随系统、浅色或深色。

回复草稿和新任务草稿按任务分开保存在当前页面的内存中。从抽屉切换回来可继续编辑。
同一窗格里能识别的 Codex 对话各自保留草稿。如果在离线启动或识别对话前写了草稿，
识别成功后点 **找回草稿**，核对内容和目标再放回编辑框。找回时不会自动发送。
重新加载页面或退出登录会清空草稿。**点系统通知时，如果浏览器复用已有页面，也会重新加载
并清空该页的所有草稿。** 离线或当前任务已关闭时，发送按钮会停用。

### 查看最近输出

在 **⋯ → 显示内容** 中选择阅读方式。

- **自动**（默认）优先显示当前 Codex 会话最近最多 8 轮的用户消息和最终回复。长消息可能会截断。
  图片和音频只显示 `[图片]`、`[音频]` 占位符。
  遇到审批、等待交互或无法确认对应会话时，页面会自动显示终端，方便查看提示和操作。
- **原始终端** 始终显示所选 Herdr 窗格最近最多 80 行输出。需要查看命令、运行日志或其他智能体的
  输出时可以使用。复制得到纯文本。

Codex 回复按 Markdown 排版，支持标题、列表、任务勾选、引用、表格、强调、链接和代码。
你输入的消息保留原文。只有 HTTP 和 HTTPS 链接可以点开，图片不会自动加载。
本地文件引用会显示路径和行号，长按可以选中文字。

宽表格和长代码可以单独左右滑动。内容能在一屏内放下时，从屏幕左边缘右滑可以打开会话列表。
JavaScript、TypeScript、Python、JSON、Shell 和 Diff 代码块支持语法配色。
过大的表格会显示 Markdown 原文，过长或过密的代码可能省略配色。格式过于复杂的回复可能按纯文本显示。

点代码块右上角的 **复制** 只复制这段代码。消息在代码中途截断时，该段右上角会显示
**代码已截断**，前面完整的代码仍可单独复制。点对话下方的复制按钮会保留角色标签、
Markdown 原文和截断提示。

前台通常每 3 秒读取一次，任务空闲或已完成时约每 10 秒一次。输出下方显示上次成功读取的时间，
也可以手动刷新。切到后台或离线时，自动读取会暂停。
向上翻看、点 **⋯ → 暂停更新** 或 **清除预览** 都会暂停自动读取。清除预览只影响手机页面。
点 **回到最新** 或 **⋯ → 恢复更新** 可继续跟进。

### 启用 Codex 原生消息（可选）

Bridge 和 Codex CLI 需共用本机的 `$CODEX_HOME`（默认 `~/.codex`）。Bridge 只通过
`$CODEX_HOME/app-server-control/app-server-control.sock` 读取本机 Codex 服务已加载的在用会话，
不会启动或恢复其他会话。回复、按键和新任务仍通过 Herdr 发送。

在 `$CODEX_HOME/config.toml` 的 `[tui]` 段中设置终端标题。如果已有该段，只更新 `terminal_title`。

```toml
[tui]
terminal_title = ["activity", "thread-title", "project-name", "thread-id"]
```

新建或恢复 Codex 会话后，设置会改变本机 Codex 窗口的标题。请把 `thread-id` 放在末尾。
Bridge 只在标题末尾的会话编号能唯一匹配已加载的会话、且窗格前台进程的工作目录与会话目录
完全一致时显示原生消息。手机端任务标题会隐藏该编号。

如果已启用原生消息，且仅更新了网页，先保存草稿再刷新整页即可。若出现更新提示，
点 **重新加载新版**。已有配对继续有效。

从尚未支持原生消息的版本升级时，先保存手机草稿，在项目目录更新依赖并重启 Bridge，再用新配对码登录。
如果平时使用额外的启动参数，请在重启时沿用。

```bash
pnpm install --frozen-lockfile
node src/launcher.js stop
node src/launcher.js ensure
node src/launcher.js pair
```

### 从通知直接处理

点“需要介入”或“任务完成”通知，会优先打开通知指定的任务，电脑显示保持不变。
如需登录，登录后会继续打开原目标。旧版只带 `pane` 参数的链接也可直接进入会话。
如果通知缺少目标或目标已关闭，页面会禁用发送，直到你手动选择可用任务。

通知只包含定位任务所需的智能体、状态和位置信息。对话和终端输出在登录后按需读取，
不会写入推送内容、通知 URL 或桥接状态文件。

### 推送投递

Bridge 接收终端状态事件后会先将通知任务写入本地有界队列，再异步发送到 Web Push 服务。
网络故障、超时、`429` 和 `5xx` 会在 5 分钟有效窗口内按退避重试。Bridge 重启后会继续未完成任务。
失效订阅（`404`/`410`）会自动删除。可在 **⋯ → 任务提醒** 查看本设备待发送的通知和最近投递状态。

### 输出与控制接口

`GET /api/panes/{pane_id}/output` 默认返回终端纯文本。手机以
`source=recent_unwrapped&format=ansi&strip_ansi=0` 请求终端快照，保留常见颜色、粗体和下划线。
复杂的光标移动和备用屏幕控制会降级为可读文本。

原生消息沿用同一接口。如果 `GET /api/state` 中窗格的 `conversation_key` 是非空字符串，可在输出请求中
加上 `view=auto`，并通过 `X-Conversation-Key` 请求头传入该值。匹配成功时读取
`conversation.messages`，原生消息不可用时读取终端输出。

```text
POST /api/control/prompt  { "pane_id": "<public pane id>", "text": "..." }
POST /api/control/input   { "pane_id": "<public pane id>", "text": "...", "keys": ["enter"] }
```

手机在两个 POST 请求中原样传回窗格的 `conversation_key`。值为 `null` 表示当时有 Codex 在运行，
但还无法识别对话。如果这时窗格变成可识别的对话，Bridge 会拒绝旧请求。省略该字段的旧客户端
仍按窗格发送。携带的值与当前状态不符时，读写请求返回 `409 conversation_changed`，请先核对目标。
如果两次都无法识别对话，只能按窗格判断。Herdr 的最后一次核对和实际发送分两步完成。

Herdr 接受请求后，两个端点都会返回 `202`。`agent.prompt` 的任务文本上限为 32 KiB，
`pane.send_input` 的终端文本上限为 8 KiB，每次最多可带 8 个允许的输入按键。
所有修改操作均要求已认证会话和 CSRF 令牌。桥接服务不提供通用的 socket 方法代理，
也不提供关闭窗格或工作区的操作。

## 生命周期与故障排查

```bash
node src/launcher.js status
node src/launcher.js stop
herdr plugin log list --plugin herdr.mobile-bridge
```

在禁用或解除链接插件前，可以先执行 `stop`。Herdr v1 的插件钩子没有关机回调，因此禁用
插件不会追溯终止已经脱离的网关进程。再次启动 Herdr 时会运行 `ensure`：如果进程健康就
复用它，并刷新 socket 路径。

如果监听器、ACL、限流或请求体超时设置与正在运行的进程不同，`ensure` 会返回
`reason=config_mismatch` 和 `restartRequired:true`，但不会杀掉旧进程。请先显式运行 `stop`，
再用新设置运行 `ensure`。

如果会话页提示 Herdr 不可用，请确认会话正在运行，并检查 `status` 显示的 socket 路径是否
仍然存在。网关删除失效的推送订阅后，可从 **⋯ → 任务提醒** 重新注册。
升级已安装的 PWA 后，若看到“新版界面可用”，请先保存草稿内容，再点 **重新加载新版**。

本地检查命令：

```bash
node src/launcher.js status
curl -fsS http://127.0.0.1:8787/healthz
```

`status` 应报告 `running: true` 和 `socket_present: true`。原始的 `socat` 或 TCP 隧道可以
把页面暴露给可信 LAN，但不提供 HTTPS；浏览器会因此在该来源上禁用 Web Push。需要通知时，
请使用只绑定到 LAN/VPN 网卡的 HTTPS 反向代理，绝不要把桥接端口转发到公网。

## 开发

```bash
pnpm install --frozen-lockfile
pnpm run check
pnpm test
```

依赖统一由 `pnpm-lock.yaml` 锁定，pnpm 命令需要 Node.js 22.13 或更高版本。CI 先在
Node.js 24 上冻结安装依赖，再分别使用 Node.js 20、22、24 执行语法检查与完整测试。
如需在 Node.js 20 上检查已经安装依赖的项目，可直接执行 `node scripts/check.js` 和
`node --test`。

语法检查自动扫描 `src`、`public`、`scripts` 及其子目录中的 `.js`、`.mjs`、`.cjs`
文件。测试使用 Node 内置的测试运行器、用于页面交互的 jsdom，以及本地 HTTP/Unix socket
测试服务器，不需要运行中的 Herdr 服务、下载浏览器或真实的推送服务商。可以在一次性的 Herdr 环境中用
`herdr plugin link <path> --disabled` 校验插件清单。

`public/marked.js` 内置了 `marked@18.4.2`，供页面离线解析 Markdown。
发布包 `marked-18.4.2.tgz` 的 SHA-256 为
`87595069257039c0e0930d33d33db2a85dc94fe90035d3ee177832425b99d9df`。
升级时按[英文版开发说明](README.md#development)核对发布包、许可证和 `ReplyTokenizer` 使用的表格规则，
同步更新静态资源和离线缓存版本，运行中文排版和稀疏表格测试。

## 配置文件

运行时配置放在 `HERDR_PLUGIN_CONFIG_DIR` 下；PID/锁数据和浏览器订阅放在
`HERDR_PLUGIN_STATE_DIR` 下。后台启动失败时，错误会记录到状态目录的 `startup-error.log`，
成功启动后自动清理。这两个目录由插件/Herdr 环境创建，并且位于受管理的插件检出目录之外。
请把令牌、桥接密钥和 VAPID 私钥视为凭据。你可以在 `vapid.json` 中提供一对 VAPID 密钥
（字段名为 `publicKey`/`privateKey`），也可以让网关在首次启动时自动生成。如果通过
`HERDR_BRIDGE_VAPID_PUBLIC_KEY` 和 `HERDR_BRIDGE_VAPID_PRIVATE_KEY` 配置密钥，必须同时
提供两个值。

如果需要非默认目录或监听设置，launcher 还支持上文提到的 `--host`、`--port`、`--socket`、
`--config-dir`、`--state-dir` 以及 LAN 参数。对应的环境变量包括
`HERDR_BRIDGE_HOST`/`BRIDGE_HOST`、`HERDR_BRIDGE_PORT`/`BRIDGE_PORT`、
`HERDR_SOCKET_PATH`/`BRIDGE_SOCKET_PATH`、`HERDR_PLUGIN_CONFIG_DIR`（或
`HERDR_MOBILE_BRIDGE_CONFIG_DIR`/`BRIDGE_CONFIG_DIR`），以及
`HERDR_PLUGIN_STATE_DIR`（或 `HERDR_MOBILE_BRIDGE_STATE_DIR`/`BRIDGE_STATE_DIR`）。
除非写入 `bridge.json` 或导出为环境变量，命令行值只对本次调用生效。

事件钩子通常会从 `runtime.json` 找到回环网关并向其发送请求。如果确实要把事件路由到远程
网关，请设置 `HERDR_BRIDGE_EVENT_URL`，并通过 `HERDR_BRIDGE_EVENT_ALLOWED_ORIGINS` 显式
允许准确的 HTTPS 来源（多个来源用逗号分隔）。浏览器的 `allowedOrigin` 设置不能替代这个
钩子来源白名单。

默认情况下，推送订阅只允许严格的 HTTPS 服务商来源。私有地址、本地地址、元数据地址和明文
端点会在持久化及发送前被拒绝。自定义 relay 必须显式启用，并且应保持在 LAN 范围内：

```text
HERDR_BRIDGE_ALLOW_PUSH_RELAY=true
HERDR_BRIDGE_ALLOW_CUSTOM_PUSH_ENDPOINTS=true
HERDR_BRIDGE_PUSH_ENDPOINT_ALLOWLIST=relay.example.test
HERDR_BRIDGE_PUSH_TIMEOUT_MS=5000
```

超时时间上限为 60 秒。不要在不可信网络中启用 relay 或自定义端点开关；浏览器令牌只能保护
控制 API，不能代替 HTTPS 或主机防火墙。

静态端点校验不会替自定义 hostname 做 DNS 解析，这样可以避免校验与实际连接之间的 TOCTOU
问题，但也意味着它无法单独保证 DNS rebinding 不会把域名解析到内网。启用自定义端点时，
请使用固定解析的受信 relay，并在出口防火墙或代理层拒绝私网、回环和云元数据网段；不要把
`allowCustomPushEndpoints` 当作公网 SSRF 防护边界。
