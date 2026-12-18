# `node src/launcher.js pair` 误报 “Bridge 未运行” 分析报告

> **已于 2026-11-18 修复。** `88796e3` 统一目录发现，`a577e99` 调整启动就绪检查。
> 下文保留当时的故障现场，进程号、路径、行号和临时操作仅适用于该次排查。
> 日常处理请用[当前排障步骤](../../README.zh-CN.md#生命周期与故障排查)。

- 日期：2026-11-18
- 环境：Linux，Node.js v24.15.0，Herdr 插件 `herdr.mobile-bridge`
- 结论：**Bridge 实际正在运行，但 `pair` 读取了另一套状态目录中的陈旧 `runtime.json`。**
- 影响：`pair` 在 Bridge 健康、端口可访问的情况下仍返回：
  `herdr-mobile-bridge launcher failed: Bridge 未运行，请先执行 node src/launcher.js ensure`

## 1. 摘要

现场同时存在两套配置/状态目录：

| 用途 | 配置目录 | 状态目录 | 当前状态 |
| --- | --- | --- | --- |
| Herdr 插件实例 | `/home/cv/.config/herdr/plugins/config/herdr.mobile-bridge` | `/home/cv/.local/state/herdr/plugins/herdr.mobile-bridge` | Bridge PID 3992 正在运行，`/healthz` 返回 200 |
| 独立/默认实例 | `/home/cv/.config/herdr-mobile-bridge` | `/home/cv/.local/state/herdr-mobile-bridge` | `runtime.json` 指向已退出的 PID 7444，是陈旧标记 |

`pnpm run configure` 会自动发现 Herdr 插件目录，因此它把配置写进 Herdr 插件目录并启动/应用了 PID 3992。
但是直接运行 `node src/launcher.js pair` 时，进程环境中没有 `HERDR_PLUGIN_CONFIG_DIR` / `HERDR_PLUGIN_STATE_DIR`，launcher 回退到独立目录，于是检查到 PID 7444 已退出并报错。

因此，“`pnpm run configure` 已配置好”与 “`pair` 认为 Bridge 没运行”并不矛盾：**两者使用的不是同一套目录。**

## 2. 现场证据

### 2.1 Bridge 的真实运行状态

- PID 3992 于 `2026-11-18 09:45:05 +08:00` 启动。
- 监听：
  - `127.0.0.1:8787`
  - `10.120.79.123:18787`
- `GET http://127.0.0.1:8787/healthz` 返回 HTTP 200：
  `{"ok":true,"service":"herdr-mobile-bridge"}`

### 2.2 插件状态目录中的标记有效

`/home/cv/.local/state/herdr/plugins/herdr.mobile-bridge/runtime.json`：

```json
{
  "pid": 3992,
  "host": "127.0.0.1",
  "port": 8787,
  "entry": "/data/project/herdr-mobile-bridge/src/index.js",
  "process_start_time": "8864",
  "started_at": "2026-11-18T01:45:06.568Z",
  "lan_proxy_running": true,
  "lan_proxy_host": "10.120.79.123",
  "lan_proxy_port": 18787
}
```

使用显式插件目录执行 `status`，结果为：

```json
{
  "running": true,
  "pid": 3992,
  "runtime_stale": false,
  "lan_proxy_running": true
}
```

### 2.3 默认状态目录中的标记已陈旧

`/home/cv/.local/state/herdr-mobile-bridge/runtime.json` 指向 PID 7444，但 PID 7444 不存在。
同目录的 `startup-error.log` 最后一行是：

```text
2026-11-18T01:48:14.800Z listen EADDRINUSE: address already in use 127.0.0.1:8787
```

不带参数执行 `status` 的结果为：

```json
{
  "running": false,
  "runtime_stale": true,
  "stale_pid": 7444,
  "config_dir": "/home/cv/.config/herdr-mobile-bridge",
  "state_dir": "/home/cv/.local/state/herdr-mobile-bridge"
}
```

`pair` 正是走到这个分支后拒绝继续。

## 3. 问题链路

```text
pnpm run configure
  └─ resolveWizardPaths() 自动执行 herdr plugin config-dir herdr.mobile-bridge
      └─ 得到插件配置目录
          ├─ 写入插件目录中的 bridge.json
          ├─ 使用插件 stateDir 启动/应用 Bridge
          └─ PID 3992 成功监听 127.0.0.1:8787

node src/launcher.js pair
  └─ pairBridge()
      ├─ resolvePaths(process.env) 未发现 HERDR_PLUGIN_* 环境变量
      ├─ 回退到独立目录：
      │   ├─ config: ~/.config/herdr-mobile-bridge
      │   └─ state:  ~/.local/state/herdr-mobile-bridge
      ├─ 读取默认 state 下的 runtime.json
      ├─ 发现 PID 7444 已退出
      └─ 抛出 “Bridge 未运行，请先执行 node src/launcher.js ensure”
```

也就是说，失败点不是 HTTP 服务，也不是配对接口，而是 **pair 在发起 HTTP 请求前的本地 PID 检查**。

在 `src/launcher.js` 中：

- `pairBridge()` 先检查 `paths.runtimePath` 是否存在；
- 再调用 `statusBridge()`；
- 只要 `status.running === false`，直接抛错，尚未访问 `http://127.0.0.1:8787`。

## 4. 代码层面的根因与放大因素

### 根因 A：configure 与 launcher 使用不同的默认目录发现策略

`scripts/configure.js` 会主动发现 Herdr 插件：

- `scripts/configure.js:116-121` 的注释明确说明普通 shell 下也要定位已注册插件目录；
- `scripts/configure.js:142-162` 调用：
  `herdr plugin config-dir herdr.mobile-bridge`
  并推导对应的插件状态目录。

launcher 的 `pair` 则直接调用：

- `src/launcher.js:978`
  `resolvePaths(options.env || process.env, options)`

`resolvePaths()` 只有在环境中存在 `HERDR_PLUGIN_CONFIG_DIR` / `HERDR_PLUGIN_STATE_DIR` 时才使用插件目录，否则回退到：

- `~/.config/herdr-mobile-bridge`
- `~/.local/state/herdr-mobile-bridge`

见 `src/config.js:107-124`。

这就造成：

- `pnpm run configure`：写入 Herdr 插件目录；
- `node src/launcher.js pair`：读取独立目录。

### 放大因素 B：`ensure` 在子进程真正监听成功前写入 runtime 标记

`ensureBridge()` 的当前流程是：

1. 检查现有 runtime 中的 PID；
2. 没有有效 PID 时获取锁并 spawn 子进程；
3. 立即把新子进程 PID 写入 `runtime.json`；
4. 子进程随后才尝试监听端口。

见 `src/launcher.js:621-638`、`src/launcher.js:786-806`。

因此默认目录中的一次 ensure 调用可能：

1. 不知道 PID 3992 已占用 8787；
2. spawn 新 PID 7444；
3. 先把 7444 写入默认 runtime；
4. 子进程因 `EADDRINUSE` 退出；
5. runtime 保持指向已退出的 7444。

这形成了当前看到的“进程已死、标记仍在”的陈旧状态。

### 放大因素 C：`pair` 把“本地 marker 失效”等同于“Bridge 未运行”

Bridge 的 `/healthz` 实际可访问，但 `pair` 没有把以下信息区分开：

- runtime marker 缺失；
- runtime marker 指向已退出进程；
- marker 失效但端口上存在健康 Bridge；
- 端口被其他实例占用；
- 当前进程没有权限检查目标 PID。

错误信息统一为“Bridge 未运行”，容易误导用户继续执行错误的 `ensure`。

## 5. 为什么不要再直接执行不带参数的 `ensure`

当前默认目录下已经存在陈旧 marker。直接执行：

```bash
node src/launcher.js ensure
```

仍会使用独立目录，并且 8787 已被插件实例 PID 3992 占用。它可能再次 spawn 一个必然失败的子进程，并再次覆盖默认目录中的 runtime 标记。

## 6. 当前可用的恢复方式

### 推荐：让所有 launcher 命令显式指向 Herdr 插件目录

```bash
PLUGIN_CONFIG_DIR="$(herdr plugin config-dir herdr.mobile-bridge)"
PLUGIN_STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/herdr.mobile-bridge"

node src/launcher.js status \
  --config-dir "$PLUGIN_CONFIG_DIR" \
  --state-dir "$PLUGIN_STATE_DIR"

node src/launcher.js pair \
  --config-dir "$PLUGIN_CONFIG_DIR" \
  --state-dir "$PLUGIN_STATE_DIR"
```

已实际验证：使用上述两份显式目录执行 `pair` 成功，返回 8 位配对码及有效过期时间；报告不记录配对码内容。

如果希望后续普通 shell 默认也使用插件目录，可在当前 shell 导出：

```bash
export HERDR_PLUGIN_CONFIG_DIR="$(herdr plugin config-dir herdr.mobile-bridge)"
export HERDR_PLUGIN_STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/herdr.mobile-bridge"
```

然后直接运行：

```bash
node src/launcher.js pair
```

### 可选：清理默认目录的陈旧 marker

只有在确认 PID 7444 已退出、且不再需要默认独立实例时，才考虑清理：

```text
~/.local/state/herdr-mobile-bridge/runtime.json
~/.local/state/herdr-mobile-bridge/startup-error.log
```

本报告未执行删除操作。

## 7. 长期修复建议

### 修复 1：统一目录解析策略

把 `resolveWizardPaths()` 的 Herdr 插件自动发现能力提取为共享函数，供以下命令在无显式参数、无 `HERDR_PLUGIN_*` 环境变量时使用：

- `ensure`
- `status`
- `token`
- `stop`
- `pair`

建议优先级：

1. 命令行 `--config-dir` / `--state-dir`
2. `HERDR_PLUGIN_*`
3. `herdr plugin config-dir herdr.mobile-bridge`
4. 独立 XDG 回退

对于由 Herdr 注入环境变量启动的插件进程，可以继续严格使用注入路径。

### 修复 2：`ensure` 在发布 runtime 前确认监听成功

可考虑以下任一方案：

- 子进程完成 listen 后通过 IPC/ready 文件通知父进程，父进程再写 runtime；
- 父进程 spawn 后轮询 `/healthz` 一小段时间，确认成功后再写 marker；
- 至少监听子进程 `exit`，失败时删除刚写入的 marker 并记录明确的 `EADDRINUSE`。

同时建议在 spawn 前检查目标 host/port 是否已被健康 Bridge 占用。

### 修复 3：增强 `pair` 的错误分类

在 `status.running === false` 时，建议区分并输出：

- `runtime_stale: true` 与 stale PID；
- runtime 路径与实际配置目录；
- 端口 `/healthz` 探测结果；
- 是否存在其他 PID 监听同一端口；
- 推荐使用显式 `--config-dir` / `--state-dir` 的命令。

### 修复 4：补充回归测试

建议增加：

1. `configure` 使用插件目录后，不带路径的 `pair` 也能定位同一 Bridge；
2. runtime 指向死 PID，但监听端口上有健康 Bridge 时，`pair` 能给出准确诊断；
3. `ensure` 遇到端口占用时不留下指向失败子进程的 runtime marker；
4. 两套目录并存时，状态输出必须明确显示实际 `config_dir` 和 `state_dir`。

## 8. 主要代码位置

| 文件 | 关键位置 | 作用 |
| --- | --- | --- |
| `scripts/configure.js` | `116-162` | 自动发现 Herdr 插件配置目录 |
| `scripts/configure.js` | `478-518` | configure 的应用/启动与就绪检查 |
| `src/config.js` | `107-124` | launcher 的默认路径解析与独立目录回退 |
| `src/launcher.js` | `976-995` | `pairBridge()` 的 runtime 检查与配对请求 |
| `src/launcher.js` | `621-638` | `ensureBridge()` 读取/复用现有 runtime |
| `src/launcher.js` | `786-806` | spawn 后立即写入 runtime marker |
| `src/launcher.js` | `838-877` | `statusBridge()` 的 running/stale 判定 |
| `herdr-plugin.toml` | `8-10` | Herdr 启动插件时执行 `launcher.js ensure` |
| `README.zh-CN.md` | `54-76` | 文档说明 configure 会自动定位插件目录 |
| `README.zh-CN.md` | `194-204` | 文档给出不带参数的 `pair` 示例 |

## 9. 最终结论

本次不是配置未生成，也不是配对接口故障，而是：

> **Herdr 插件实例在插件目录/状态目录下正常运行；普通 shell 中的 `pair` 却回退到独立目录，读取了另一份由端口冲突失败留下的陈旧 runtime marker。**

立即解决方式是给 `pair` 显式传入插件配置目录和状态目录，或先导出对应的 `HERDR_PLUGIN_*` 环境变量。
长期应修复 launcher 的目录自动发现一致性，并避免在子进程监听成功前发布 runtime marker。

## 10. 修复状态（2026-11-18）

本次已经实施目录自动发现修复：

- 新增 `src/plugin-paths.js`，集中实现 Herdr 插件目录发现与独立 XDG 回退；
- `scripts/configure.js` 和 `src/launcher.js` 共用同一套目录解析逻辑；
- launcher CLI 在未传 `--config-dir` / `--state-dir`、且没有 `HERDR_PLUGIN_*`
  环境变量时，会自动执行 `herdr plugin config-dir herdr.mobile-bridge`；
- `pair`、`status`、`token`、`stop`、`ensure` 均从普通 shell 自动命中 configure
  使用的同一个插件目录；
- 新增回归测试，验证无路径参数的 launcher CLI 会解析到 Herdr 插件配置目录和状态目录；
- launcher 不再在 spawn 后立即写入 runtime；子进程只在回环监听成功后写入 runtime，
  launcher 等待 PID、实际端口、配置指纹以及可选的 LAN proxy 就绪状态匹配后才返回成功；
- detached 子进程会记录 `launcher_pid`、入口路径和 `process_start_time`，保留 PID 复用防护；
- 启动失败或超时会终止未就绪子进程并返回错误，不留下指向失败子进程的 runtime marker；
- 中英文 README 已补充该行为说明。

验证结果：

- `node --test`：228/228 通过；
- `node scripts/check.js`：22 个 JavaScript 文件语法检查通过；
- 修复后直接执行 `node src/launcher.js pair --json` 成功返回有效 8 位配对码；
- `node src/launcher.js status` 自动显示插件目录中的运行实例，不再读取独立目录的陈旧 marker。
- 真实 detached Bridge 成功监听后 runtime 才出现；端口冲突用例确认失败时不发布 runtime。

尚未在本修复中处理的风险：

- 端口被其他非 launcher 实例占用时，pair 的错误分类仍可继续增强。
