# Herdr Mobile Bridge

[English](README.md) · [简体中文](README.zh-CN.md)

`Herdr Mobile Bridge` is a Linux-only Herdr plugin. Sign in on your phone to
read Codex conversations or terminal output, reply to an agent, send a new
task, or change which workspace or pane the computer displays. The plugin
listens for agent status changes and sends Web Push notifications without
conversation content or terminal output.

The plugin is ordinary executable code. It runs as your user, but its bridge
client exposes only the explicitly allowlisted Herdr methods described below;
it does not provide a generic socket-method proxy. Read the source before
linking or installing it.

## Requirements

- Linux
- Herdr 0.7.0 or newer
- Node.js 22.13 or newer for dependency installation with pnpm 11.25.0;
  Node.js 24 is the development default. The installed application supports
  Node.js 20 or newer.
- Corepack, which selects the pnpm version pinned in `package.json`
- A trusted LAN connection from the phone; use the included LAN proxy or a
  manually started `socat` forward. An HTTPS reverse proxy may be bound to a
  LAN/VPN interface when browser Web Push is required, but no public endpoint
  is needed.

The service binds to `127.0.0.1:8787` by default. Keep it on loopback and let
the reverse proxy provide HTTPS; Web Push is disabled by browsers on an
ordinary LAN HTTP origin. `127.0.0.1` is the computer's loopback address, so
opening it on a phone points at the phone itself rather than this service.

## Install and link

From this directory:

```bash
corepack enable
pnpm install --frozen-lockfile
herdr plugin link /data/project/herdr-mobile-bridge
herdr plugin config-dir herdr.mobile-bridge
herdr plugin list --plugin herdr.mobile-bridge
```

When Herdr starts, the plugin's startup hook idempotently starts the local
gateway. The hook exits quickly; the gateway is a separate process managed by
`src/launcher.js`.

## Quick configuration (recommended)

If you do not want to edit `bridge.json` by hand, run the interactive wizard:

```bash
pnpm run configure
```

The Chinese-language wizard asks for the access mode, ports, LAN interface, and
optional security settings. It detects local interfaces, writes the result
atomically, and keeps the previous `bridge.json` as `bridge.json.bak` when one
already exists, so it is safe to run again. The token, bridge secret, and VAPID
private key are still generated and stored separately rather than written into
the configuration file. When run from a normal shell, it automatically targets
the registered Herdr plugin directory; pass `--config-dir` and `--state-dir` if
you intentionally want a standalone instance. At the end it prints the
computer/LAN URL and token, shows the exact directories used, waits for the
Bridge to become ready, and reports the startup error instead of claiming
success when a port or proxy is unavailable.
After configuration succeeds, `node src/launcher.js pair`, `status`, `token`,
`stop`, and `ensure` also resolve the same Herdr plugin directories from a
regular shell without repeating the path flags.

## First setup

The first setup creates a high-entropy browser token, a private event-bridge
secret, and VAPID keys in Herdr's plugin config directory. Print the setup
details explicitly (the token is never written to plugin logs):

```bash
PLUGIN_CONFIG_DIR="$(herdr plugin config-dir herdr.mobile-bridge)"
PLUGIN_STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/herdr/plugins/herdr.mobile-bridge"
node src/launcher.js setup --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
node src/launcher.js token --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
node src/launcher.js ensure --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
node src/launcher.js status --config-dir "$PLUGIN_CONFIG_DIR" --state-dir "$PLUGIN_STATE_DIR"
```

`setup` only creates or confirms the configuration and credentials; `ensure`
starts the Bridge. On the computer, open the `url` printed by `status`, which
defaults to `http://127.0.0.1:8787`. The service is ready only when `status`
reports `running:true`. `ensure` waits for the loopback listener and, when
enabled, the LAN proxy to become ready before publishing `runtime.json` and
returning `started:true`. A startup failure makes the command fail and records
the reason in `startup-error.log` in the state directory. A `runtime_stale:true`
result means the marker belongs to an exited process and can be ignored after
resolving the reported error.

Open `http://127.0.0.1:8787` in the computer's browser and enter the printed
token. This loopback address works only on the computer running Bridge; a
phone's `127.0.0.1` points back to the phone itself. After login, the browser
can request notification permission and register a Web Push subscription under
**⋯ → 任务提醒** (Task notifications).

If `status` reports `lan_proxy_host:null`, the optional LAN proxy is not
running. Do not open `http://computer-lan-address:18787` until the proxy has
been enabled with `--lan-host`/`--lan-port` or persisted in `bridge.json`.

For optional HTTPS inside the LAN, configure a local reverse proxy (such as
Caddy) to forward an HTTPS LAN address to `http://127.0.0.1:8787`. Keep its
listener restricted to the LAN/VPN interface and do not publish it to the
internet. Set the proxy origin explicitly when it rewrites the `Host` header:

You can start from [`docs/Caddyfile.lan.example`](docs/Caddyfile.lan.example), replace
the LAN address, and install Caddy's local CA on the phone. The example binds
only to the selected LAN address and leaves Basic Auth optional; certificate
installation, phone trust, and host-firewall rules still need to be completed
for your environment.

```json
{
  "allowedOrigin": "https://192.168.1.20",
  "cookieSecure": true
}
```

Save that as `bridge.json` in the directory printed by
`node src/launcher.js setup`, then restart the gateway. Multiple trusted proxy
origins can be supplied as a comma-separated value. Keep the gateway bound to
loopback; never publish the gateway directly to the public internet.

For a temporary, trusted-LAN control connection, `socat` can forward a
specific host LAN address to the loopback gateway:

```bash
socat TCP-LISTEN:18787,bind=192.168.1.20,reuseaddr,fork TCP:127.0.0.1:8787
```

Replace `192.168.1.20` with the computer's LAN address and open
`http://192.168.1.20:18787` on the phone. This is a raw HTTP forward: use it
only on a trusted network, restrict the host firewall, stop it when finished,
and use an HTTPS proxy instead when notifications are required.
HTTP is plaintext, so a device that can observe the LAN may read the bridge
token, session cookies, and (if configured elsewhere) Basic Auth credentials.
`lanProxyAllowedCidrs` applies only to the built-in Node proxy; `socat` does
not enforce that ACL, so repeat the source restriction in the host firewall or
in a trusted reverse proxy.
For this HTTP-only path, leave `cookieSecure` unset or set it to `false`. If it
is enabled globally, the bridge only adds `Secure` when the current request is
actually HTTPS, so an HTTP login does not succeed and then immediately lose its
session. If `allowedOrigin` is configured explicitly, include the exact LAN
origin (for example `http://192.168.1.20`) or remove the override for same-host
access.

The launcher can manage the built-in LAN proxy without a separate `socat`
process. It forwards a LAN listener to the loopback gateway, and the gateway
performs the proxy health check and lifecycle cleanup:

```bash
node src/launcher.js ensure --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js status --lan-host 192.168.1.20 --lan-port 18787
node src/launcher.js stop
```

Use `http://192.168.1.20:18787` on the phone. The proxy is opt-in, should be
bound to a trusted LAN interface, and does not provide HTTPS; use a local HTTPS
reverse proxy when Web Push is required.

The `--lan-host` and `--lan-port` values apply only to that invocation; the
launcher does not write them to `bridge.json`. To keep the LAN proxy enabled
when Herdr restarts, persist them in the `bridge.json` located in the directory
reported by `node src/launcher.js setup` (or set `HERDR_LAN_PROXY_HOST` and
`HERDR_LAN_PROXY_PORT`):

```json
{
  "lanProxyHost": "192.168.1.20",
  "lanProxyPort": 18787
}
```

If you use one-shot CLI values, pass the same listener and security options to
`status`. Its `url` field always describes the loopback Bridge
(`http://127.0.0.1:8787`); the phone URL is the separate LAN proxy address.
`ensure` starts a detached process and waits for the loopback listener and,
when enabled, the LAN proxy to become ready before publishing `runtime.json`.
A startup failure exits unsuccessfully; inspect the plugin log and check for a
port conflict. A `pending:true`
result means another launcher invocation currently holds the startup lock;
wait briefly and poll `status` instead of starting another copy.

### LAN ACL, rate limits, and request-body timeouts

The built-in Node LAN proxy can restrict source networks at the TCP layer
using the real socket address. Set a non-empty array in `bridge.json`; omit the
field to retain the compatible “binding address and host firewall only” mode:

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

Login attempts are fixed at five per source per minute. Protected APIs use
token buckets for the client IP and authenticated session; an exhausted bucket
returns `429`, `error.code=rate_limited`, and `Retry-After`. Slow or oversized
JSON bodies return `408 request_body_timeout` or `413 body_too_large`, then the
connection is closed.

The built-in proxy is a transparent L4 forwarder: it does not trust
`X-Forwarded-For`, so Bridge normally sees loopback as the source on this path.
The proxy therefore enforces connection-level limits using the phone's real
socket address, while Bridge enforces HTTP request-level IP/session buckets.
For L7 client-IP semantics, use a trusted external proxy such as Caddy and
have that proxy sanitize headers and enforce its own ACL/rate limits. After
changing these startup settings, the launcher will not reuse the old process;
run `node src/launcher.js stop` and then `ensure`.

Open the HTTPS proxy URL or LAN URL on the phone. On the first visit, enter
the one-time code printed by `node src/launcher.js pair`. The browser keeps
an authenticated session. On HTTPS, tap **⋯ → 任务提醒 → 开启提醒** to request
notification permission.

## Mobile login and pairing

The mobile login screen defaults to a one-time pairing code. From the project directory on the
computer, run:

```bash
node src/launcher.js pair
```

The command requires a running Bridge and uses the local owner token to create an eight-digit code.
The code is printed only to the terminal, expires after five minutes, and can be used once. It is
not written to configuration, logs, URLs, or QR codes. The mobile browser exchanges it for a
short-lived task session. A token-login fallback remains available in the login method selector.

Token login creates an owner-capable session, while pairing-code login creates an ordinary task
session. Only owners can open **⋯ → 高级诊断** (Advanced diagnostics) to see
bridge/Herdr versions, protocol details, listener and socket paths, internal
workspace/pane IDs, persisted state, and push queue status. Ordinary task UI does not display
those identifiers, and `/api/diagnostics` returns `403` for pairing sessions.

Public `/api/discovery` exposes only the LAN URLs, proxy readiness, and HTTPS state needed by the
login screen. Full network topology and manual `socat` guidance are available only in owner
diagnostics.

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
- **Send terminal keys** from **＋** beside the reply box. Enter, arrows,
  Esc, Tab, Backspace, and `Ctrl+C` leave the draft untouched. The browser
  asks for confirmation before sending `Ctrl+C`. In the native message view,
  opening the keypad loads the terminal before enabling keys. Close it to
  return to automatic display. Tap **仅输入文字** to send the draft without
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
  to the last 8 turns of the current Codex conversation. Long messages may
  be truncated. Images and audio appear as `[图片]` and `[音频]` placeholders.
  The terminal appears automatically for approvals, interactive prompts,
  or when the conversation cannot be verified.
- **原始终端** (Raw terminal) always shows up to the last 80 lines of the
  selected Herdr pane. Use it to check commands, logs, and output from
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

The page refreshes about every 3 seconds, or every 10 seconds for idle and
completed tasks. Below the output you can see the last successful read time
and refresh manually. Automatic reads stop while offline or in the background.
Scroll up or use **⋯ → 暂停更新** to pause updates. **清除预览** clears the
preview on the phone and pauses updates. Tap **回到最新** to jump to the
latest output or **⋯ → 恢复更新** to resume.

### Enable native Codex messages (optional)

Bridge and the Codex CLI must share the same local `$CODEX_HOME` (default
`~/.codex`). Bridge reads only sessions already loaded by the local Codex
daemon through `$CODEX_HOME/app-server-control/app-server-control.sock`.
It never starts or resumes a session. Replies, keys, and new tasks still go
through Herdr.

Set the terminal title in `$CODEX_HOME/config.toml`. If `[tui]` already
exists, update just `terminal_title` in that section.

```toml
[tui]
terminal_title = ["activity", "thread-title", "project-name", "thread-id"]
```

The setting changes local Codex window titles when you start or resume a
session. Keep `thread-id` last. Its value at the end of the title must
uniquely identify a loaded thread, and the pane's foreground working
directory must exactly match the thread's directory. The phone hides the
thread ID in task titles.

If native messages already work and only the web interface changed, save
any drafts and reload the page. Tap **重新加载新版** if prompted. Your
existing pairing stays valid.

When upgrading from a version without native messages, save any drafts on
the phone. From the project directory, update dependencies, restart Bridge
with your usual startup options, and sign in again using the new pairing code.

```bash
pnpm install --frozen-lockfile
node src/launcher.js stop
node src/launcher.js ensure
node src/launcher.js pair
```

### Handle notifications directly

Opening a **Needs attention** or **Task complete** notification takes you to
the named task, overriding the last viewed task and leaving the computer's
focus unchanged. If sign-in is required, the page opens that same task after
login. Older links with only a `pane` parameter still work. If the target is
missing or closed, sending stays disabled until you choose an available task.

Notifications carry only the agent, status, and location needed to find the
task. The page fetches content after authentication. Conversations and
terminal output stay out of push payloads, notification URLs, and bridge
state files.

### Push delivery

Accepted status events are written to a bounded local delivery queue before the Bridge responds.
Network errors, timeouts, `429`, and `5xx` responses retry with backoff during a five-minute window,
including after a Bridge restart. Expired subscriptions (`404`/`410`) are removed automatically.
Open **⋯ → 任务提醒** to see pending and recent delivery status for this device.

### Output and control APIs

`GET /api/panes/{pane_id}/output` defaults to plain terminal text. The phone
requests `source=recent_unwrapped&format=ansi&strip_ansi=0` to preserve common
terminal colors, bold text, and underlines. Complex cursor movement and
alternate-screen controls are reduced to readable text.

Native messages use the same endpoint. If `GET /api/state` provides a
nonempty string `conversation_key` for the pane, add `view=auto` to the output request and
pass that value in the `X-Conversation-Key` header. Read `conversation.messages`
when available. Otherwise the response contains terminal output.

```text
POST /api/control/prompt  { "pane_id": "<public pane id>", "text": "..." }
POST /api/control/input   { "pane_id": "<public pane id>", "text": "...", "keys": ["enter"] }
```

The phone echoes the pane's `conversation_key` in both POST bodies. A `null`
value means Codex was running but its conversation could not be identified.
Bridge rejects that request if the conversation has since become identifiable.
Older clients that omit the field still send by pane. Reads and writes with
a stale key return `409 conversation_changed`. Verify the target before
retrying. Two unidentified conversations in the same pane cannot be
distinguished. Herdr verification and sending are separate operations.

Both endpoints return `202` after Herdr accepts the request. `agent.prompt`
accepts up to 32 KiB of task text. `pane.send_input` accepts up to 8 KiB of
terminal text and eight allowlisted keys per request. Every mutation requires
an authenticated session and CSRF token. The bridge exposes no generic socket
proxy or operations for closing a pane or workspace.

## Lifecycle and troubleshooting

```bash
node src/launcher.js status
node src/launcher.js stop
herdr plugin log list --plugin herdr.mobile-bridge
```

`stop` is useful before disabling or unlinking the plugin. Herdr v1 plugin
hooks do not provide a shutdown callback, so disabling a plugin does not
retroactively terminate a detached gateway process. Starting Herdr again runs
`ensure`, which reuses a healthy process and refreshes its socket path.
If the listener, ACL, rate-limit, or body-timeout settings differ from the
running process, `ensure` returns `reason=config_mismatch` and
`restartRequired:true` without killing the old process. Run `stop` explicitly,
then run `ensure` with the new settings.

If the conversation page reports that Herdr is unavailable, check that the
session is running and the socket path shown by `status` still exists. If the
gateway removes an expired push subscription, register again under
**⋯ → 任务提醒**. When an installed PWA shows an update banner, save any draft
text before tapping **重新加载新版** to load the new interface.

Useful local checks are:

```bash
node src/launcher.js status
curl -fsS http://127.0.0.1:8787/healthz
```

`status` should report `running: true` and `socket_present: true`. A raw
`socat` or TCP tunnel can expose the page to a trusted LAN, but it does not
provide HTTPS; browsers will therefore disable Web Push on that origin. Use
an HTTPS reverse proxy bound only to the LAN/VPN interface when notifications
are needed; never forward the bridge port to the public internet.

## Development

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
HTTP/Unix socket servers; no running Herdr server, browser download, or real
push provider is required. The manifest can be validated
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

## Configuration files

Runtime configuration belongs under `HERDR_PLUGIN_CONFIG_DIR`; PID/lock data
and browser subscriptions belong under `HERDR_PLUGIN_STATE_DIR`. A failed
detached startup is recorded as `startup-error.log` in the state directory and
removed after a successful start. These
directories are created by the plugin/Herdr environment and kept outside the
managed plugin checkout. Treat the
token, bridge secret, and VAPID private key as credentials. You may provide a
VAPID pair in `vapid.json` (the `publicKey`/`privateKey` fields), or let the
gateway generate one on first start. If you configure a pair through
`HERDR_BRIDGE_VAPID_PUBLIC_KEY` and
`HERDR_BRIDGE_VAPID_PRIVATE_KEY`, provide both values together.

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

Push subscriptions use a strict HTTPS provider allowlist by default. Private,
local, metadata and cleartext endpoints are rejected before persistence and
delivery. A custom relay is an explicit opt-in and should remain LAN-scoped:

```text
HERDR_BRIDGE_ALLOW_PUSH_RELAY=true
HERDR_BRIDGE_ALLOW_CUSTOM_PUSH_ENDPOINTS=true
HERDR_BRIDGE_PUSH_ENDPOINT_ALLOWLIST=relay.example.test
HERDR_BRIDGE_PUSH_TIMEOUT_MS=5000
```

The timeout is bounded to 60 seconds. Do not enable the relay or custom
endpoint flag for an untrusted network; the browser token protects the control
API, but it is not a substitute for HTTPS or a host firewall.

Static endpoint validation deliberately does not resolve custom hostnames at
runtime. This avoids a validation/connect-time TOCTOU gap, but it also means
the check alone cannot prevent DNS rebinding from resolving a hostname to an
internal network. If custom endpoints are enabled, use a trusted relay with
fixed resolution and repeat private, loopback, and cloud-metadata network
blocking at the egress firewall or proxy. Do not treat
`allowCustomPushEndpoints` as a public SSRF boundary.
