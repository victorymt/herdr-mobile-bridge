# Herdr Mobile Bridge

[简体中文](README.zh-CN.md) · [Project guide](docs/README.md) · [Project status](docs/implementation-progress.md) · [Phone checklist](docs/lan-acceptance-checklist.md) (Chinese)

Use your phone to read Codex conversations, check Herdr terminal output, reply to an agent, or change the pane shown on your computer. You can follow a different task on each screen. Enable HTTPS on your LAN for Web Push notifications.

**Already installed?** [Pair a phone](#mobile-login-and-pairing), [use the controls](#mobile-controls), [enable Codex messages](#enable-native-codex-messages-optional), or [troubleshoot a connection](#lifecycle-and-troubleshooting).

## Requirements

- A Linux computer running a Herdr session with Herdr 0.7.0 or newer.
- Corepack and Node.js 22.13 or newer to install dependencies with the pinned pnpm 11.25.0. Development uses Node.js 24. The installed application runs on Node.js 20 or newer.
- A trusted network shared by the phone and computer. Plain HTTP exposes pairing codes, cookies, and task content to anyone who can read the traffic. Restrict access to trusted devices and keep the ports off the public internet.

## Install and link

The plugin runs as your user. Review the source, then run these commands from the repository root. Use a private terminal because the configuration wizard prints your long-lived owner token.

```bash
corepack enable
pnpm install --frozen-lockfile
herdr plugin link "$PWD"
herdr plugin config-dir herdr.mobile-bridge
herdr plugin list --plugin herdr.mobile-bridge
pnpm run configure
```

### Quick configuration (recommended)

1. Choose **手机 LAN HTTP** (phone over LAN HTTP) in the Chinese wizard. Select the computer's IP on the phone's network. With the default ports, the phone URL looks like `http://192.168.1.20:18787`. Replace `192.168.1.20` throughout this guide with your computer's address.
2. Answer yes to **现在启动或应用这份配置吗？** to start or apply the configuration. If Bridge is running, the wizard asks separately before restarting it. Save drafts first. Restarting invalidates all phone sessions and pairing codes.
3. Check the addresses and directories printed by the wizard, then check the running instance.

```bash
node src/launcher.js status
```

Look for `running`, `socket_present`, and `lan_proxy_running` set to `true` and `restart_required` set to `false`.
Open the wizard's LAN URL on the phone. The default `status.url` is `http://127.0.0.1:8787` on the computer. On a phone that address points back to the phone itself.

Run `pnpm run configure` again to change settings. The wizard saves `bridge.json` first and backs up any previous file as `bridge.json.bak`. If you only saved the file, follow the [startup instructions](#lifecycle-and-troubleshooting).
Choose **仅电脑本机** for local use. For push notifications, choose **HTTPS 反向代理** or **LAN + HTTPS**, then [configure a separate HTTPS proxy](#lan-and-https).

## Mobile login and pairing

Run this command in the project directory on the computer. If you started Bridge with temporary flags, [repeat the same flags](#lan-and-https) for both `status` and `pair`.

```bash
node src/launcher.js pair
```

Select **配对码登录**, enter the eight digits printed in the terminal, then tap **连接 Herdr**. The QR code contains only the entry URL.
A code expires in five minutes, after use, after five wrong attempts, or when you generate another code. You can generate up to five codes per minute. Sessions last seven days by default. Pair again after a Bridge restart.

Pairing gives you task controls. For versions, listeners, directories, internal pane IDs, and queue details, select **使用访问令牌** on a trusted device, sign in with the long-lived token printed by `node src/launcher.js token`, and open **⋯ → 高级诊断**.
Paired sessions receive `403` from `/api/diagnostics`. Public `/api/discovery` provides only LAN URLs, proxy readiness, and HTTPS status for the login screen.

## Mobile controls

The phone connects to one Herdr session. Returning to the home page restores
the last task you viewed in this browser if it is still available. Otherwise
the page tries a task that needs attention, the pane in focus on the computer,
then the first task in the list.

- **Switch tasks** by tapping the top-left menu or task title, or swiping
  right from the left edge. The badge counts other tasks that need attention.
  The drawer lists those tasks first. Search by task or workspace, filter by
  status, then tap a task to change where replies go. The computer keeps its focus.
- **Reply** by checking the title and workspace, typing at the bottom of the
  page, and tapping the up arrow. This sends the text followed by Enter.
  Blank replies are disabled.
- **Send terminal keys** from **＋** beside the reply box. The fifth button
  in the first row sends `Shift+Tab` in one tap. You cannot hold `Shift`
  separately. The [default layout](#hot-update-the-keypad-and-styles)
  also includes Enter, arrows, Esc, Tab, Backspace, and `Ctrl+C`.
  Key presses leave the draft untouched. The browser asks for confirmation
  before sending `Ctrl+C`, `Ctrl+D`, or `Ctrl+Z`. Opening the keypad from the message view switches to the terminal.
  In Codex panes, keys and text-only input require a successful, nonempty read of the current terminal.
  Closing the keypad while paused keeps updates paused. Tap **仅输入文字** to send the draft without
  pressing Enter.
- **Send a new task** to the current agent using the pencil button at the top
  right. Review the target and confirm. If the agent is waiting for input,
  use the reply box or terminal keys.
- **Change the computer display** under **⋯ → 电脑显示**. Tap **在电脑中打开**
  beside a task or workspace. The phone keeps its reply target.
- **Choose a theme** under **⋯ → 外观**. Follow the system setting or select
  light or dark mode.

Each task has separate reply and new-task drafts in page memory. Switching
back through the drawer restores those drafts. Identified Codex conversations
in one pane keep separate drafts. For drafts written after starting offline
or before the conversation was identified, tap **找回草稿** to review the
destination and restore the text without sending it. Reloading or signing out
clears them. **Opening a system notification in an existing page reloads it
and clears all drafts on that page.** Sending is disabled while offline or
when the selected task closes.

### Read recent output

Choose a reading mode under **⋯ → 显示内容** (Display).

- **自动** (Auto, the default) shows user messages and final replies from up
  to the last 8 turns of the current Codex conversation. The latest turn streams replies, progress updates and up to 8 recent tool statuses. Long messages may
  be truncated. Images and audio appear as `[图片]` and `[音频]` placeholders.
  A new Codex conversation shows **新对话** until the first message. For approvals, interactive prompts, or unavailable messages, Auto shows the terminal with a reason below the output.
- **原始终端** (Raw terminal) always shows up to the last 80 lines from the
  selected Herdr pane with soft wraps joined. Use it to check commands, logs, and output from
  other agents. Copying returns plain text.

Codex replies support Markdown headings, lists, task checkboxes, quotes,
tables, emphasis, links and code. Your messages stay as typed. Only HTTP
and HTTPS links open in a new tab. Local file references show the path and
line number as selectable text. Images never load automatically.

Swipe horizontally inside wide tables and code blocks. When they fit on
screen, swiping right from the left edge opens the task drawer. JavaScript,
TypeScript, Python, JSON, shell and diff blocks support syntax colors.
Large tables may show their Markdown source. Long or dense code may lose
coloring. Very complex replies can fall back to plain text.

Tap **复制** on a code block to copy its contents. If the message cuts off
mid-block, **代码已截断** replaces that block's copy button. Earlier complete
blocks remain copyable. The copy button below the conversation keeps the
role labels, original Markdown and any truncation notice.

Open an active Codex conversation to see text as it arrives, including the part already generated when you joined. You can copy a streaming code block once its closing fence appears.
If live updates are unavailable, the phone keeps the last view and checks again in about 3 seconds. Terminal reads normally run every 3 seconds. Idle and completed tasks refresh every 10 seconds. Failed reads retry after 15 seconds. Updates pause offline or in the background.
Scroll up or use **⋯ → 暂停更新** or **清除预览** to pause. Clearing the preview affects only the phone.
Below the output, check the last read time or refresh once manually. Tap **回到最新** or **⋯ → 恢复更新** to resume automatic updates.

### Enable native Codex messages (optional)

Bridge and the Codex CLI must share the same local `$CODEX_HOME` (default `~/.codex`). Bridge reads already loaded conversations through `$CODEX_HOME/app-server-control/app-server-control.sock`. All input still goes through Herdr.

Ordinary reads fetch snapshots. For live text, Bridge checks that the thread is loaded and active, then joins it with `thread/resume` to receive events. Bridge leaves runtime settings and approvals to the original client. If the thread unloads between the check and the join, Codex may load it again.

Find `[tui]` in `$CODEX_HOME/config.toml`. Preserve the existing `terminal_title` items and put `thread-id` last. Add this example if the section is missing. If you have `terminal_title = []`, replace the empty list with the full list below.

```toml
[tui]
terminal_title = ["activity", "thread-title", "project-name", "thread-id"]
```

The setting affects other local Codex window titles when you start or resume a session. The phone hides the ID in task titles.
Native messages require a unique match between the trailing ID and a loaded thread, an exact match between the pane's foreground working directory and the thread directory, and a supported source and status.
The last 8 turns are limited to 32 messages, 16,384 UTF-16 code units per message, and 65,536 in total.

### Handle notifications directly

Opening a **Needs attention** or **Task complete** notification selects the corresponding pane and leaves the computer's focus unchanged. Sign in if prompted to continue. Older links with only a `pane` parameter still work.
If the target is missing or closed, select an available task to enable sending. Check the current conversation before replying. A pane may now contain a different Codex thread.

Notifications include only the agent, status, and location needed to find the task. The page reads content after login. Push payloads, notification URLs, and Bridge state files exclude conversations and terminal output.
The browser can show cached task metadata offline. It excludes messages, drafts, and `conversation_key`. The service worker skips API requests.

### Push delivery

On a supported [HTTPS origin](#lan-and-https), open **⋯ → 任务提醒 → 开启提醒** and grant notification permission. The panel reports whether this device is registered and whether delivery is in progress or retrying.
Bridge queues deliveries locally in a bounded queue. Network errors, timeouts, `408`, `429`, and `5xx` trigger retries with backoff for up to five minutes, even across a restart. Task state changes cancel queued reminders that no longer apply. Expired subscriptions (`404` or `410`) are removed automatically. Enable notifications again on the phone to resubscribe.

## Lifecycle and troubleshooting

The Herdr startup hook runs `ensure` and exits. Bridge runs in a detached process. Adjust the loopback port in these checks if you changed it.

```bash
node src/launcher.js status
curl -fsS http://127.0.0.1:8787/healthz
herdr plugin log list --plugin herdr.mobile-bridge
```

| Symptom | Next step |
| --- | --- |
| `pair` reports Bridge is down | Verify `config_dir` and `state_dir`. `running` checks process identity only. `runtime_stale` means the recorded identity no longer matches. If the instance is down, run `node src/launcher.js ensure` and check status again. |
| The page loads only on the computer | `/healthz` checks HTTP only. For the built-in proxy, check `lan_proxy_host`, `lan_proxy_port`, and `lan_proxy_running`. Check the firewall, Wi-Fi isolation, and VPN access to the LAN. |
| The page cannot load tasks after login | `socket_present` checks only that the socket file exists. Check the Herdr session and socket path. If login itself fails, check the browser origin, scheme, and port. |
| `ensure` returns `pending:true` | Another launcher holds the lock. Poll `status` later. Bridge writes `runtime.json` after binding the loopback listener and updates it when the LAN proxy is ready. With the proxy enabled, `ensure` waits for both. |
| Startup fails | Check `startup-error.log` in the state directory and the plugin log for port conflicts. Successful startup clears the error log. |
| `restart_required:true` | Check `restart_reason`, directories, listener, socket path, and security options. On a configuration mismatch, `ensure` reports `reason=config_mismatch` and `restartRequired:true` and leaves the old process running. |

### Hot-update the keypad and styles

Hot updates are available from v46. **A full reload clears drafts.** When
upgrading from an older page, save drafts elsewhere, then tap **重新加载新版**.
If you see no banner, refresh the page to check for the new version.
A web-only update keeps your sign-in valid.

While signed in, connected, and in the foreground, the page checks every
30 seconds. Tap **刷新任务** at the top of the task drawer to check sooner.
Updates wait for the keypad to close and any send to finish. They preserve
the selected task, both drafts, the text selection, and paused reading.
The status and live output streams stay open.

Edit [public/ui.json](public/ui.json) on the computer. Match `shell` to the
page's `app.js` version. For example, `app.js?v=46` requires `"shell": 46`.

- **Change the keypad** by editing only `keys`. List at least one key in
  display order without duplicates, for example `["escape", "tab", "shift+tab", "enter"]`.
  In addition to the defaults, you can use `ctrl+a`, `ctrl+d`, `ctrl+e`,
  `ctrl+l`, `ctrl+u`, `ctrl+w`, and `ctrl+z`.
- **Change the styles** by finishing both `public/styles.css` and
  `public/conversation.css` before increasing `styles` by one, for example
  from `0` to `1`. Prefer replacing each file from a complete temporary
  copy. Increase the revision even when restoring an earlier design.

If the configuration is invalid, a download fails, or either sheet has no
CSS rules, the page keeps the current interface and tries again later.
Browsers can accept partially written CSS. If an incorrect style has already
taken effect, fix it and increase `styles` again. With offline caching enabled,
an offline launch uses the cached default keypad and styles until the page reconnects.

### Updates and restarts

**HTML or JavaScript changes** require a full page reload. Save drafts
elsewhere, then refresh or tap **重新加载新版**. Bridge can keep running.

**Backend upgrade or new startup settings** — Run `pnpm install --frozen-lockfile` if dependencies changed. Confirm the instance and save drafts on every phone. These steps invalidate all sessions and pairing codes.

```bash
node src/launcher.js stop
node src/launcher.js status
```

`stop` only sends `SIGTERM`. Repeat `node src/launcher.js status` until `running` is `false`.
If you are disabling or unlinking the plugin, finish here. Herdr v1 plugin hooks have no shutdown callback, so disabling the plugin leaves an existing Bridge running.
To restart, use the appropriate instance flags with these commands.

```bash
node src/launcher.js ensure
node src/launcher.js status
```

Check the status, then [pair again](#mobile-login-and-pairing).

## LAN and HTTPS

Use the wizard to persist settings in `bridge.json`. Keep Bridge on `127.0.0.1:8787` and choose a phone entry point.

| Entry point | Example phone URL | When to use it |
| --- | --- | --- |
| Built-in LAN proxy | `http://192.168.1.20:18787` | Reading and replying on a trusted LAN with optional network restrictions |
| HTTPS reverse proxy | `https://192.168.1.20` | Encrypted access and Web Push with a certificate trusted by the phone |
| Temporary socat forward | `http://192.168.1.20:18787` | Brief access to an existing loopback service on a port free of other listeners |

**Built-in proxy** — Set `lanProxyHost` and `lanProxyPort` or use `HERDR_LAN_PROXY_HOST` and `HERDR_LAN_PROXY_PORT`.
Temporary flags apply only to one invocation. Repeat the same listener and security flags when starting, checking status, and pairing.
This example assumes the instance is stopped. Confirm proxy readiness in `status` before running the last line.

```bash
node src/launcher.js ensure --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js status --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js pair --lan-host 192.168.1.20 --lan-port 18787
```

**HTTPS reverse proxy** — Adapt the [Caddy example](docs/Caddyfile.lan.example), bind only to a trusted LAN or VPN interface, and trust Caddy's local CA on the phone. The example includes optional Basic Auth. Merge these fields into `bridge.json`.

```json
{
  "allowedOrigin": "https://192.168.1.20",
  "cookieSecure": true
}
```

Match `allowedOrigin` to the browser's scheme, hostname, and non-default port. When you set a list, browser origins must match it exactly. For **LAN + HTTPS**, include both origins separated by a comma, for example `http://192.168.1.20:18787,https://192.168.1.20`. Add `http://127.0.0.1:8787` as well if you sign in over loopback on the computer.
For plain HTTP alone, omit `cookieSecure` or set it to `false`. With both protocols, enabling it adds `Secure` only to cookies on actual HTTPS requests.

**Temporary forwarding** — Follow the [socat guide](docs/socat-phone-connection.html) (Chinese). This command runs in the foreground. Press `Ctrl+C` to stop forwarding when finished.

```bash
socat TCP-LISTEN:18787,bind=192.168.1.20,reuseaddr,fork TCP:127.0.0.1:8787
```

`socat` bypasses the built-in proxy's `lanProxyAllowedCidrs` rules. Restrict sources at the host firewall. Plain HTTP can also expose the owner token and any Basic Auth credentials.

### LAN ACL, rate limits, and request-body timeouts

This `bridge.json` example restricts source networks for the built-in proxy. Adjust `lanProxyAllowedCidrs` for your network. The array must be nonempty. Omit it to rely on the binding address and host firewall alone.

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

CIDRs can also be supplied through `HERDR_LAN_PROXY_ALLOWED_CIDRS` (comma
separated), its `BRIDGE_LAN_PROXY_ALLOWED_CIDRS` alias, or repeated
`--lan-allow-cidr` flags. The four security settings use
`HERDR_BRIDGE_RATE_LIMIT_PER_MINUTE`, `HERDR_BRIDGE_RATE_LIMIT_BURST`,
`HERDR_BRIDGE_RATE_LIMIT_MAX_ENTRIES`, and
`HERDR_BRIDGE_REQUEST_BODY_TIMEOUT_MS` (with matching `BRIDGE_*` aliases).
The request-body timeout is capped at 60 seconds, and
`rateLimitMaxEntries` must be at least 2 because the API maintains both source
and credential buckets. Explicitly empty or invalid ACL values and these four
security integers reject startup.

Each source can make a burst of five login attempts. Capacity refills at five attempts per minute. Protected APIs use
token buckets for the client IP and authenticated session. An exhausted bucket
returns `429`, `error.code=rate_limited`, and `Retry-After`. Slow or oversized
JSON bodies return `408 request_body_timeout` or `413 body_too_large`, then the
connection is closed.

The built-in proxy checks the TCP peer address against the network rules. Bridge normally sees loopback as the source and does not trust `X-Forwarded-For`. To apply HTTP limits per phone IP, sanitize forwarding headers and enforce access and rate limits at a trusted reverse proxy. [Restart Bridge](#updates-and-restarts) to apply changed startup settings.

## Configuration files

The wizard and launcher resolve directories in order from explicit directory flags, environment variables, registered Herdr plugin paths, then standalone XDG paths. Even one directory override skips Herdr discovery. Pass `--config-dir` and `--state-dir` together for a custom instance and verify the paths with `status`.

- The config directory holds `bridge.json` and credentials. `setup` creates or reads the credentials and prints the owner token. `token` also prints it. Neither starts Bridge.
- The state directory holds runtime markers, locks, browser subscriptions, and queued deliveries. Keep both directories outside the checkout.
- Protect the token, event bridge secret, and VAPID private key. Let Bridge generate the VAPID pair on first start, supply `publicKey` and `privateKey` in `vapid.json`, or set both `HERDR_BRIDGE_VAPID_PUBLIC_KEY` and `HERDR_BRIDGE_VAPID_PRIVATE_KEY`.

For a non-default layout, the launcher also accepts `--host`, `--port`,
`--socket`, `--config-dir`, `--state-dir`, and the LAN flags shown above.
Equivalent environment overrides are `HERDR_BRIDGE_HOST`/`BRIDGE_HOST`,
`HERDR_BRIDGE_PORT`/`BRIDGE_PORT`, `HERDR_SOCKET_PATH`/`BRIDGE_SOCKET_PATH`,
`HERDR_PLUGIN_CONFIG_DIR` (or `HERDR_MOBILE_BRIDGE_CONFIG_DIR`/
`BRIDGE_CONFIG_DIR`), and `HERDR_PLUGIN_STATE_DIR` (or
`HERDR_MOBILE_BRIDGE_STATE_DIR`/`BRIDGE_STATE_DIR`). Unless written to
`bridge.json` or exported in the environment, command-line values apply only
to that invocation.

The event hook normally posts to the loopback gateway discovered from
`runtime.json`. If you intentionally route events to a remote gateway, set
`HERDR_BRIDGE_EVENT_URL` and explicitly allow its exact HTTPS origin with
`HERDR_BRIDGE_EVENT_ALLOWED_ORIGINS` (comma-separated for multiple origins).
The browser `allowedOrigin` setting does not replace this hook allowlist.

Push subscriptions use HTTPS on port 443 with known providers by default. Private, local, metadata, and cleartext endpoints are rejected before storage and delivery.
The following example adds a domain and all of its subdomains to the default providers. Replace it with a domain you trust.

```text
HERDR_BRIDGE_PUSH_ENDPOINT_ALLOWLIST=relay.example.test
HERDR_BRIDGE_PUSH_TIMEOUT_MS=5000
```

The timeout is capped at 60 seconds. `HERDR_BRIDGE_ALLOW_CUSTOM_PUSH_ENDPOINTS=true` bypasses the hostname allowlist and relaxes port restrictions. Leave it off to restrict domains.
`HERDR_BRIDGE_ALLOW_PUSH_RELAY=true` permits a direct HTTPS POST to a trusted relay only when standard Web Push prerequisites are missing. Keep relay use on a trusted LAN and maintain firewall restrictions.

Static endpoint validation skips DNS resolution for custom hostnames. DNS rebinding could still point a hostname at an internal network. If custom endpoints are enabled, use a trusted relay with
fixed resolution and repeat private, loopback, and cloud-metadata network
blocking at the egress firewall or proxy. Do not treat
`allowCustomPushEndpoints` as a public SSRF boundary.

## Output and control APIs

Start with `GET /api/state` to obtain the pane's public ID and optional `conversation_key`.

`GET /api/panes/{pane_id}/output` defaults to plain terminal text. The phone
requests `source=recent_unwrapped&format=ansi&strip_ansi=0` to preserve common
terminal colors, bold text, and underlines. Complex cursor movement and
alternate-screen controls are reduced to readable text.

When `conversation_key` is a nonempty string, pass it in the `X-Conversation-Key` header on output reads.
Add `view=auto` to request native messages. Read `conversation.messages`
when available. A verified new conversation returns `status: "idle"` and an empty message array. Assistant messages can carry `kind: "progress"` for progress updates or `kind: "tool"` for tool status. If native messages are unavailable, the response contains terminal output.

When the response includes top-level `live: true`, request `GET /api/panes/{pane_id}/output/live` with the same credentials and `X-Conversation-Key`.
Each nonempty line of the `application/x-ndjson` response contains `pane_id` and a complete replacement `conversation`. A message with `streaming: true` is still being generated. Blank lines are heartbeats.
After a clean end to a stream that delivered messages, fetch `view=auto` again for the final result. Resume polling on `204` or connection failure. Cancel the old request when switching conversations.

Browser controls authenticated with a cookie require the `X-CSRF-Token` header. Replace both placeholders with values from the same state response.

```text
POST /api/control/prompt
{"pane_id":"<pane_id>","conversation_key":"<conversation_key>","text":"..."}

POST /api/control/input
{"pane_id":"<pane_id>","conversation_key":"<conversation_key>","text":"...","keys":["enter"]}
```

Echo `conversation_key` in both POST bodies. JSON `null` means Codex is running but the conversation is unidentified. Preserve that `null` value.
If the field is absent from state, omit it. Omitting the field keeps legacy pane-only behavior and skips conversation verification.

Reads and writes with a stale identifier return `409 conversation_changed`. Resync and verify the destination before deciding whether to send again. Never retry input automatically.
Two unidentified conversations in the same pane cannot be distinguished. Herdr verification and sending are separate operations.

Both endpoints return `202` after Herdr accepts the request. UTF-8 text limits are 32 KiB for `agent.prompt` and 8 KiB for `pane.send_input`. Input accepts up to eight allowlisted keys per request. Bridge exposes a fixed set of operations, with no generic socket proxy or controls to close panes or workspaces.

## Development

See the [project guide](docs/README.md) for modules and related tests. Run these checks from the repository root.

```bash
pnpm install --frozen-lockfile
pnpm run check
pnpm test
```

`pnpm-lock.yaml` is the dependency lockfile. Use Node.js 22.13 or newer for
pnpm commands. CI installs the frozen lockfile on Node.js 24, then checks
syntax and runs the full test suite on Node.js 20, 22, and 24. To run those
checks with an already installed dependency tree on Node.js 20, use
`node scripts/check.js` and `node --test` directly.

The syntax check automatically discovers `.js`, `.mjs`, and `.cjs` files
under `src`, `public`, and `scripts`, including nested directories. Tests use
Node's built-in test runner, jsdom for page interactions, and local test
HTTP and Unix socket servers. Tests run without a live Herdr session, a browser download, or a real push provider. The manifest can be validated
with `herdr plugin link <path> --disabled` in a disposable Herdr environment.

`public/marked.js` bundles the `marked@18.4.2` npm release for offline use.
The SHA-256 of `marked-18.4.2.tgz` is
`87595069257039c0e0930d33d33db2a85dc94fe90035d3ee177832425b99d9df`.
The UI uses its lexer and constructs DOM nodes itself. To update it, verify
the npm tarball, record its digest, copy `lib/marked.esm.js` without the
trailing source map directive, then append the package's complete `LICENSE`
as a block comment. Check the table rules used by `ReplyTokenizer` before
upgrading. Bump the asset versions and service worker cache together and run
the tests above, including the Chinese typography and sparse table cases.
