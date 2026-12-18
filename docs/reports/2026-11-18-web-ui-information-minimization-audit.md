# Web 界面信息最小化审查报告

- 日期：2026-11-18
- 范围：登录页、已登录 Web UI、公开发现端点、状态 API、健康端点、离线缓存与用户可见错误
- 方法：静态代码审查 + 实际登录页渲染检查（只读）+ 已认证 API 载荷量化
- 结论：当前问题同时存在于三层：
  1. **公开接口返回了普通用户不需要的网络与运维信息；**
  2. **已认证状态接口下发了大量前端未使用或已经过期的内部状态；**
  3. **UI 默认层直接展示 pane/workspace ID、协议版本、事件名和技术命令。**

## 0. 本次实施状态（2026-11-18）

已实施 owner diagnostics 边界：

- 访问令牌登录现在创建 owner 会话；配对码登录创建普通任务会话；
- 新增 owner-only `GET /api/diagnostics`，集中返回 bridge/Herdr 版本、协议、监听与
  socket/config 路径、完整网络候选、内部 workspace/pane/tab/agent ID、持久化状态、
  push subscription 概况和当前订阅投递状态；
- `/api/discovery` 的公开响应已缩减为 LAN URL、代理就绪状态和 HTTPS 状态，不再公开
  `bridge`、loopback 判定、LAN host/port、`manual_forward` 或 VPN 提示；
- Web UI 新增默认隐藏的“高级诊断”，仅 owner 会话加载；普通任务界面不再显示 pane/
  workspace ID、协议版本、event 名称或 `socat` 命令；
- 任务选择器、任务卡片、当前任务、电脑显示和通知页改用可读任务/agent/workspace 名称；
- 推送面板不再展示 pending/retrying 数量和内部 `last_error`，详细数据只在 owner
  diagnostics JSON 中查看；
- 未映射的 4xx 后端错误不再直接显示原始英文 message；
- Service Worker shell cache 升级到 `herdr-mobile-v31`。

验证结果：

- `node --test`：230/230 通过；
- `node scripts/check.js`：22 个 JavaScript 文件语法检查通过；
- owner diagnostics 包含内部诊断字段，并对配对会话返回 403；
- 未认证 `/api/diagnostics` 返回 401；
- 公开 discovery 和诊断响应均不包含 token、hook secret 或 VAPID 私钥。

尚未实施：

- `/api/state` 仍同时返回 snapshot 与顶层扁平副本；
- 完整历史 `pane_statuses` 仍随 state 返回；
- 离线缓存仍保留原始 ID 和 7 天历史状态；
- UI 控制仍需在 DOM data attributes 中使用原始 pane/workspace ID；
- `/healthz` 的详细健康字段仍由 `healthDetails` 配置控制，尚未改为 owner-only。

## 1. 目标原则

移动端用户的默认心智模型应只有：

- 哪些任务需要我处理；
- 任务当前是什么状态；
- 最近输出是什么；
- 我能执行什么操作（查看、回复、发送任务、在电脑打开）；
- 当前是否连接、是否离线；
- 提醒是否正常。

默认界面不应要求用户理解：

- pane、tab、workspace 的内部 ID；
- Herdr 协议版本；
- SSE generation、revision、sequence；
- socket、PID、uptime、loopback 地址；
- socat、CSRF、VAPID、subscription endpoint；
- 内部事件名称或错误码。

原始标识符和诊断数据仍可由后端使用，但应遵循：

- UI 默认不显示；
- API 只下发当前视图真正需要的字段；
- 运维/诊断信息放在显式展开的“高级诊断”中；
- 公开端点只提供完成登录所必需的信息。

## 2. 已确认的实际问题

### P1：公开 discovery 端点暴露内部网络拓扑和手工转发命令

`/api/discovery` 无需认证即可访问，当前返回：

- 回环 Bridge host/port；
- `loopback` 判断；
- LAN proxy host/port；
- 所有候选 LAN URL；
- `manual_forward` 的完整 `socat` 命令；
- VPN bypass 提示；
- `service` 名称和请求是否 HTTPS。

代码位置：

- `src/server.js:1064-1071`：公开路由；
- `src/server.js:726-761`：构造完整响应；
- `public/app.js:422-424`：页面会渲染 `manual_forward`；
- `test/bridge.test.js:136-146`：测试明确断言了上述公开字段。

问题：

- 普通手机用户不需要知道 `127.0.0.1:8787`、LAN proxy 内部端口和 socat 命令；
- 未认证访问者可以据此枚举网络接口、端口和服务角色；
- 技术命令出现在登录帮助中，会增加理解成本和误操作风险；
- `service`、`loopback`、VPN 提示属于运维/文档信息，不是登录必需数据。

建议：

- 公开 discovery 只保留：
  - `ok`；
  - 当前页面可尝试的入口 URL（最好仅当前 origin）；
  - `secure`；
  - 可选的 `lan_proxy_running` 布尔值。
- 将 `bridge`、完整接口列表、`manual_forward`、VPN 提示移到：
  - 已认证 owner 接口；或
  - 仅 loopback 可访问的诊断接口；
  - 或文档，不再由 Web UI 渲染。
- `healthz` 的详细字段同样应限制为 loopback/认证诊断，而不是公开配置项。

### P1：`/api/state` 返回完整历史 pane_statuses，绝大多数与当前任务无关

当前实测一次 `/api/state`：

- 总大小约 **11.3 KB**；
- 当前 pane：**5 个**；
- `pane_statuses`：**37 条**；
- 其中当前 pane 的状态只有 **2 条**；
- 历史/已关闭 pane 的状态有 **35 条**；
- 仅 `pane_statuses` 就约 **6.9 KB**。

这些状态包含：

- 历史 pane ID；
- 历史 workspace ID；
- agent 名称；
- 历史 agent/final status；
- 上次通知状态；
- 更新时间。

前端只会用当前 pane 的持久化状态作为 fallback，不需要历史 pane 集合：

- `public/app.js:487-495`：只按当前 pane ID 查询 `pane_statuses`；
- `public/app.js:552-565`：只读取 current focused pane 的持久化状态。

代码位置：

- `src/server.js:1210-1237`：将 `store.listPaneStatuses()` 全量放进响应；
- `src/state-store.js:555-558`：返回完整持久化状态表；
- `public/app.js:138-197`：离线缓存也保留完整状态表。

问题：

- 已认证用户也会收到已经关闭任务的历史名称和状态；
- 页面载荷无谓扩大，移动网络下更慢；
- 离线 localStorage 保存了更多历史信息；
- 前端拿到大量不使用字段，扩大调试/误用面。

建议：

- 服务端只合并当前 `snapshot.panes` 对应的持久化状态；
- 不再返回完整 `pane_statuses`；
- 如果仍需 fallback，返回 `panes[].persisted_status` 或类似字段；
- 增加契约测试：`pane_statuses` 不得包含当前 snapshot 之外的 ID；
- 更好的做法是直接删除 `pane_statuses` 顶层字段。

### P2：状态 API 同时返回 `snapshot` 和扁平副本，且包含大量前端未使用字段

当前一次响应中：

- 顶层同时有 `snapshot.workspaces` 与 `workspaces`；
- `snapshot.panes` 与 `panes`；
- `snapshot.tabs` 与 `tabs`；
- `snapshot.agents` 与 `agents`；
- 还有 `focused`、`focused_*_id` 三套焦点表示。

实测重复部分约 **2.2 KB**，四组数组内容与 snapshot 内完全相同。

前端未使用的字段包括：

- `tabs`；
- `agents`；
- `focused_tab_id` / `tab_id`；
- `agent_id`；
- pane `revision`；
- `state_labels`；
- workspace `tokens`、`worktree`；
- `terminal_title_stripped`；
- `tab_count`、`active_tab_id`；
- 顶层 `snapshot` 与扁平数组的双份数据。

代码位置：

- `src/server.js:318-348`：允许字段列表；
- `src/server.js:1218-1237`：重复构造；
- `public/app.js` 中仅使用 `version/protocol/focused_*/workspaces/panes/pane_statuses` 的一部分。

建议：

- 为 Web UI 定义独立的只读 ViewModel，而不是直接复制 Herdr snapshot；
- 只返回一个规范层级，删除 `snapshot` 或顶层扁平副本之一；
- 采用能力标志替代 `protocol` 数字，例如 `capabilities: { reply, focus, push }`；
- 只有 UI 真的使用的字段才穿过 API 边界；
- 保留内部完整 snapshot 供服务端逻辑使用即可。

### P2：默认 UI 展示原始 pane/workspace ID 和内部术语

当前用户会在多个位置直接看到原始 ID：

- 任务卡片位置：`public/app.js:492-496`；
- 当前任务标题/详情：`public/app.js:502-516`；
- 任务下拉框：`public/app.js:628-666`；
- 通知待处理页：`public/app.js:753-759` 显示 pane、workspace、event；
- 电脑显示列表：`public/app.js:773-790` 显示 pane ID 和 workspace ID。

示例用户可见形态：

```text
工作区 1 · wAV:p1
窗格 wAV:p1
事件 智能体状态变化
协议 v1
```

问题：

- `wAV:p1` 对用户没有操作意义；
- “窗格 / 工作区 / 事件 / 协议”是 Herdr 内部模型，不是移动端任务语言；
- 相同 agent 或任务标题下，用户需要的是任务标题、路径或时间，不是内部 ID；
- 把 ID 暴露在 DOM、可访问名称、剪贴板和截图中，增加泄漏面。

建议：

- 默认显示：agent/任务标题 + 人类可读 workspace 名称 + 状态；
- fallback 使用“任务 1”“未命名任务”，不要回退到 `pane_id`；
- 只在“诊断”区域显示 ID，并提供复制按钮；
- 通知页只显示任务名、状态、最近输出和需要执行的动作，不显示 event 名称。

### P2：连接详情、协议版本和状态网格属于诊断而非主界面

当前有：

- 总览页“连接详情”展示 state/focus/task count；
- status grid 展示“电脑显示状态 / 电脑工作区 / 窗格数量 / 协议”；
- 页脚显示 `协议 vN`。

代码位置：

- `public/index.html:87`；
- `public/app.js:552-565`；
- `public/app.js:818`；
- `public/index.html:165`。

问题：

- 用户不需要知道协议版本、窗格数量和 focus pane ID；
- 连接详情与任务操作混在同一主流程；
- 这些信息变化频繁，但没有行动价值。

建议：

- 主界面删除协议和 pane 数量；
- 连接详情默认只显示“已连接/离线、最近更新时间”；
- 原始 focus ID、协议、数量放入“高级诊断”；
- 页脚改成产品名或隐藏。

### P2：登录页暴露项目路径、CLI 命令和技术登录方式

当前登录页直接显示：

```text
在电脑项目目录运行 node src/launcher.js pair
```

还提供：

- “使用访问令牌”作为普通登录方式；
- placeholder 使用 `bridge token`；
- 403 文案提到 CSRF；
- discovery 可能显示 socat 命令。

问题：

- 手机用户通常不应该知道项目目录或 CLI；
- token 是 owner 级凭据，不应作为普通用户的首选登录入口；
- CSRF、socat 等术语会制造“系统坏了”的错觉；
- 普通用户需要的是“让电脑端生成配对码”，而不是 shell 操作。

建议：

- 主文案改为“请在电脑端打开 Herdr 移动桥接并生成一次性配对码”；
- 将 token 登录折叠到“高级登录”；
- CSRF 只在错误日志或诊断中显示，用户文案改为“安全校验已过期，请重新登录”；
- socat 命令完全移出用户 UI。

### P2：推送状态暴露队列与错误码

当前通知面板会显示：

- `待处理 N · 待重试 M`；
- `last_result`；
- `last_success_at`；
- `last_error` 的内部代码，部分有中文映射，未知值直接显示。

代码位置：

- `public/app.js:348-353`。

问题：

- 用户只需要知道“提醒已开启 / 最近一次投递成功 / 暂时失败并在重试”；
- 队列数量、重试次数和内部错误码没有行动价值；
- 未知错误码会直接出现英文内部字符串。

建议：

- 默认只显示三态：正常、暂时失败、需要重新授权；
- 详细投递诊断放在高级区域；
- 所有 `last_error` 通过固定白名单映射，绝不直接渲染原值。

### P2：错误处理会回退展示后端原始 message

前端：

- `public/app.js:455-463` 将后端 `error.message` 放进 Error；
- `public/app.js:262-271` 对未映射状态使用 `error.message` 或 fallback。

后端部分 4xx 会返回内部语义：

- `pane_id is required`；
- `invalid JSON body`；
- `a control request for this pane is already in progress`；
- `internal event endpoint is local-only`。

问题：

- 用户会看到英文 API 术语和实现细节；
- 某些 message 可能包含请求字段名或内部标识；
- 前端无法区分“可操作错误”和“内部请求错误”。

建议：

- 前端按稳定 `error.code` 映射用户文案；
- 原始 message 只写 console/诊断；
- API 返回可供程序判断的 code，但不要要求 UI 展示它。

### P3：离线缓存保留 7 天的任务历史

`public/app.js:138-203` 将状态压缩后写入 localStorage：

- pane/workspace ID；
- agent 名称；
- 标题；
- 状态；
- `pane_statuses` 历史表；
- 最多保留 7 天。

问题：

- 离线缓存有产品价值，但当前保留的信息超过离线展示所需；
- 已关闭任务的历史状态和 ID 没有必要保留；
- 公共设备或共享浏览器可能残留任务信息。

建议：

- 缓存只保留当前任务展示字段，不保留历史 pane_statuses；
- 缩短 TTL，例如 24 小时；
- 退出登录已清缓存的行为保留；
- 明确“离线缓存包含哪些信息”的文案。

## 3. 需要保留的信息

| 信息 | 默认 UI | 说明 |
| --- | --- | --- |
| agent/任务标题 | 是 | 用户识别任务的核心 |
| 人工可读 workspace 名称 | 是 | 仅在可区分任务时需要 |
| 任务状态 | 是 | blocked/done/working 等 |
| 最近输出 | 是 | 用户主动查看时展示 |
| 最近更新时间 | 是 | 低噪声，可保留 |
| 连接/离线状态 | 是 | 需要行动 |
| 提醒开关状态 | 是 | 需要设置 |
| pane_id/workspace_id | 否 | 放入高级诊断或完全隐藏 |
| protocol/version | 否 | 放入 about/diagnostics |
| event name | 否 | 转换为用户语言或隐藏 |
| queue pending/retrying | 否 | 只保留正常/失败摘要 |
| socat/manual_forward | 否 | 移出公开 API 和 UI |
| PID/uptime/socket | 否 | 仅 loopback owner 诊断 |
| tabs/agents/tab_id/agent_id | 否 | 当前 UI 不使用 |

## 4. 建议的目标 API 形态

### 4.1 Public

```json
{
  "ok": true,
  "urls": ["http://<current-or-configured-host>:<port>"],
  "secure": false,
  "lan_proxy_running": true
}
```

不返回：

- bridge 内部 host/port；
- loopback 标志；
- 所有网卡地址；
- socat 命令；
- VPN 提示。

### 4.2 Authenticated state

```json
{
  "generated_at": "2026-11-18T...",
  "tasks": [
    {
      "id": "opaque-task-ref",
      "label": "任务显示名",
      "agent": "codex",
      "status": "blocked",
      "workspace_label": "项目名",
      "updated_at": "..."
    }
  ],
  "focus": { "task_id": "opaque-task-ref" },
  "workspaces": [
    { "id": "opaque-workspace-ref", "label": "项目名", "pane_count": 3, "focused": true }
  ]
}
```

如果短期内不能引入 opaque ref，可以继续使用 pane ID 作为控制协议标识，但应：

- 不显示在普通 UI；
- 不写入离线缓存的最外层展示数据；
- 只保留在当前状态对象中。

## 5. 建议实施顺序

### 阶段 1：先切断公开泄漏

1. 缩减 `/api/discovery`；
2. 把 `manual_forward` 和 `bridge` 详情移到 loopback/auth 诊断；
3. 把 `/healthz` 详细字段限制为 loopback 或认证请求；
4. 更新 discovery/health 测试，明确公开响应字段白名单。

### 阶段 2：缩减状态载荷

1. `/api/state` 只保留单一规范层级；
2. 删除未使用 `tabs/agents/agent_id/tab_id/revision/state_labels/tokens/worktree`；
3. `pane_statuses` 只返回当前 pane 对应状态，或完全合并到 panes；
4. 增加状态响应字段白名单和大小回归测试。

### 阶段 3：清理默认 UI

1. 任务卡片、选择框、hero、focus 列表不再显示原始 ID；
2. 协议、数量、event 名称移入“高级诊断”；
3. 登录页去掉 CLI 路径，token 登录折叠为高级入口；
4. 推送状态简化为三态；
5. 未映射错误不再直接展示后端 message。

### 阶段 4：缓存与诊断

1. 离线缓存只保留当前任务的展示字段；
2. TTL 缩短并单独测试；
3. 增加 owner-only 诊断面板，集中展示 ID、协议、网络、推送队列信息。

## 6. 回归测试建议

- 未认证 `/api/discovery` 响应不得包含 `bridge`、`manual_forward`、LAN host/port 或 socket 信息；
- 未认证 `/healthz` 默认只返回 `ok` 和 service；
- `/api/state` 不得包含 `pane_statuses` 中不在当前 snapshot 的 pane；
- `/api/state` 不得同时返回 `snapshot` 与顶层重复数组；
- UI DOM 中不得出现原始 `pane_id`/`workspace_id`、`socat`、`协议 v`；
- 400/403/409 错误均映射为固定中文用户文案；
- push status 的未知 `last_error` 不得直接输出；
- 离线缓存中不得保留历史 pane_statuses；
- 刷新、SSE 重连、输出和控制流程保持现有行为。

## 7. 结论

当前不是单一的“文案太技术化”问题，而是三层同时过宽：

1. **公开 API 过宽**：discovery 返回了内部网络和转发命令；
2. **状态 API 过宽**：重复结构、未使用字段，以及 35/37 条历史 pane 状态；
3. **UI 暴露过宽**：原始 ID、协议版本、事件名、队列指标和技术命令直接进入默认界面。

最有效的改法不是逐个删文案，而是先建立三个稳定边界：

- **public minimal**：只服务登录入口；
- **authenticated task view model**：只服务任务操作；
- **owner diagnostics**：集中承载所有 ID、协议、网络和队列信息。

这样既能减少用户认知负担，也能缩小未认证信息暴露、移动端载荷和离线缓存残留。
