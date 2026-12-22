# Herdr Mobile Bridge

[English](README.md) · [项目指南](docs/README.md) · [当前进度](docs/implementation-progress.md) · [手机验收清单](docs/lan-acceptance-checklist.md)

在手机浏览器里查看 Herdr 任务、阅读 Codex 对话、回复智能体，或切换电脑上显示的窗格。
手机和电脑可以各看一个任务。需要任务提醒时，可通过局域网 HTTPS 启用 Web Push。

**已经安装？** 直接[配对登录](#手机端登录与配对)、[查看操作方法](#手机端控制)、[启用 Codex 消息](#启用-codex-原生消息可选)或[排查连接问题](#生命周期与故障排查)。

## 要求

- 电脑使用 Linux、Herdr 0.7.0 或更高版本，并已启动 Herdr 会话。
- 安装依赖需要 Corepack 和 Node.js 22.13 或更高版本。项目固定使用 pnpm 11.25.0，开发使用 Node.js 24。安装后可在 Node.js 20 或更高版本上运行。
- 手机与电脑接入同一个可信网络。普通 HTTP 会明文传输配对码、Cookie 和任务内容。仅向可信设备开放端口，避免公网转发。

## 安装并链接

插件以当前用户身份运行。先检查源码，再在仓库根目录执行以下命令。配置向导会显示长期访问令牌，请在私密终端操作。

```bash
corepack enable
pnpm install --frozen-lockfile
herdr plugin link "$PWD"
herdr plugin config-dir herdr.mobile-bridge
herdr plugin list --plugin herdr.mobile-bridge
pnpm run configure
```

### 快速配置（推荐）

1. 选 **手机 LAN HTTP**，再选与手机处于同一局域网的电脑 IP 地址。保留默认端口时，手机地址类似 `http://192.168.1.20:18787`。请把下文的 `192.168.1.20` 换成电脑的实际地址。
2. 向导询问是否立即启动或应用配置时，选“是”。若 Bridge 已在运行，向导会单独询问是否重启。重启会让所有手机登录和配对码失效，先另存草稿。
3. 核对向导显示的地址和目录，然后检查运行状态。

```bash
node src/launcher.js status
```

确认 `running`、`socket_present` 和 `lan_proxy_running` 均为 `true`，`restart_required` 为 `false`。
用手机打开向导显示的局域网地址。`status.url` 默认是电脑本机的 `http://127.0.0.1:8787`，在手机上输入它会访问手机自己。

下次可直接运行 `pnpm run configure` 修改设置。向导先保存 `bridge.json`，已有配置会备份为 `bridge.json.bak`。若只保存了配置，按[启动和排障说明](#生命周期与故障排查)应用。
只在电脑访问可选 **仅电脑本机**。要用推送，选 **HTTPS 反向代理** 或 **LAN + HTTPS**，再[单独配置 HTTPS 代理](#局域网和-https)。

## 手机端登录与配对

在电脑的项目目录执行以下命令。如果启动时用了临时参数，`status` 和 `pair` 都要[沿用同一组参数](#局域网和-https)。

```bash
node src/launcher.js pair
```

在手机登录页选择 **配对码登录**，输入电脑终端显示的 8 位数字，点 **连接 Herdr**。二维码只含入口地址。
配对码 5 分钟内有效，用一次、输错 5 次或生成新码后即失效。每分钟最多生成 5 次。登录会话默认有效 7 天，Bridge 重启后需重新配对。

配对登录可以操作任务。要查看版本、监听地址、目录、内部窗格编号和推送队列等信息，
在可信设备上选 **使用访问令牌**，输入 `node src/launcher.js token` 显示的长期令牌，再打开 **⋯ → 高级诊断**。
配对会话访问 `/api/diagnostics` 会收到 `403`。公开的 `/api/discovery` 仅返回登录所需的局域网地址、代理就绪状态和 HTTPS 状态。

## 手机端控制

手机连接到一个 Herdr 会话。重新打开首页时，浏览器会恢复上次查看且仍可用的任务。
没有可恢复的任务时，优先显示需要介入的任务，再依次尝试电脑当前显示的任务和列表首项。

- 要**切换任务**，点左上角菜单或顶部标题，或从屏幕左边缘向右滑，打开会话抽屉。
  角标表示其他待处理任务的数量。列表优先显示待处理任务，可以按任务名或工作区搜索，也可以按状态筛选。
  点选任务才会切换手机的回复目标，电脑显示保持不变。
- **回复前**先核对顶部的任务名和工作区。在底部输入文字后点向上箭头，终端会收到文字和回车。
  空白回复无法发送。
- 点输入框左侧的 **＋** 打开**终端按键**。默认布局中，第一行第五个键是 `Shift+Tab`，点一次就发送这个组合键。当前不支持单独按住 `Shift`。
  还可以单发回车、方向键、Esc、Tab、退格或 `Ctrl+C`。[按键布局](#热更新终端按键和样式)可以调整。
  从消息视图打开按键会先切到终端。Codex 窗格成功读到当前终端的非空内容后，才能按键或仅输入文字。
  暂停更新时收起按键，页面仍会保持暂停。
  单发按键会保留草稿，发送 `Ctrl+C`、`Ctrl+D` 或 `Ctrl+Z` 前需要确认。选 **仅输入文字** 可把草稿填入终端，暂不回车。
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

- **自动**（默认）优先显示当前 Codex 会话最近最多 8 轮的用户消息和最终回复。最新一轮会实时显示生成中的回复、进度说明和最近 8 条工具状态。长消息可能会截断。
  图片和音频只显示 `[图片]`、`[音频]` 占位符。
  尚未发送消息的 Codex 会话显示“新对话”。遇到审批、等待交互或无法读取原生消息时，页面会自动显示终端，输出下方会注明原因。
- **原始终端** 始终显示所选 Herdr 窗格最近最多 80 行合并软换行后的输出。需要查看命令、运行日志或其他智能体的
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

前台打开正在执行的 Codex 对话时，页面会接收实时更新，中途进入也能看到已经生成的部分。生成中的代码块合拢后才可单独复制。
如果无法连接实时更新，页面会保留当前内容，约每 3 秒重新读取。终端通常也每 3 秒读取一次，空闲或完成时约每 10 秒一次，读取出错后约每 15 秒重试。离线或切到后台会暂停自动读取。
向上翻看、点 **⋯ → 暂停更新** 或 **清除预览** 都会暂停更新。清除预览只影响手机页面。
输出下方显示上次读取时间，可手动刷新一次。点 **回到最新** 或 **⋯ → 恢复更新** 可继续自动跟进。

### 启用 Codex 原生消息（可选）

Bridge 和 Codex CLI 需要共用本机的 `$CODEX_HOME`（默认 `~/.codex`）。Bridge 通过
`$CODEX_HOME/app-server-control/app-server-control.sock` 读取已加载的对话。所有输入仍由 Herdr 发送。

普通读取只取快照。要跟进正在生成的文字，Bridge 会先核对已加载的会话和执行状态，再用 `thread/resume` 加入当前会话接收事件。它不更改运行配置，也不代答审批。核对与加入分两步完成，若会话恰好在这期间被卸载，Codex 可能重新加载它。

在 `$CODEX_HOME/config.toml` 中找到 `[tui]`。保留 `terminal_title` 原有的标题项，把 `thread-id` 放在最后。如果没有 `[tui]`，可添加以下配置。如果原来是 `terminal_title = []`，请用示例中的完整列表替换空列表。

```toml
[tui]
terminal_title = ["activity", "thread-title", "project-name", "thread-id"]
```

新建或恢复会话后，这项设置会影响本机其他 Codex 窗口标题。手机任务标题会隐藏编号。
只有标题末尾的编号唯一匹配本机已加载的会话、前台进程工作目录与会话目录完全一致，且来源和状态符合要求时，才显示原生消息。
最近 8 轮最多保留 32 条消息，单条上限为 16,384 个 UTF-16 码元，总上限为 65,536 个。

### 从通知直接处理

点“需要介入”或“任务完成”通知会打开对应窗格，电脑焦点保持不变。需要登录时，登录后继续定位。
旧版只带 `pane` 参数的链接仍可用。目标缺失或已关闭时，请手动选择可用任务后再发送。
同一窗格可能已切换到其他 Codex 对话，回复前请核对当前内容。

通知只含定位任务所需的智能体、状态和位置信息。页面在登录后读取正文。推送、通知 URL 和 Bridge 状态文件都不含对话或终端输出。
离线时浏览器可以显示已缓存的任务摘要，摘要不包含正文、草稿或 `conversation_key`。Service Worker 不缓存 API 请求。

### 推送投递

在支持推送的 [HTTPS 页面](#局域网和-https)打开 **⋯ → 任务提醒 → 开启提醒**，允许通知。这里会提示本设备的订阅是否有效、通知是否正在发送或重试。
Bridge 先把通知写入本地有界队列，再异步投递。遇到网络故障、超时、`408`、`429` 或 `5xx` 时，Bridge 会在 5 分钟内逐步延长间隔重试，重启后可继续投递。任务状态变化后会取消已不适用的排队提醒。
失效订阅（`404` 或 `410`）会自动删除，请在手机上重新开启提醒。

## 生命周期与故障排查

Herdr 启动时，插件钩子运行 `ensure`，随后退出。Bridge 在独立进程中运行。下面的检查使用默认回环端口，改过端口时请相应替换。

```bash
node src/launcher.js status
curl -fsS http://127.0.0.1:8787/healthz
herdr plugin log list --plugin herdr.mobile-bridge
```

| 现象 | 下一步 |
| --- | --- |
| `pair` 提示未运行 | 核对 `config_dir` 和 `state_dir` 是否指向预期实例。`running` 只检查进程身份，`runtime_stale` 表示记录与进程不匹配。确认未运行后执行 `node src/launcher.js ensure`，再检查状态。 |
| 电脑能打开，手机打不开 | `/healthz` 只检查 HTTP。使用内置代理时，核对 `lan_proxy_host`、`lan_proxy_port` 和 `lan_proxy_running`。检查防火墙、无线隔离和 VPN 局域网权限。 |
| 登录后仍无法查看任务 | `socket_present` 只表示套接字文件存在。确认 Herdr 会话可用，核对启动时的套接字路径。登录被拒绝时检查浏览器来源、协议和端口。 |
| `ensure` 返回 `pending:true` | 另一个启动器持有锁。稍后再查 `status`。回环监听成功后写入 `runtime.json`，局域网代理就绪后再更新。启用代理时，`ensure` 会等待两者就绪。 |
| 启动失败 | 查看状态目录的 `startup-error.log` 和插件日志，检查端口占用。启动成功后会清理错误日志。 |
| `restart_required:true` | 先查看 `restart_reason`，核对目录、监听地址、套接字和安全参数。配置不匹配时，`ensure` 返回 `reason=config_mismatch` 和 `restartRequired:true`，旧进程继续运行。 |

### 热更新终端按键和样式

热更新从 v46 开始可用。**整页重载会清空草稿。** 从旧版升级时，先另存草稿，再点 **重新加载新版**。
如果没有提示，刷新页面查看新版。只更新网页时，已有登录继续有效。

登录后，手机页面在前台且已连接时，每 30 秒检查一次更新。也可以打开“会话”列表，点顶部的 **刷新任务**。
展开终端按键或正在发送时，页面会等到收起面板且发送结束后再检查。
热更新保留当前任务、两种草稿和输入框选区。状态连接和实时输出会继续，暂停阅读时仍保持暂停。

在电脑上编辑 [public/ui.json](public/ui.json)。`shell` 必须与页面加载的 `app.js` 版本一致，例如 `app.js?v=46` 对应 `"shell": 46`。

- **调整按键**只改 `keys`。按显示顺序列出按键，至少保留一个，不能重复。例如 `["escape", "tab", "shift+tab", "enter"]`。
  除默认按键外，还支持 `ctrl+a`、`ctrl+d`、`ctrl+e`、`ctrl+l`、`ctrl+u`、`ctrl+w` 和 `ctrl+z`。
- **更新样式**时，先确认 `public/styles.css` 和 `public/conversation.css` 都已完整写入，再把 `styles` 加 1，例如从 `0` 改为 `1`。
  建议先写临时文件，再替换原文件。恢复旧样式时也要增加版本号。

配置无效、下载失败或任一份样式表没有可用规则时，页面保留原界面，下次再试。
浏览器可能接受只写了一部分的样式表。如果错误样式已经生效，修复后再把 `styles` 加 1。
启用离线缓存后，离线重新打开会使用缓存的默认布局和样式，重新连接后再检查更新。

### 更新和重启

**修改 HTML 或 JavaScript** 后，先另存草稿，再刷新页面或点 **重新加载新版**。无需重启 Bridge。

**升级后台或应用新的启动设置**时，若更新了依赖，先运行 `pnpm install --frozen-lockfile`。
确认选对实例并另存所有手机草稿。以下步骤会让手机登录和配对码失效。

```bash
node src/launcher.js stop
node src/launcher.js status
```

`stop` 只发送 `SIGTERM`。重复执行 `node src/launcher.js status`，直到 `running` 为 `false`。
若要禁用插件或解除链接，到这里即可。Herdr v1 插件没有关闭回调，禁用插件不会终止已有 Bridge 进程。
若要重启，沿用所需的实例参数执行以下命令。

```bash
node src/launcher.js ensure
node src/launcher.js status
```

核对状态后[重新配对](#手机端登录与配对)。

## 局域网和 HTTPS

日常使用建议通过向导把设置写入 `bridge.json`。Bridge 保持监听 `127.0.0.1:8787`，手机经下列入口访问。

| 入口 | 手机地址示例 | 适用场景 |
| --- | --- | --- |
| 内置局域网代理 | `http://192.168.1.20:18787` | 可信局域网内查看和回复，支持来源网段限制 |
| HTTPS 反向代理 | `https://192.168.1.20` | 加密访问和 Web Push，手机需信任证书 |
| 临时 socat 转发 | `http://192.168.1.20:18787` | 已有回环服务，需要临时连接手机，端口不能与内置代理冲突 |

**内置代理**可由 `lanProxyHost`、`lanProxyPort` 或环境变量 `HERDR_LAN_PROXY_HOST`、`HERDR_LAN_PROXY_PORT` 配置。
如果只用命令行临时启用，启动、查询和配对都要传相同的监听和安全参数。命令行参数不会写回配置文件。
以下示例适用于尚未运行的实例。先看 `status` 输出，确认代理就绪后再执行最后一行。

```bash
node src/launcher.js ensure --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js status --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js pair --lan-host 192.168.1.20 --lan-port 18787
```

**HTTPS 反向代理**可参考 [Caddy 示例](docs/Caddyfile.lan.example)。替换局域网地址，只绑定可信的 LAN 或 VPN 网卡，并让手机信任 Caddy 的本地 CA。需要额外认证时可启用示例中的 Basic Auth。将以下字段合并到 `bridge.json`。

```json
{
  "allowedOrigin": "https://192.168.1.20",
  "cookieSecure": true
}
```

`allowedOrigin` 要与浏览器实际来源一致，包括协议、主机名和非默认端口。配置列表后，只允许精确匹配的浏览器来源。选择 **LAN + HTTPS** 时要同时填入两个来源，例如 `http://192.168.1.20:18787,https://192.168.1.20`。若电脑还要通过回环地址登录，也要加入 `http://127.0.0.1:8787`。
只有普通 HTTP 时，省略 `cookieSecure` 或设为 `false`。两种协议共用时，启用该选项只会给实际 HTTPS 请求的 Cookie 添加 `Secure`。

**临时转发**可按 [socat 连接指南](docs/socat-phone-connection.html)操作。以下命令在前台运行，用完按 `Ctrl+C` 停止转发。

```bash
socat TCP-LISTEN:18787,bind=192.168.1.20,reuseaddr,fork TCP:127.0.0.1:8787
```

`socat` 不执行内置代理的 `lanProxyAllowedCidrs` 规则。请用主机防火墙限制来源。明文 HTTP 还会暴露访问令牌或额外配置的 Basic Auth 凭据。

### LAN ACL、限流和请求体超时

下面的 `bridge.json` 示例限制了内置代理可接受的来源网段。按实际网络调整 `lanProxyAllowedCidrs`，该数组不能为空。省略时只靠绑定地址和主机防火墙限制连接。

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
60 秒，`rateLimitMaxEntries` 至少为 2（API 需要分别记录来源和凭据）。显式提供的
ACL 或这四个安全整数如果为空或非法，启动会被拒绝。

每个来源最多可连续尝试登录 5 次，之后按每分钟 5 次的速度恢复额度。受保护的 API 分别按 IP 和已认证会话限流。
超过限制时返回 `429`、`error.code=rate_limited` 以及 `Retry-After`。速度过慢或过大的 JSON
请求体分别返回 `408 request_body_timeout` 或 `413 body_too_large`，然后关闭连接。

内置代理根据 TCP 对端地址检查手机的来源网段。Bridge 通常只能看到来自回环地址的连接，不信任 `X-Forwarded-For`。若要按手机 IP 限制 HTTP 请求，在可信反向代理上清理转发头并实施限流和访问控制。修改启动设置后按[重启步骤](#更新和重启)应用。

## 配置文件

向导和启动器共用目录选择逻辑，依次检查命令行目录参数、环境变量、Herdr 已注册的插件目录，最后使用独立实例的 XDG 目录。
只指定一个目录也会跳过 Herdr 自动查找。自定义实例时一起指定 `--config-dir` 和 `--state-dir`，通过 `status` 核对实际路径。

- 配置目录保存 `bridge.json` 和凭据。`setup` 创建或读取凭据并显示长期访问令牌，`token` 也会显示令牌。两条命令都不会启动 Bridge。
- 状态目录保存运行标记、锁、浏览器订阅和投递队列。配置与状态都应保存在仓库外。
- 访问令牌、事件桥接密钥和 VAPID 私钥都要保密。首次启动可以自动生成 VAPID 密钥，也可在 `vapid.json` 同时提供 `publicKey` 和 `privateKey`，或同时设置 `HERDR_BRIDGE_VAPID_PUBLIC_KEY` 和 `HERDR_BRIDGE_VAPID_PRIVATE_KEY`。

如果需要非默认目录或监听设置，启动器还支持上文提到的 `--host`、`--port`、`--socket`、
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

推送订阅默认只接受已知服务商的 HTTPS 地址，使用 443 端口。保存和投递前都会排除私有、本机、元数据和明文地址。
下面的配置在默认服务商之外，允许指定域名及其所有子域名。请替换为你信任的域名。

```text
HERDR_BRIDGE_PUSH_ENDPOINT_ALLOWLIST=relay.example.test
HERDR_BRIDGE_PUSH_TIMEOUT_MS=5000
```

推送超时上限为 60 秒。`HERDR_BRIDGE_ALLOW_CUSTOM_PUSH_ENDPOINTS=true` 会跳过域名白名单并放宽端口限制。需要限制域名时请保持关闭。
只有缺少标准 Web Push 发送条件时，`HERDR_BRIDGE_ALLOW_PUSH_RELAY=true` 才允许通过 HTTPS POST 直接向可信中继投递。请将中继的使用范围限制在可信局域网内，并保留防火墙限制。

静态校验不会解析自定义主机名，无法防止 DNS 重绑定将域名指向内网。启用自定义端点时，
请使用固定解析的可信中继，并在出口防火墙或代理层拒绝私网、回环和云元数据网段。
单靠 `allowCustomPushEndpoints` 无法防止服务端请求伪造（SSRF）。

## 输出与控制接口

先用 `GET /api/state` 获取目标窗格的公开编号和可选的 `conversation_key`。

`GET /api/panes/{pane_id}/output` 默认返回终端纯文本。手机以
`source=recent_unwrapped&format=ansi&strip_ansi=0` 请求终端快照，保留常见颜色、粗体和下划线。
复杂的光标移动和备用屏幕控制会降级为可读文本。

当 `conversation_key` 是非空字符串时，在读取输出的请求头 `X-Conversation-Key` 中传入该值。
要尝试读取原生消息，再加上查询参数 `view=auto`。匹配成功时读取
`conversation.messages`。已确认的新对话返回 `status: "idle"` 和空消息数组。原生消息不可用时读取终端输出。助手消息中的 `kind: "progress"` 表示进度说明，`kind: "tool"` 表示工具状态。

当响应顶层包含 `live: true` 时，可携带相同的 `X-Conversation-Key` 和登录凭据请求 `GET /api/panes/{pane_id}/output/live`。
响应类型为 `application/x-ndjson`。每个非空行都包含 `pane_id` 和完整的 `conversation`，应替换当前显示的消息。`streaming: true` 表示文字还在生成。空行用于保活。
收到有效消息后连接正常结束时，重新读取一次 `view=auto` 获取最终结果。收到 `204` 或连接失败时，恢复定时读取。切换对话时取消旧连接。

浏览器使用 Cookie 登录后，控制请求需要 `X-CSRF-Token` 请求头。以下示例中的占位符要替换为同一次状态读取返回的值。

```text
POST /api/control/prompt
{"pane_id":"<pane_id>","conversation_key":"<conversation_key>","text":"..."}

POST /api/control/input
{"pane_id":"<pane_id>","conversation_key":"<conversation_key>","text":"...","keys":["enter"]}
```

两个 POST 都应原样传回 `conversation_key`。值为 `null` 表示 Codex 正在运行但暂时无法识别对话，请保留 JSON `null`。
如果状态中没有该字段，则省略它。省略时沿用旧客户端按窗格发送的行为，不核对对话。

携带的标识已变化时，读写请求会返回 `409 conversation_changed`。重新同步并核对目标后再决定是否发送，切勿自动重试。
两次都无法识别对话时只能核对窗格。Herdr 的最后一次核对和实际发送分两步完成。

Herdr 接受后两个端点都返回 `202`。`agent.prompt` 任务文本上限为 32 KiB，`pane.send_input` 终端文本上限为 8 KiB，按 UTF-8 字节计。每次输入最多带 8 个允许的按键。
Bridge 只开放指定操作，不提供通用套接字代理或关闭窗格、工作区的接口。

## 开发

[项目指南](docs/README.md)列出了各模块的入口和回归测试。提交前在仓库根目录运行本地检查。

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
页面用 Marked 分词后自行构建 DOM。升级前核对发布包和 `ReplyTokenizer` 的表格规则，记录新的摘要。
复制 `lib/marked.esm.js` 时去掉末尾的 source map 指令，在文件末尾以块注释附上完整 `LICENSE`。
同时更新静态资源和 Service Worker 缓存版本，运行上面的检查，特别留意中文排版和稀疏表格测试。
