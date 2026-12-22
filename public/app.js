import { parseDeepLink } from './deep-link.js';
import { ansiToText, renderAnsi } from './ansi.js?v=46';
import { messageLabel, renderConversation } from './conversation.js?v=46';
import { setupDrawerSwipe, setupPanels, setupTheme, setupViewport } from './shell.js?v=46';
import { CONFIRM_KEYS, setupUiUpdates } from './ui-updates.js?v=46';

const $ = (id) => document.getElementById(id);
const OUTPUT_VIEW_KEY = 'herdr-mobile-bridge:output-view';

const model = {
  authenticated: false,
  liveSession: false,
  retryStartup: false,
  sessionGeneration: 0,
  authRequest: null,
  connected: false,
  syncing: false,
  snapshot: null,
  panes: [],
  workspaces: [],
  output: '',
  outputPlain: '',
  conversation: null,
  outputView: storageGet(OUTPUT_VIEW_KEY) === 'terminal' ? 'terminal' : 'auto',
  // Only output from the current selection may reach the screen or clipboard.
  outputTarget: '',
  terminalVerified: false,
  conflictTarget: '',
  selectedPane: '',
  rememberOnReconnect: false,
  draftTarget: '',
  drafts: new Map(),
  controlBusy: false,
  promptOpenCount: 0,
  focusBusy: false,
  taskFilter: 'all',
  reminderDismissed: false,
  pushBusy: false,
  pushStatusTimer: null,
  pushStatusRequest: 0,
  pushSubscriptionId: '',
  pushSubscriptionEndpoint: '',
  deepLink: null,
  outputError: '',
  outputLoading: false,
  outputRequest: 0,
  outputController: null,
  outputRefreshTimer: null,
  outputPaused: false,
  outputReadAt: 0,
  stream: null,
  retryTimer: null,
  streamResyncTimer: null,
  toastTimer: null,
  discoveryUrls: [],
  stateRequest: null,
  stateRefreshQueued: false,
  stateRefreshTimer: null,
  lastSyncAt: 0,
  streamGeneration: '',
  streamReset: false,
  streamResyncing: false,
  ownerDiagnostics: null,
  diagnosticsRequest: 0,
  cachedState: null,
};

const LAST_TASK_KEY = 'herdr-mobile-bridge:last-task:v1';
const CACHE_KEY = 'herdr-mobile-bridge:last-state:v1';
const SESSION_MARKER_KEY = 'herdr-mobile-bridge:authenticated:v1';
const STATE_DEBOUNCE_MS = 280;
const OUTPUT_BOTTOM_THRESHOLD = 36;
let renderedOutput = null;
const listMarkup = new WeakMap();

const STATUS_LABELS = {
  working: '运行中',
  blocked: '需要介入',
  done: '已完成',
  idle: '空闲',
  waiting: '等待中',
  unknown: '未知',
};

const STATUS_ALIASES = {
  complete: 'done',
  completed: 'done',
  success: 'done',
  finished: 'done',
  needs_attention: 'blocked',
  needs_intervention: 'blocked',
  waiting_for_input: 'blocked',
  processing: 'working',
  finish: 'done',
  error: 'blocked',
  failed: 'blocked',
  failure: 'blocked',
  in_progress: 'working',
  pending: 'working',
};

function statusKey(value) {
  const key = String(value || 'unknown').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return STATUS_ALIASES[key] || key || 'unknown';
}

function statusLabel(value) {
  const key = statusKey(value);
  return STATUS_LABELS[key] || key;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char]));
}

function storageGet(key) {
  try { return window.localStorage?.getItem(key) || ''; } catch { return ''; }
}

function storageSet(key, value) {
  try { window.localStorage?.setItem(key, value); } catch { /* private mode/quota */ }
}

function storageRemove(key) {
  try { window.localStorage?.removeItem(key); } catch { /* private mode */ }
}

function setSessionMarker(value) {
  if (value) storageSet(SESSION_MARKER_KEY, '1');
  else {
    storageRemove(SESSION_MARKER_KEY);
    storageRemove(LAST_TASK_KEY);
  }
}

function hasSessionMarker() {
  return storageGet(SESSION_MARKER_KEY) === '1';
}

function offlineSafeState(data) {
  const source = data && typeof data === 'object' ? data : {};
  const snapshot = source.snapshot && typeof source.snapshot === 'object' ? source.snapshot : source;
  const keepArray = (value, max = 512) => Array.isArray(value) ? value.slice(0, max) : [];
  const keepObject = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const cleanStatuses = (value) => Object.fromEntries(Object.entries(keepObject(value)).slice(0, 512).flatMap(([id, status]) => {
    if (!status || typeof status !== 'object' || Array.isArray(status)) return [];
    const clean = {};
    for (const key of ['agent', 'display_agent', 'title', 'agent_status', 'final_status', 'workspace_id', 'updated_at']) {
      if (status[key] === undefined || status[key] === null) continue;
      const text = String(status[key]).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 240);
      if (text) clean[key] = text;
    }
    return Object.keys(clean).length ? [[String(id).slice(0, 256), clean]] : [];
  }));
  return {
    ok: true,
    generated_at: typeof source.generated_at === 'string' ? source.generated_at.slice(0, 64) : new Date().toISOString(),
    version: typeof source.version === 'string' ? source.version.slice(0, 64) : undefined,
    protocol: Number.isFinite(source.protocol) ? source.protocol : undefined,
    focused_workspace_id: String(source.focused_workspace_id || snapshot.focused_workspace_id || '').slice(0, 256) || undefined,
    focused_tab_id: String(source.focused_tab_id || snapshot.focused_tab_id || '').slice(0, 256) || undefined,
    focused_pane_id: String(source.focused_pane_id || snapshot.focused_pane_id || '').slice(0, 256) || undefined,
    snapshot: {
      version: typeof snapshot.version === 'string' ? snapshot.version.slice(0, 64) : undefined,
      protocol: Number.isFinite(snapshot.protocol) ? snapshot.protocol : undefined,
      focused_workspace_id: String(snapshot.focused_workspace_id || '').slice(0, 256) || undefined,
      focused_tab_id: String(snapshot.focused_tab_id || '').slice(0, 256) || undefined,
      focused_pane_id: String(snapshot.focused_pane_id || '').slice(0, 256) || undefined,
      workspaces: keepArray(snapshot.workspaces).map((item) => ({
        workspace_id: String(item?.workspace_id || item?.id || '').slice(0, 256),
        label: String(item?.label || item?.name || '').slice(0, 160),
        pane_count: Number.isFinite(item?.pane_count) ? item.pane_count : undefined,
      })),
      panes: keepArray(snapshot.panes).map((item) => ({
        pane_id: String(item?.pane_id || '').slice(0, 256),
        workspace_id: String(item?.workspace_id || '').slice(0, 256),
        agent: String(item?.agent || '').slice(0, 160),
        display_agent: String(item?.display_agent || '').slice(0, 160),
        title: String(item?.title || '').slice(0, 160),
        agent_status: String(item?.agent_status || '').slice(0, 64),
        final_status: String(item?.final_status || '').slice(0, 64),
      })),
    },
    workspaces: keepArray(source.workspaces || snapshot.workspaces).map((item) => ({
      workspace_id: String(item?.workspace_id || item?.id || '').slice(0, 256),
      label: String(item?.label || item?.name || '').slice(0, 160),
      pane_count: Number.isFinite(item?.pane_count) ? item.pane_count : undefined,
    })),
    panes: keepArray(source.panes || snapshot.panes).map((item) => ({
      pane_id: String(item?.pane_id || '').slice(0, 256),
      workspace_id: String(item?.workspace_id || '').slice(0, 256),
      agent: String(item?.agent || '').slice(0, 160),
      display_agent: String(item?.display_agent || '').slice(0, 160),
      title: String(item?.title || '').slice(0, 160),
      agent_status: String(item?.agent_status || '').slice(0, 64),
      final_status: String(item?.final_status || '').slice(0, 64),
    })),
    pane_statuses: cleanStatuses(source.pane_statuses || snapshot.pane_statuses),
  };
}

function saveCachedState(data) {
  try {
    const payload = JSON.stringify({ saved_at: new Date().toISOString(), data: offlineSafeState(data) });
    if (payload.length <= 256 * 1024) storageSet(CACHE_KEY, payload);
  } catch { /* malformed state must never break the live UI */ }
}

function restoreCachedState() {
  const raw = storageGet(CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const savedAt = Date.parse(parsed?.saved_at || '');
    if (!parsed?.data || !Number.isFinite(savedAt) || Date.now() - savedAt > 7 * 24 * 60 * 60 * 1000) return null;
    return parsed.data;
  } catch { return null; }
}

function announce(message, id = 'output-status-announcer') {
  const node = $(id);
  if (node) node.textContent = String(message || '');
}

function csrfToken() {
  const item = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('XSRF-TOKEN='));
  if (!item) return '';
  try { return decodeURIComponent(item.slice('XSRF-TOKEN='.length)); } catch { return ''; }
}

function setConnection(connected, reason = '', syncing = false) {
  model.connected = Boolean(connected);
  model.syncing = syncing;
  if (!connected) {
    model.terminalVerified = false;
    invalidateOutputRequest();
  }
  const dot = $('status-dot');
  const label = $('connection-label');
  const banner = $('offline-banner');
  dot.classList.toggle('offline', !model.connected);
  label.textContent = model.connected ? '已连接' : syncing ? '同步中' : '离线';
  banner.hidden = model.connected;
  banner.textContent = reason || '暂时离线，正在重试连接…';
  $('overview-sync').textContent = model.connected && model.lastSyncAt
    ? `同步于 ${new Date(model.lastSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
    : '状态可能已过期';
  updatePushAvailability();
  renderSelection();
  renderFocus();
  uiUpdates.setActive(model.authenticated && model.connected && !document.hidden);
}

// A request started before a stream gap or a missing pane cannot certify the
// current reply target, even if it resolves after reconnection.
function revalidateState(reason) {
  cancelStateRequest();
  setConnection(false, reason, true);
  scheduleStateRefresh(0);
}

function statusErrorMessage(error, fallback = '请求失败，请稍后重试。') {
  const status = Number(error?.status);
  if (status === 401) return '登录已过期，请重新配对或使用访问令牌。';
  if (status === 403) return '请求被拒绝，请检查局域网地址、来源或 CSRF 状态。';
  if (status === 404) return '目标已不存在，任务可能已经关闭。';
  if (status === 409) return '当前状态不允许此操作，请刷新后重试。';
  if (status === 429) return '操作过于频繁，请稍后重试。';
  if (status >= 400 && status < 500) return fallback;
  if (status >= 500) return '桥接服务暂时不可用，请检查电脑端服务。';
  if (!status) return '无法连接桥接服务，可能被 VPN 或防火墙拦截。';
  return error?.message || fallback;
}

function updatePushAvailability() {
  const button = $('push-button');
  if (!button) return;
  const toggle = $('notification-toggle');
  const hint = $('push-hint');
  toggle?.classList.toggle('is-enabled', button.dataset.enabled === 'true');
  const secure = window.isSecureContext !== false;
  const supported = secure && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!secure) {
    button.disabled = true;
    button.textContent = '需 HTTPS';
    if (hint) hint.textContent = '当前是 HTTP 局域网入口。如需浏览器提醒，请配置仅限局域网的 HTTPS 反向代理。';
    return;
  }
  if (!supported) {
    button.disabled = true;
    button.textContent = '浏览器不支持';
    if (hint) hint.textContent = '此浏览器不支持 Web Push，仍可正常查看任务和回复。';
    return;
  }
  if (button.dataset.enabled === 'true') {
    button.disabled = true;
    button.textContent = '提醒已开启';
    if (hint) hint.textContent = '浏览器会在任务完成或需要介入时发送轻量提醒。';
    return;
  }
  button.disabled = !model.connected || model.pushBusy;
  button.textContent = model.pushBusy ? '正在开启…' : '开启提醒';
  if (hint) hint.textContent = '需要 HTTPS 和浏览器通知权限。HTTP 局域网仍可正常查看任务和回复。';
}

function restartPushStatus() {
  clearTimeout(model.pushStatusTimer);
  model.pushStatusRequest += 1;
  if ($('push-card').open && model.authenticated && navigator.onLine !== false && document.visibilityState !== 'hidden') void refreshPushStatus(model.pushStatusRequest);
}

async function refreshPushStatus(request) {
  let node = $('push-delivery-status');
  if (!node) {
    node = document.createElement('p');
    node.id = 'push-delivery-status';
    node.className = 'push-hint';
    node.setAttribute('role', 'status');
    $('push-card').append(node);
  }
  if (request !== model.pushStatusRequest) return;
  let message = '未开启提醒，或需要重新确认本设备订阅。';
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (subscription) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(subscription.endpoint));
      if (request !== model.pushStatusRequest) return;
      const derivedId = `sub_${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 24)}`;
      const subscriptionId = model.pushSubscriptionEndpoint === subscription.endpoint && model.pushSubscriptionId ? model.pushSubscriptionId : derivedId;
      model.pushSubscriptionId = subscriptionId;
      model.pushSubscriptionEndpoint = subscription.endpoint;
      const status = await api(`/api/push/status?subscription_id=${encodeURIComponent(subscriptionId)}`, { signal: AbortSignal.timeout(5000) });
      if (request !== model.pushStatusRequest) return;
      $('push-button').dataset.enabled = String(status.registered);
      updatePushAvailability();
      if (!status.registered) message = '本设备提醒未注册或已失效，请重新开启提醒。';
      else if (status.last_error || status.last_result === 'failed') message = '最近一次提醒发送失败，正在自动重试。';
      else if (status.pending || status.retrying) message = '提醒已开启，正在发送最近的任务通知。';
      else message = '提醒已开启，最近没有待发送的通知。';
    }
  } catch (error) {
    if (request !== model.pushStatusRequest || handleExpiredSession(error)) return;
    message = '暂时无法读取投递状态，请稍后重试。';
  }
  if (request !== model.pushStatusRequest) return;
  node.textContent = message;
  model.pushStatusTimer = setTimeout(() => void refreshPushStatus(request), 5000);
}

function showToast(message, duration = 3200) {
  const node = $('toast');
  (document.querySelector('dialog[open]') || document.body).append(node);
  node.textContent = message;
  node.hidden = false;
  clearTimeout(model.toastTimer);
  model.toastTimer = setTimeout(() => { node.hidden = true; }, duration);
}

function setAuthenticated(value) {
  model.authenticated = value;
  if (!value) {
    model.ownerDiagnostics = null;
    model.diagnosticsRequest += 1;
    model.pushBusy = false;
    model.pushSubscriptionId = '';
    model.pushSubscriptionEndpoint = '';
    $('push-button').dataset.enabled = 'false';
    panels.close();
    restartPushStatus();
    $('push-delivery-status')?.remove();
    setKeypad(false);
    $('diagnostics-output').textContent = '';
    $('status-grid').replaceChildren();
    clearTimeout(model.toastTimer);
    $('toast').hidden = true;
    $('toast').textContent = '';
    announce('');
    const diagnostics = $('diagnostics-details');
    if (diagnostics) { diagnostics.hidden = true; diagnostics.open = false; }
  }
  $('login-screen').hidden = value;
  $('app-shell').hidden = !value;
  if (typeof window.scrollTo === 'function') window.scrollTo({ top: 0, behavior: 'auto' });
}

async function discoverBridge() {
  const status = $('discovery-status');
  const urls = $('discovery-urls');
  if (!status || !urls) return;
  status.textContent = '正在检测局域网地址…';
  urls.replaceChildren();
  try {
    const data = await api('/api/discovery?qr=1');
    model.discoveryUrls = Array.isArray(data?.lan_proxy?.urls) ? data.lan_proxy.urls.filter((value) => /^https?:\/\//i.test(value)) : [];
    const info = data?.lan_proxy || {};
    const candidates = model.discoveryUrls;
    const qrData = data?.qr || info.qr || {};
    status.textContent = info.running && candidates.length
      ? '服务已就绪，请选择手机可访问的地址。'
      : candidates.length
        ? '已找到局域网地址；请启动 LAN 代理后再从手机访问。'
        : '暂未发现可用的局域网地址。';
    for (const value of candidates) {
      try { if (!/^https?:\/\//i.test(value)) continue; } catch { continue; }
      const row = document.createElement('div');
      row.className = 'discovery-url';
      row.innerHTML = `<a class="discovery-link" href="${escapeHtml(value)}" target="_blank" rel="noopener noreferrer">${escapeHtml(value)}</a><button type="button" class="secondary-button" data-copy-url="${escapeHtml(value)}">复制</button>`;
      const qr = typeof qrData === 'string' ? qrData : qrData[value];
      if (typeof qr === 'string' && qr.trim().startsWith('<svg') && qr.length <= 120_000) {
        const holder = document.createElement('span'); holder.className = 'discovery-qr'; holder.setAttribute('aria-label', `扫描二维码打开 ${value}`);
        const image = document.createElement('img');
        image.alt = `扫描二维码打开 ${value}`;
        image.width = 128; image.height = 128; image.loading = 'lazy';
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr)}`;
        holder.append(image);
        row.append(holder);
      } else { const fallback = document.createElement('span'); fallback.className = 'qr-fallback'; fallback.setAttribute('aria-label', '二维码不可用，请复制地址'); fallback.textContent = '请复制'; row.append(fallback); }
      urls.append(row);
    }
    const secure = data?.request?.secure;
    const baseHint = secure === false
      ? '当前使用 HTTP 明文连接，仅适用于可信局域网；请勿在公共网络使用。'
      : '请确认手机与电脑在同一网络；如开启 VPN，请允许访问局域网。';
    $('discovery-hint').textContent = `${baseHint} 二维码不会包含访问令牌。`.trim();
  } catch (error) {
    status.textContent = error.message || '检测失败，请确认桥接服务正在运行。';
  }
}

async function testDiscovery() {
  const node = $('discovery-test-status');
  const button = $('discovery-test');
  const target = model.discoveryUrls?.[0];
  if (!node || !button) return;
  if (!target) { node.textContent = '暂无可测试地址'; return; }
  button.disabled = true; node.textContent = '测试中…';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${target.replace(/\/$/, '')}/api/discovery`, { signal: controller.signal, credentials: 'omit', cache: 'no-store' });
    if (response.ok) node.textContent = '连接成功，局域网入口可达';
    else if (response.status === 401 || response.status === 403) node.textContent = '服务拒绝，请检查代理认证或来源设置';
    else if (response.status === 404) node.textContent = '端口可达但路径不正确，请确认入口端口';
    else if (response.status === 429) node.textContent = '请求过于频繁，请稍后再测';
    else if (response.status >= 500) node.textContent = '电脑端服务异常，请检查 Bridge 日志';
    else node.textContent = `服务拒绝（${response.status}）`;
  } catch (error) {
    node.textContent = error.name === 'AbortError'
      ? '连接超时，请检查局域网、防火墙或 VPN 的允许局域网开关'
      : '无法连接，可能被 VPN/网络策略拦截；请开启 Allow LAN traffic / 允许局域网';
  } finally { clearTimeout(timer); button.disabled = false; }
}

async function responseJson(response) {
  let body = {};
  try { body = await response.json(); } catch { /* empty response */ }
  if (!response.ok) {
    const error = new Error(body?.error?.message || `请求失败（${response.status}）`);
    error.status = response.status;
    error.payload = body;
    throw error;
  }
  return body;
}

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (options.body && !headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const token = csrfToken();
    if (token) headers['X-CSRF-Token'] = token;
  }
  const response = await fetch(path, { ...options, method, headers, credentials: 'include' });
  return responseJson(response);
}

function paneDisplayName(pane, index = Math.max(0, model.panes.indexOf(pane))) {
  return pane?.title || pane?.terminal_title_stripped || pane?.label
    || pane?.display_agent || pane?.agent || `任务 ${index + 1}`;
}

function paneStatus(pane) {
  return statusKey(pane?.agent_status || pane?.final_status || pane?.status || 'unknown');
}

function taskStatus(pane) {
  const live = paneStatus(pane);
  return live !== 'unknown' ? live : paneStatus(model.cachedState?.pane_statuses?.[pane?.pane_id]);
}

function paneWorkspace(pane) {
  const workspaceId = pane?.workspace_id || model.cachedState?.pane_statuses?.[pane?.pane_id]?.workspace_id;
  const workspace = model.workspaces.find((item) => (item.workspace_id || item.id) === workspaceId);
  return workspace?.label || workspace?.name || '未命名工作区';
}

function paneLocation(pane, index) {
  const workspaceLabel = paneWorkspace(pane);
  const displayName = paneDisplayName(pane, index);
  const agent = pane?.display_agent || pane?.agent;
  return agent && displayName !== agent ? `${workspaceLabel} · ${agent}` : workspaceLabel;
}

function paneIdentity(pane, index) {
  const displayName = paneDisplayName(pane, index);
  const location = paneLocation(pane, index);
  return location && location !== displayName ? `${displayName} · ${location}` : displayName;
}

function selectedTask() {
  return model.panes.find((pane) => pane.pane_id && pane.pane_id === model.selectedPane);
}

// A single Herdr pane can change conversations without closing or losing focus.
function taskTarget(pane) {
  // Keep a live, unbound Codex pane (null) distinct from a cached or
  // non-Codex pane (undefined). Neither identifies a specific thread.
  return pane ? JSON.stringify({ id: pane.pane_id, key: pane.conversation_key, cached: pane.cachedCodex }) : '';
}

function preferConversation(pane) {
  return Boolean(pane?.conversation_key && model.outputView === 'auto'
    && taskStatus(pane) !== 'blocked' && $('terminal-keys').hidden);
}

function terminalReady(pane) {
  return pane?.conversation_key === undefined
    || (model.terminalVerified && model.outputTarget === taskTarget(pane));
}

function renderTaskContext(target) {
  const link = model.deepLink;
  const status = target ? taskStatus(target) : 'unknown';
  const missing = model.selectedPane || link?.targetsTask;
  const title = target ? paneDisplayName(target) : missing ? '任务已不可用' : '选择任务';
  const identity = target ? paneIdentity(target) : title;
  const state = model.connected ? statusLabel(status) : model.syncing ? '同步中' : '离线';
  $('app-shell').dataset.status = status;
  $('agent-heading').textContent = title;
  $('agent-detail').textContent = target ? `${state} · ${paneWorkspace(target)}` : '点此切换任务';
  $('pane-context').setAttribute('aria-label', `${identity}，${state}，切换任务`);
  $('pane-context').title = identity;
  $('output-target-label').textContent = identity;
  $('control-target-name').textContent = identity;
  $('metric-state').textContent = statusLabel(status);
  $('metric-output').textContent = String(model.panes.length);
  const focused = model.panes.find((pane) => pane.pane_id === model.snapshot?.focused_pane_id);
  $('metric-focus').textContent = focused ? paneDisplayName(focused) : '无';
  $('desktop-focus').textContent = focused ? paneIdentity(focused) : '无';

  const blocked = status === 'blocked';
  const fromNotification = link?.view === 'attention';
  $('attention-note').hidden = !target || model.reminderDismissed || !(blocked || fromNotification);
  const note = blocked ? '请查看输出并处理' : `来自通知 · ${statusLabel(status)}`;
  if ($('attention-detail').textContent !== note) $('attention-detail').textContent = note;
  $('attention-keys').hidden = !blocked;
  $('attention-keys').disabled = !model.connected;
  $('draft-notice').hidden = !unboundDraft(target);
}

// Snapshot refreshes must not move keyboard focus or interrupt a pending tap.
// Browsers normalize quotes and whitespace when reading back innerHTML.
function updateList(list, content, attribute, fallback) {
  if (listMarkup.get(list) === content) return;
  const focused = list.contains(document.activeElement) && document.activeElement.getAttribute(attribute);
  listMarkup.set(list, content);
  list.innerHTML = content;
  if (focused) {
    const next = [...list.querySelectorAll(`[${attribute}]`)]
      .find((button) => button.getAttribute(attribute) === focused && !button.disabled);
    (next || fallback)?.focus({ preventScroll: true });
  }
}

function renderTaskList() {
  const list = $('task-list');
  if (!list) return;
  const priorities = { blocked: 0, working: 1, waiting: 2, done: 3, idle: 4, unknown: 5 };
  const entries = model.panes.map((pane, index) => ({ pane, index, status: taskStatus(pane) }));
  const otherBlocked = entries.filter(({ pane, status }) =>
    status === 'blocked' && pane.pane_id !== model.selectedPane).length;
  const badge = $('other-blocked-count');
  badge.hidden = !model.connected || !otherBlocked;
  badge.textContent = otherBlocked > 99 ? '99+' : String(otherBlocked);
  badge.parentElement.setAttribute('aria-label', badge.hidden ? '切换任务' : `切换任务，另有 ${otherBlocked} 个任务需要介入`);
  for (const button of document.querySelectorAll('[data-filter]')) {
    const filter = button.dataset.filter;
    const count = filter === 'all' ? entries.length : entries.filter(({ status }) => status === filter).length;
    button.querySelector('b').textContent = String(count);
    button.setAttribute('aria-pressed', String(filter === model.taskFilter));
  }
  const search = $('task-search').value.trim().toLowerCase();
  const visible = entries.filter(({ status }) => model.taskFilter === 'all' || status === model.taskFilter)
    .filter(({ pane, index }) => !search || paneIdentity(pane, index).toLowerCase().includes(search))
    .sort((a, b) => (priorities[a.status] ?? 5) - (priorities[b.status] ?? 5));
  const emptyMessage = search ? '未找到匹配的任务' : entries.length ? '暂无这类任务，点“全部”查看其他任务。' : '暂无任务，请先在电脑端打开 Herdr 任务。';
  const content = visible.length ? visible.map(({ pane, index, status }) => {
    const selected = pane.pane_id === model.selectedPane;
    const icon = status === 'blocked' ? 'attention' : ['working', 'done', 'idle'].includes(status) ? status : 'output';
    const label = `${paneIdentity(pane, index)}，${statusLabel(status)}，查看并回复`;
    return `<button type="button" class="task-card" data-open-pane="${escapeHtml(pane.pane_id)}" data-status="${escapeHtml(status)}"${selected ? ' aria-current="true"' : ''} aria-label="${escapeHtml(label)}">
      <span class="task-icon"><svg class="glyph" aria-hidden="true"><use href="#i-${icon}"></use></svg></span>
      <span class="task-card-copy"><strong>${escapeHtml(paneDisplayName(pane, index))}</strong><small>${escapeHtml(paneLocation(pane, index))}</small></span>
      <span class="task-card-status">${escapeHtml(statusLabel(status))}</span>
      <svg class="glyph" aria-hidden="true"><use href="#i-chevron"></use></svg>
    </button>`;
  }).join('') : `<div class="empty-state">${emptyMessage}</div>`;
  updateList(list, content, 'data-open-pane', $('task-search'));
}

function openTask(paneId) {
  if (!model.panes.some((pane) => pane.pane_id === paneId)) return;
  const changed = model.selectedPane !== paneId;
  if (changed) clearOutput();
  clearDeepLink();
  panels.close();
  model.selectedPane = paneId;
  model.rememberOnReconnect = !model.connected;
  if (model.connected) storageSet(LAST_TASK_KEY, paneId);
  model.reminderDismissed = false;
  renderSelection();
  if (changed && model.connected) void loadPaneOutput();
}

function formatUptime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  if (value < 60) return `${Math.floor(value)} 秒`;
  if (value < 3600) return `${Math.floor(value / 60)} 分钟`;
  if (value < 86_400) return `${Math.floor(value / 3600)} 小时`;
  return `${Math.floor(value / 86_400)} 天`;
}

function renderOwnerDiagnostics(data) {
  const details = $('diagnostics-details');
  if (!details) return;
  details.hidden = false;
  const values = [
    ['桥接版本', data.service?.version ? `v${data.service.version}` : '—', ''],
    ['Herdr 协议', data.herdr?.protocol ? `v${data.herdr.protocol}` : '—', ''],
    ['回环监听', data.bridge ? `${data.bridge.host}:${data.bridge.port}` : '—', ''],
    ['运行时间', formatUptime(data.service?.uptime_seconds), ''],
  ];
  if ($('status-grid')) $('status-grid').innerHTML = values.map(([key, value, className]) => `<div class="status-item"><span>${escapeHtml(key)}</span><strong class="${className}">${escapeHtml(value)}</strong></div>`).join('');
  if ($('diagnostics-output')) $('diagnostics-output').textContent = JSON.stringify(data, null, 2);
}

async function loadOwnerDiagnostics({ force = false } = {}) {
  const details = $('diagnostics-details');
  if (!model.authenticated) {
    if (details) { details.hidden = true; details.open = false; }
    return;
  }
  if (!force && model.ownerDiagnostics) {
    renderOwnerDiagnostics(model.ownerDiagnostics);
    return;
  }
  const request = ++model.diagnosticsRequest;
  try {
    const query = model.pushSubscriptionId ? `?subscription_id=${encodeURIComponent(model.pushSubscriptionId)}` : '';
    const data = await api(`/api/diagnostics${query}`);
    if (request !== model.diagnosticsRequest || !model.authenticated) return;
    model.ownerDiagnostics = data;
    renderOwnerDiagnostics(data);
  } catch (error) {
    if (request !== model.diagnosticsRequest || handleExpiredSession(error)) return;
    model.ownerDiagnostics = null;
    $('diagnostics-output').textContent = '';
    $('status-grid').replaceChildren();
    if (details) { details.hidden = true; details.open = false; }
  }
}

function clearOutput() {
  invalidateOutputRequest();
  model.output = '';
  model.outputPlain = '';
  model.conversation = null;
  model.terminalVerified = false;
  model.outputTarget = '';
  model.outputError = '';
  model.outputReadAt = 0;
  model.outputPaused = false;
}

function renderOutput(target = selectedTask()) {
  const node = $('output-console');
  const messages = $('conversation-messages');
  const conversation = model.conversation;
  const text = model.output;
  const empty = $('output-empty');
  const missing = !target && (model.selectedPane || model.deepLink?.targetsTask);
  node.hidden = !text;
  messages.hidden = !conversation?.messages.length;
  empty.hidden = Boolean(text || conversation?.messages.length);
  if (!empty.hidden) {
    let title = '暂无输出';
    let detail = '任务有新进展时会自动显示。';
    if (!target) {
      title = missing ? '任务已不可用' : '暂无任务';
      const link = model.deepLink;
      const workspace = link?.workspace && model.workspaces.find((item) => item.workspace_id === link.workspace);
      const summary = [link?.agent, workspace?.label, link?.status && statusLabel(link.status)].filter(Boolean).join(' · ');
      detail = missing ? `${summary ? `通知信息为 ${summary}。` : ''}请切换到可用任务后再回复。` : '在电脑上打开 Herdr 任务后，即可在这里查看进度。';
    } else if (!model.connected) {
      title = model.syncing ? '正在同步…' : '等待连接';
      detail = '连接恢复后可查看最新输出。';
    } else if (model.outputPaused) {
      title = '更新已暂停';
      detail = '点“回到最新”继续查看。';
    } else if (model.outputError) {
      title = '暂时无法读取输出';
      detail = '可以手动刷新或等待重试。';
    } else if (!model.outputReadAt) {
      title = '正在读取…';
      detail = '';
    } else if (conversation) {
      title = '新对话';
      detail = '发送第一条消息后，这里会显示 Codex 的执行进度和回复。';
    }
    $('empty-title').textContent = title;
    $('empty-detail').textContent = detail;
    $('empty-switch').hidden = Boolean(target);
    $('empty-switch').textContent = model.panes.length ? '切换任务' : '查看会话列表';
  }
  if (renderedOutput !== text) {
    renderedOutput = text;
    renderAnsi(node, text);
    if (text) announce(`已加载 ${model.outputPlain.split('\n').length} 行输出`);
  }
  const previousCount = messages.childElementCount;
  const messagesChanged = conversation && renderConversation(messages, conversation, copyOutput);
  if (!conversation && previousCount) messages.replaceChildren();
  if (messagesChanged && messages.childElementCount !== previousCount) {
    announce(`已加载 ${messages.childElementCount} 条 Codex 消息`);
  }
  renderOutputControls(target);
  if (messagesChanged) updateScrollGestures();
  if (!model.outputPaused) scrollToLatest();
}

function renderOutputControls(target = selectedTask()) {
  const available = Boolean(model.connected && target);
  $('output-actions').hidden = !target;
  $('output-refresh').disabled = !available || model.outputLoading;
  $('output-refresh').classList.toggle('is-spinning', model.outputLoading && !model.outputReadAt);
  $('copy-output').disabled = !model.outputPlain;
  $('clear-output').disabled = !model.output && !model.conversation?.messages.length && !model.outputLoading;
  $('conversation-progress').hidden = model.conversation?.status !== 'active' || !available || model.outputPaused || Boolean(model.outputError);
  for (const button of document.querySelectorAll('[data-output-view]')) {
    button.setAttribute('aria-pressed', String(model.outputView === button.dataset.outputView));
  }
  $('output-follow').disabled = !available;
  $('output-follow').querySelector('span').textContent = model.outputPaused ? '恢复更新' : '暂停更新';
  $('output-jump-latest').hidden = !model.outputPaused || !available;
  const time = model.outputReadAt ? new Date(model.outputReadAt).toLocaleTimeString('zh-CN', { hour12: false }) : '';
  const status = model.syncing ? '同步中' : !model.connected ? '离线' : model.outputPaused ? '已暂停'
    : model.outputError ? '更新失败' : time ? '更新于' : '正在读取…';
  let source = '终端';
  if (model.conversation) source = 'Codex 消息';
  else if (model.outputView === 'terminal') source = '原始终端';
  else if (target?.agent === 'codex') {
    if (!$('terminal-keys').hidden) source = '终端（按键操作）';
    else if (taskStatus(target) === 'blocked') source = '终端（等待交互）';
    else source = target.conversation_key ? '终端（消息暂不可用）' : '终端（未识别对话）';
  }
  const next = time ? `${source} · ${status} ${time}` : status;
  if ($('output-status').textContent !== next) $('output-status').textContent = next;
  if ($('output-error').textContent !== model.outputError) $('output-error').textContent = model.outputError;
  updateSendActions(target);
}

function renderSelection() {
  const target = selectedTask();
  if (target || !model.selectedPane) syncDraftTarget(taskTarget(target));
  if (!target || (model.outputTarget && model.outputTarget !== taskTarget(target))) clearOutput();
  renderControlAvailability(target);
  renderTaskContext(target);
  renderTaskList();
  renderOutput(target);
}

function renderControlAvailability(target) {
  for (const field of [$('input-text'), $('prompt-text')]) field.disabled = !target;
  $('input-text').placeholder = target ? '输入回复…' : '请先选择任务';
  $('input-tools-toggle').disabled = !target;
  $('new-task-toggle').disabled = !target;
  const status = !target ? '任务已关闭，无法发送。' : model.syncing ? '同步中，请稍候。'
    : model.connected ? '' : '离线，可先编辑，恢复连接后再发送。';
  if ($('prompt-status').textContent !== status) $('prompt-status').textContent = status;
  if (!target) setKeypad(false);
  updateSendActions(target);
}

function renderFocus() {
  const list = $('focus-list');
  renderWorkspaces();
  const content = model.panes.map((pane, index) => {
    const id = pane.pane_id || '';
    const active = id === model.snapshot?.focused_pane_id;
    return `<div class="focus-item"><div><strong>${escapeHtml(paneDisplayName(pane, index))}</strong><small>${escapeHtml(paneLocation(pane, index))} · ${escapeHtml(statusLabel(taskStatus(pane)))}</small></div><button type="button" data-focus-pane="${escapeHtml(id)}" ${active || model.focusBusy || !model.connected ? 'disabled' : ''}>${active ? '电脑正在显示' : model.focusBusy ? '处理中…' : '在电脑中打开'}</button></div>`;
  }).join('');
  updateList(list, content || '<div class="empty-state">暂无任务</div>', 'data-focus-pane', $('focus-view').querySelector('[data-close]'));
}

function renderWorkspaces() {
  const list = $('workspace-list');
  const focused = model.snapshot?.focused_workspace_id;
  const content = model.workspaces.map((workspace, index) => {
    const id = workspace.workspace_id || workspace.id || '';
    const label = workspace.label || workspace.name || `工作区 ${index + 1}`;
    const active = id === focused;
    const count = workspace.pane_count ?? workspace.panes?.length ?? model.panes.filter((pane) => pane.workspace_id === id).length;
    return `<div class="focus-item"><div><strong>${escapeHtml(label)}</strong><small>${escapeHtml(count)} 个任务</small></div><button type="button" data-focus-workspace="${escapeHtml(id)}" ${!id || active || model.focusBusy || !model.connected ? 'disabled' : ''}>${active ? '电脑正在显示' : model.focusBusy ? '处理中…' : '在电脑中打开'}</button></div>`;
  }).join('');
  updateList(list, content || '<div class="empty-state">暂无工作区</div>', 'data-focus-workspace', $('focus-view').querySelector('[data-close]'));
}

function render(data, { cached = false } = {}) {
  const body = data && typeof data === 'object' ? data : {};
  const snapshot = body.snapshot && typeof body.snapshot === 'object' ? body.snapshot : body;
  const firstSnapshot = !model.snapshot;
  const previous = selectedTask();
  const wasBlocked = previous && taskStatus(previous) === 'blocked';
  model.snapshot = { ...snapshot, ...body };
  model.cachedState = offlineSafeState(body);
  // A cached render must not refresh the cache timestamp: repeatedly opening
  // the page while offline should eventually expire old state instead of
  // extending its lifetime forever.
  if (!cached) saveCachedState(body);
  model.panes = Array.isArray(body.panes || snapshot.panes) ? (body.panes || snapshot.panes).filter((pane) => pane?.pane_id) : [];
  if (cached) {
    model.panes = model.panes.map((pane) => pane.agent === 'codex' ? { ...pane, cachedCodex: true } : pane);
  }
  model.workspaces = Array.isArray(body.workspaces || snapshot.workspaces) ? (body.workspaces || snapshot.workspaces) : [];
  // Notifications always take precedence, including missing or closed targets.
  // Never redirect an open form to a different task as the list changes.
  if (firstSnapshot) {
    const link = parseDeepLink(window.location.search);
    const targetsTask = link.view === 'attention' || link.view === 'output'
      || (link.view !== 'focus' && new URLSearchParams(window.location.search).has('pane'));
    model.deepLink = link.hasContext || targetsTask ? { ...link, targetsTask } : null;
    const last = hasSessionMarker() && storageGet(LAST_TASK_KEY);
    if (targetsTask) {
      model.selectedPane = link.pane;
      model.rememberOnReconnect = cached;
    } else if (last && model.panes.some((pane) => pane.pane_id === last)) model.selectedPane = last;
  }
  if (!model.selectedPane && !model.deepLink?.targetsTask) {
    const focused = model.panes.find((pane) => pane.pane_id === model.snapshot.focused_pane_id);
    model.selectedPane = model.panes.find((pane) => taskStatus(pane) === 'blocked')?.pane_id
      || focused?.pane_id || model.panes[0]?.pane_id || '';
  }
  const current = selectedTask();
  const switched = previous && current && taskTarget(previous) !== taskTarget(current);
  const intervention = current?.conversation_key && !wasBlocked && taskStatus(current) === 'blocked';
  const resumed = wasBlocked && preferConversation(current);
  if (switched || (intervention && !model.outputPaused && (model.conversation || model.outputLoading))) {
    clearOutput();
    if (switched) {
      setKeypad(false);
      if ($('new-task').open) $('new-task').close();
      if (model.connected) showToast('当前对话已变化，请核对后再发送');
    }
  }
  if (switched || !wasBlocked) model.reminderDismissed = false;
  if (!cached) {
    // A background state poll in an older tab must not overwrite a newer choice.
    if ((!previous || model.rememberOnReconnect) && current) storageSet(LAST_TASK_KEY, current.pane_id);
    model.rememberOnReconnect = false;
    model.lastSyncAt = Date.now();
  }
  return switched || intervention || resumed;
}

async function refreshState({ quiet = false } = {}) {
  if (model.stateRequest) {
    model.stateRefreshQueued = true;
    return model.stateRequest.promise;
  }
  const generation = model.sessionGeneration;
  const request = { controller: new AbortController(), promise: null };
  const current = () => generation === model.sessionGeneration && model.stateRequest === request;
  model.stateRequest = request;
  // A half-open connection after the phone wakes must not lock the composer.
  const timeout = setTimeout(() => request.controller.abort(), 10_000);
  request.promise = (async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const error = new Error('offline');
        error.code = 'offline';
        throw error;
      }
      const data = await api('/api/state', { signal: request.controller.signal });
      if (!current()) return null;
      request.controller.signal.throwIfAborted();
      if (navigator.onLine === false) throw Object.assign(new Error('offline'), { code: 'offline' });
      const reconnecting = !model.connected || !selectedTask();
      const needsOutput = render(data) || reconnecting;
      if (!model.authenticated) {
        setSessionMarker(true);
        setAuthenticated(true);
      }
      setConnection(true);
      if (!model.liveSession) {
        model.liveSession = true;
        if (!model.stream) connectStream();
        void loadOwnerDiagnostics();
        showLinkedWorkspace();
      }
      if (needsOutput && canFollowOutput(model.selectedPane)) {
        // Avoid an immediate retry loop if a 404 or 409 outlives a snapshot.
        if (model.conflictTarget && model.conflictTarget === taskTarget(selectedTask())) scheduleOutputRefresh(model.selectedPane, 1500);
        else if (model.outputError) scheduleOutputRefresh(model.selectedPane, 15_000);
        else void loadPaneOutput({ quiet: true });
      }
      return data;
    } catch (error) {
      if (!current()) return null;
      if (error.status === 401) {
        resetSession();
        throw error;
      }
      const reason = error.code === 'offline'
        ? '当前设备离线，显示上次状态。恢复网络后将自动同步。'
        : '暂时无法连接桥接服务，可能被 VPN 或防火墙拦截。';
      setConnection(false, reason);
      if (model.authenticated && navigator.onLine !== false && !document.hidden) scheduleStateRefresh(5_000);
      if (!quiet && error.status !== 401 && error.code !== 'offline') showToast(statusErrorMessage(error, '无法读取 Herdr 状态'));
      throw error;
    } finally {
      clearTimeout(timeout);
      if (current()) $('refresh-button')?.classList.remove('is-spinning');
    }
  })();
  try {
    return await request.promise;
  } finally {
    if (current()) {
      model.stateRequest = null;
      if (model.stateRefreshQueued) {
        model.stateRefreshQueued = false;
        scheduleStateRefresh(0);
      }
    }
  }
}

function cancelStateRequest() {
  model.stateRequest?.controller.abort();
  model.stateRequest = null;
  model.stateRefreshQueued = false;
  clearTimeout(model.stateRefreshTimer);
  model.stateRefreshTimer = null;
  $('refresh-button')?.classList.remove('is-spinning');
}

function invalidateOutputRequest() {
  model.outputRequest += 1;
  model.outputController?.abort();
  model.outputController = null;
  model.outputLoading = false;
  clearTimeout(model.outputRefreshTimer);
  model.outputRefreshTimer = null;
}

function resetSession() {
  // Abort saves work; the generation/identity guards also reject responses
  // whose bodies or continuations had already arrived before cancellation.
  model.sessionGeneration += 1;
  cancelStateRequest();
  clearOutput();
  closeStream();
  cancelStreamResync();
  model.streamGeneration = '';
  model.streamReset = false;
  model.liveSession = false;
  model.retryStartup = false;
  model.snapshot = null;
  model.panes = [];
  model.workspaces = [];
  model.selectedPane = '';
  model.rememberOnReconnect = false;
  model.draftTarget = '';
  model.conflictTarget = '';
  model.drafts.clear();
  model.taskFilter = 'all';
  model.deepLink = null;
  model.reminderDismissed = false;
  $('task-search').value = '';
  model.cachedState = null;
  model.lastSyncAt = 0;
  model.focusBusy = false;
  model.controlBusy = false;
  for (const id of ['prompt-text', 'input-text']) $(id).value = '';
  for (const id of ['prompt-error', 'input-error']) clearControlError(id);
  for (const button of [$('prompt-button'), $('reply-button'), $('input-text-button'), ...document.querySelectorAll('[data-input-key]')]) {
    button.dataset.busy = 'false';
    button.classList.remove('is-loading');
  }
  updateControlCounts();
  setSessionMarker(false);
  storageRemove(CACHE_KEY);
  setAuthenticated(false);
  setConnection(false);
}

// Call only after checking this response still belongs to the active session.
function handleExpiredSession(error) {
  if (error.status !== 401) return false;
  resetSession();
  $('login-error').textContent = statusErrorMessage(error);
  return true;
}

function recheckMissingTask(error, pane, { sending = false } = {}) {
  if (taskTarget(selectedTask()) !== taskTarget(pane) || !model.connected) return;
  if (error.payload?.error?.code === 'conversation_changed') {
    clearOutput();
    model.conflictTarget = taskTarget(pane);
    model.outputError = '对话已变化，请核对当前任务。';
    if ($('new-task').open) $('new-task').close();
    setKeypad(false);
    showToast(sending ? '对话已变化，本次未发送。请核对当前任务。' : model.outputError);
    revalidateState('正在同步电脑端的对话…');
    return;
  }
  if (error.status !== 404 && error.payload?.error?.code !== 'pane_not_found') return;
  revalidateState('正在确认当前任务是否可用…');
}

function scheduleStateRefresh(delay = STATE_DEBOUNCE_MS) {
  clearTimeout(model.stateRefreshTimer);
  model.stateRefreshTimer = setTimeout(() => {
    model.stateRefreshTimer = null;
    if (model.authenticated && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      void refreshState({ quiet: true }).catch(() => {});
    }
  }, Math.max(0, Number(delay) || 0));
}

function canFollowOutput(paneId) {
  return paneId && paneId === model.selectedPane && model.authenticated && model.connected
    && !document.hidden && !model.outputPaused && !model.outputController
    && model.panes.some((pane) => pane.pane_id === paneId);
}

// Herdr's status hooks can be silent for an entire long-running task.
// Schedule the next snapshot only after the preceding read has finished.
function scheduleOutputRefresh(paneId, delay = 420) {
  if (!canFollowOutput(paneId)) return;
  clearTimeout(model.outputRefreshTimer);
  model.outputRefreshTimer = setTimeout(() => {
    model.outputRefreshTimer = null;
    if (canFollowOutput(paneId)) void loadPaneOutput({ quiet: true });
  }, delay);
}

function setOutputPaused(paused) {
  model.outputPaused = paused;
  if (paused) invalidateOutputRequest();
  else scheduleOutputRefresh(model.selectedPane, 0);
  renderOutput();
}

function closeStream() {
  if (model.stream) model.stream.close();
  model.stream = null;
  clearTimeout(model.retryTimer);
  model.retryTimer = null;
}

function cancelStreamResync() {
  clearTimeout(model.streamResyncTimer);
  model.streamResyncTimer = null;
  model.streamResyncing = false;
}

function scheduleStreamRetry() {
  clearTimeout(model.retryTimer);
  const delay = Math.min(30_000, Math.max(3_000, (model.streamRetryCount || 0) * 2_000 + 3_000));
  model.streamRetryCount = Math.min(12, (model.streamRetryCount || 0) + 1);
  model.retryTimer = setTimeout(() => { if (model.authenticated) connectStream(); }, delay);
}

function connectStream() {
  if (!model.authenticated || navigator.onLine === false || !window.EventSource) return;
  clearTimeout(model.streamResyncTimer);
  model.streamResyncTimer = null;
  model.streamResyncing = false;
  closeStream();
  const params = new URLSearchParams();
  if (model.streamGeneration) params.set('generation', model.streamGeneration);
  if (model.streamReset) params.set('reset', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  model.streamReset = false;
  const stream = new EventSource(`/api/stream${query}`, { withCredentials: true });
  model.stream = stream;
  const generation = model.sessionGeneration;
  const guard = (handler) => (event) => {
    if (generation === model.sessionGeneration && model.stream === stream && model.authenticated) handler(event);
  };
  stream.onopen = guard(() => { model.streamRetryCount = 0; clearTimeout(model.retryTimer); });
  stream.onerror = guard(() => {
    revalidateState('实时连接已断开，正在重试。请检查 VPN 是否允许局域网。');
    scheduleStreamRetry();
  });
  stream.onmessage = guard(handleStreamEvent);
  stream.addEventListener('ready', guard(handleStreamReady));
  stream.addEventListener('resync_required', guard(handleStreamResync));
  stream.addEventListener('pane_agent_status_changed', guard(handleStreamEvent));
  stream.addEventListener('pane_agent_detected', guard(handleStreamEvent));
  stream.addEventListener('pane_output_changed', guard(handleStreamEvent));
}

function handleStreamReady(event) {
  if (!model.connected && !model.stateRequest) scheduleStateRefresh(0);
  try {
    const payload = JSON.parse(event.data || '{}');
    const context = payload.context && typeof payload.context === 'object' ? payload.context : {};
    if (typeof context.generation === 'string' && context.generation) model.streamGeneration = context.generation;
    model.streamReset = false;
  } catch { /* malformed readiness metadata is harmless */ }
}

function handleStreamResync(event) {
  let reason = '实时连接需要重新同步';
  try {
    const payload = JSON.parse(event.data || '{}');
    if (payload?.context?.reason === 'replay_gap' || payload?.context?.reason === 'replay_overflow') reason = '实时记录已滚动，正在重新同步完整状态';
    if (typeof payload?.context?.generation === 'string' && payload.context.generation) model.streamGeneration = payload.context.generation;
  } catch { /* use the safe default */ }
  announce(reason);
  showToast(reason);
  revalidateState(reason);
  if (!model.streamResyncing) {
    model.streamResyncing = true;
    model.streamReset = true;
    closeStream();
    clearTimeout(model.streamResyncTimer);
    model.streamResyncTimer = setTimeout(() => {
      model.streamResyncTimer = null;
      model.streamResyncing = false;
      if (model.authenticated) connectStream();
    }, 80);
  }
}

function handleStreamEvent(event) {
  try {
    const payload = JSON.parse(event.data);
    const eventName = payload.event || event.type;
    if (eventName === 'ready') return handleStreamReady(event);
    if (eventName === 'resync_required') return handleStreamResync(event);
    // The stream carries sanitized metadata only. Refreshing obtains the
    // authoritative snapshot and keeps terminal output out of notifications.
    scheduleStateRefresh(STATE_DEBOUNCE_MS);
    const context = payload.context && typeof payload.context === 'object' ? payload.context : payload;
    const currentStatus = statusKey(context.agent_status || context.final_status);
    const finalStatus = statusKey(context.final_status || context.agent_status);
    if (['pane_output_changed', 'pane_agent_status_changed', 'pane_agent_detected'].includes(eventName)) {
      scheduleOutputRefresh(context.pane_id);
    }
    if (currentStatus === 'blocked' || finalStatus === 'blocked') showToast('有智能体需要介入');
    if (currentStatus === 'done' || finalStatus === 'done') showToast('智能体任务已完成');
  } catch { /* ignore malformed reconnect frames */ }
}

async function login(event) {
  event.preventDefault();
  if (model.authRequest) return;
  const pairing = $('login-method').value === 'pair';
  const code = $('pairing-code').value.trim();
  const token = $('token').value.trim();
  if (pairing ? !/^\d{8}$/.test(code) : !token) { $('login-error').textContent = pairing ? '请输入 8 位数字配对码' : '请输入访问令牌'; return; }
  resetSession();
  const generation = model.sessionGeneration;
  const operation = {};
  model.authRequest = operation;
  const button = $('login-button');
  button.disabled = true;
  button.classList.add('is-loading');
  $('login-error').textContent = '';
  try {
    await api(pairing ? '/api/auth/pair' : '/api/auth/login', { method: 'POST', body: JSON.stringify(pairing ? { code } : { token }), headers: { 'Content-Type': 'application/json' } });
    if (generation !== model.sessionGeneration) return;
    $('token').value = '';
    $('pairing-code').value = '';
    setSessionMarker(true);
    setAuthenticated(true);
    await refreshState({ quiet: true });
  } catch (error) {
    if (model.authRequest !== operation) return;
    // A successful token exchange can still be followed by an unavailable
    // Herdr socket. Return to the login surface in that case instead of
    // leaving an authenticated-looking shell with no state behind it.
    resetSession();
    $('login-error').textContent = error.status === 429 ? '尝试次数过多，请稍后再试' : (error.status === 403 ? '来源未被允许，请使用配置的 HTTPS 地址' : pairing && error.status === 401 ? '配对码无效或已过期，请在电脑重新生成' : statusErrorMessage(error, '凭据无效或服务不可用'));
  } finally {
    if (model.authRequest === operation) {
      model.authRequest = null;
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  }
}

async function logout() {
  if (model.authRequest?.logout) return;
  const operation = { logout: true };
  model.authRequest = operation;
  // Build the request while the CSRF cookie is still available, then hide
  // local state immediately. Serialize login behind cookie revocation.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  const request = api('/api/auth/logout', { method: 'POST', signal: controller.signal });
  resetSession();
  $('login-button').disabled = true;
  try { await request; } catch { /* session may already be gone */ }
  finally {
    clearTimeout(timeout);
    if (model.authRequest === operation) {
      model.authRequest = null;
      $('login-button').disabled = false;
      $('login-button').classList.remove('is-loading');
    }
  }
}

async function focusPane(id) {
  if (!id) return;
  if (!model.connected) { showToast('当前离线，恢复连接后才能在电脑中打开'); return; }
  if (model.focusBusy) return;
  const generation = model.sessionGeneration;
  model.focusBusy = true;
  renderFocus();
  try {
    await api('/api/focus/pane', { method: 'POST', body: JSON.stringify({ pane_id: id }) });
    if (generation !== model.sessionGeneration) return;
    await refreshState({ quiet: true });
    if (generation !== model.sessionGeneration) return;
    showToast('已在电脑中打开');
  } catch (error) {
    if (generation === model.sessionGeneration && !handleExpiredSession(error)) showToast(controlErrorMessage(error, '在电脑中打开失败'));
  }
  finally { if (generation === model.sessionGeneration) { model.focusBusy = false; renderFocus(); } }
}

async function focusWorkspace(id) {
  if (!id) return;
  if (!model.connected) { showToast('当前离线，恢复连接后才能在电脑中打开工作区'); return; }
  if (model.focusBusy) return;
  const generation = model.sessionGeneration;
  model.focusBusy = true;
  renderFocus();
  try {
    await api('/api/focus/workspace', { method: 'POST', body: JSON.stringify({ workspace_id: id }) });
    if (generation !== model.sessionGeneration) return;
    await refreshState({ quiet: true });
    if (generation !== model.sessionGeneration) return;
    showToast('已在电脑中打开工作区');
  } catch (error) {
    if (generation === model.sessionGeneration && !handleExpiredSession(error)) showToast(statusErrorMessage(error, '打开工作区失败'));
  }
  finally { if (generation === model.sessionGeneration) { model.focusBusy = false; renderFocus(); } }
}

function validConversation(conversation) {
  const messages = conversation?.messages;
  return Array.isArray(messages) && (messages.length > 0 || conversation.status === 'idle') && messages.length <= 32
    && messages.every((message) => ['user', 'assistant'].includes(message?.role)
      && typeof message.text === 'string' && message.text.length <= 16 * 1024 && message.text.trim());
}

function setConversation(conversation) {
  model.conversation = conversation;
  model.terminalVerified = false;
  model.output = '';
  model.outputPlain = conversation.messages.map((message) =>
    `${messageLabel(message)}\n${message.text}${message.truncated ? '\n（消息已截断）' : ''}`).join('\n\n');
}

// Each line is a replacement snapshot. A proxy may split UTF-8 characters or
// batch multiple lines. Keep only the last complete snapshot per network read.
async function readLiveOutput(reader, id, signal, resetTimeout) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let received = false;
  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (signal.aborted) return false;
    if (done) return received && !pending && !decoder.decode();
    let latest;
    for (let start = 0; start < value.length;) {
      const end = value.indexOf(10, start);
      const bytes = value.subarray(start, end < 0 ? value.length : end);
      // Even fully escaped, 64 Ki characters of message text fit this bound.
      if (pending.length + bytes.length > 512 * 1024) return false;
      pending += decoder.decode(bytes, { stream: end < 0 });
      if (end < 0) break;
      start = end + 1;
      resetTimeout();
      if (pending.trim()) {
        const frame = JSON.parse(pending);
        if (frame.pane_id !== id || frame.conversation?.status !== 'active'
            || !validConversation(frame.conversation)) return false;
        latest = frame.conversation;
      }
      pending = '';
    }
    if (latest) {
      setConversation(latest);
      model.outputReadAt = Date.now();
      renderOutput();
      received = true;
    }
  }
  return false;
}

async function followLiveOutput(pane) {
  const id = pane.pane_id;
  const controller = new AbortController();
  const { signal } = controller;
  // The live request occupies the same slot as a snapshot, but keeps the
  // manual refresh button available. Selection changes abort both kinds.
  model.outputController = controller;
  const started = performance.now();
  let reader;
  let timeout;
  let finished = false;
  function resetTimeout() {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      if (signal.aborted) return;
      invalidateOutputRequest();
      scheduleOutputRefresh(id, 3000);
    }, 10_000);
  }
  signal.addEventListener('abort', () => {
    clearTimeout(timeout);
    reader?.cancel().catch(() => {});
  }, { once: true });
  resetTimeout();
  try {
    const response = await fetch(`/api/panes/${encodeURIComponent(id)}/output/live`, {
      method: 'GET', signal, credentials: 'include', cache: 'no-store',
      headers: { Accept: 'application/x-ndjson', 'X-Conversation-Key': pane.conversation_key },
    });
    if (signal.aborted) return;
    if (!response.ok) await responseJson(response);
    if (response.status !== 200 || !response.body?.getReader
        || response.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-ndjson') return;
    reader = response.body.getReader();
    resetTimeout();
    finished = await readLiveOutput(reader, id, signal, resetTimeout);
  } catch (error) {
    if (signal.aborted || handleExpiredSession(error)) return;
    if (error.status === 409) recheckMissingTask(error, pane);
  } finally {
    if (!signal.aborted) {
      model.outputController = null;
      controller.abort();
      // Fetch the authoritative result on clean EOF. A server that immediately
      // closes every stream must not cause an endless reconnect loop.
      if (finished && canFollowOutput(id)) {
        void loadPaneOutput({ quiet: true, allowLive: performance.now() - started >= 1000 });
      } else scheduleOutputRefresh(id, 3000);
    }
  }
}

async function loadPaneOutput({ quiet = false, allowLive = true } = {}) {
  let live = false;
  const id = model.selectedPane;
  const pane = selectedTask();
  if (!model.authenticated || !model.connected || !pane) return false;
  const auto = preferConversation(pane);
  const firstRead = !model.outputReadAt;
  invalidateOutputRequest();
  model.outputTarget = taskTarget(pane);
  model.outputError = '';
  model.outputLoading = true;
  const requestId = model.outputRequest;
  const controller = new AbortController();
  model.outputController = controller;
  const timeout = setTimeout(() => controller.abort(), 10_000);
  if (model.outputReadAt) renderOutputControls();
  else renderOutput();
  try {
    const path = `/api/panes/${encodeURIComponent(id)}/output?lines=80&source=recent_unwrapped&format=ansi&strip_ansi=0`;
    const data = await api(auto ? `${path}&view=auto` : path, {
      signal: controller.signal,
      headers: pane.conversation_key ? { 'X-Conversation-Key': pane.conversation_key } : {},
    });
    if (requestId !== model.outputRequest) return false;
    const conversation = auto && data.pane_id === id && data.conversation;
    if (validConversation(conversation)) {
      setConversation(conversation);
      live = allowLive && data.live === true && conversation.status === 'active'
        && typeof TextDecoder === 'function' && typeof ReadableStream === 'function';
    } else {
      model.conversation = null;
      model.output = String(data.output ?? data.text ?? data.read?.text ?? '');
      model.outputPlain = String(data.plain_text ?? ansiToText(model.output));
    }
    model.outputReadAt = Date.now();
    model.outputError = '';
    model.terminalVerified = !model.conversation && Boolean(model.outputPlain.trim());
    if (model.conflictTarget === model.outputTarget) model.conflictTarget = '';
    return true;
  } catch (error) {
    if (requestId !== model.outputRequest) return false;
    if (handleExpiredSession(error)) return false;
    model.terminalVerified = false;
    model.outputError = statusErrorMessage(error, '读取失败，请稍后重试。');
    recheckMissingTask(error, pane);
    if (!quiet && requestId === model.outputRequest) showToast(statusErrorMessage(error, '无法读取输出'));
    return false;
  } finally {
    clearTimeout(timeout);
    if (requestId === model.outputRequest) {
      model.outputController = null;
      model.outputLoading = false;
      renderOutput();
      if (firstRead && model.outputPaused && !$('terminal-keys').hidden) scrollToLatest();
      const status = model.conversation?.status || taskStatus(selectedTask());
      if (live && canFollowOutput(id)) void followLiveOutput(pane);
      else scheduleOutputRefresh(id, model.outputError ? 15_000 : ['done', 'idle'].includes(status) ? 10_000 : 3_000);
      // An unmarked or blocked pane can become readable without an event.
      if (pane.agent === 'codex' && (!pane.conversation_key || taskStatus(selectedTask()) === 'blocked')
          && Date.now() - model.lastSyncAt > 15_000) scheduleStateRefresh();
    }
  }
}

// encodeInto stops at a complete code point, even for a very large paste.
const encoder = new TextEncoder();
function enforceByteLimit(field) {
  if (!field.value) return 0;
  const limit = Number(field.dataset.maxBytes);
  const buffer = new Uint8Array(Math.min(limit, field.value.length * 3));
  const { read, written } = encoder.encodeInto(field.value, buffer);
  if (read < field.value.length) {
    field.value = field.value.slice(0, read);
    const error = field.id === 'input-text' ? 'input-error' : 'prompt-error';
    $(error).textContent = `内容超出 ${limit.toLocaleString('zh-CN')} 字节，已截断，请核对后再发送。`;
  }
  return written;
}

function updateSendActions(target = selectedTask()) {
  const input = $('input-text');
  const unavailable = !model.connected || !target || model.controlBusy || model.conflictTarget === taskTarget(target);
  const keysDisabled = unavailable || !terminalReady(target);
  $('reply-button').disabled = unavailable || !input.value.trim();
  $('prompt-button').disabled = unavailable;
  $('input-text-button').disabled = keysDisabled || !input.value;
  for (const button of $('terminal-keys').querySelectorAll('[data-input-key]')) button.disabled = keysDisabled;
  $('recover-draft').disabled = unavailable;
  uiUpdates.resume();
}

function updateControlCounts() {
  const prompt = $('prompt-text');
  const input = $('input-text');
  const promptBytes = enforceByteLimit(prompt);
  const inputBytes = enforceByteLimit(input);
  updateSendActions();
  $('prompt-count').textContent = `${promptBytes.toLocaleString('zh-CN')} / ${Number(prompt.dataset.maxBytes).toLocaleString('zh-CN')} 字节`;
  $('input-count').hidden = inputBytes < Number(input.dataset.maxBytes) * 0.8;
  $('input-count').textContent = `${inputBytes.toLocaleString('zh-CN')} / ${Number(input.dataset.maxBytes).toLocaleString('zh-CN')}`;
}

function clearControlError(id) {
  const node = $(id);
  if (node) node.textContent = '';
}

// Drafts stay in page memory and belong to their original pane and thread.
function syncDraftTarget(target) {
  if (model.draftTarget === target) return;
  const input = $('input-text');
  const prompt = $('prompt-text');
  if (model.draftTarget && (input.value || prompt.value)) {
    model.drafts.set(model.draftTarget, {
      input: input.value, prompt: prompt.value,
      inputError: input.value && $('input-error').textContent,
      promptError: prompt.value && $('prompt-error').textContent,
    });
  }
  const draft = model.drafts.get(target);
  model.drafts.delete(target);
  model.draftTarget = target;
  input.value = draft?.input || '';
  prompt.value = draft?.prompt || '';
  $('input-error').textContent = draft?.inputError || '';
  $('prompt-error').textContent = draft?.promptError || '';
  updateControlCounts();
}

// The offline cache intentionally omits conversation keys. A draft created
// there (or before Codex set its title) needs a deliberate choice of recipient.
function unboundDraft(pane) {
  if (!pane || pane.cachedCodex) return;
  const sources = [{ cachedCodex: true }];
  if (pane.conversation_key !== undefined) sources.push({ conversation_key: null }, {});
  for (const source of sources) {
    const target = taskTarget({ pane_id: pane.pane_id, ...source });
    const draft = model.drafts.get(target);
    if (target !== model.draftTarget && (draft?.input || draft?.prompt)) return { target, draft };
  }
}

function recoverDraft() {
  const pane = selectedTask();
  const pending = unboundDraft(pane);
  if (!pending || $('recover-draft').disabled) return;
  const { target, draft } = pending;
  if ((draft.input && $('input-text').value) || (draft.prompt && $('prompt-text').value)) {
    showToast('请先保存并清空当前草稿，避免覆盖。');
    return;
  }
  const preview = [draft.input && `回复：${draft.input.slice(0, 120)}`, draft.prompt && `新任务：${draft.prompt.slice(0, 120)}`].filter(Boolean);
  if (!window.confirm(`将以下草稿放入“${paneIdentity(pane)}”的编辑框吗？不会自动发送。\n\n${preview.join('\n\n')}`)) return;
  model.drafts.delete(target);
  for (const field of ['input', 'prompt']) {
    if (!draft[field]) continue;
    $(`${field}-text`).value = draft[field];
    $(`${field}-error`).textContent = draft[`${field}Error`] || '';
  }
  updateControlCounts();
  $('draft-notice').hidden = !unboundDraft(pane);
  if (draft.prompt && !draft.input) panels.open('new-task');
  showToast('草稿已找回，请核对后再发送。');
}

function finishSubmission(pane, field, text) {
  const target = taskTarget(pane);
  if (model.draftTarget === target) {
    const node = $(`${field}-text`);
    if (node.value === text) node.value = '';
    updateControlCounts();
    scheduleOutputRefresh(pane.pane_id);
  } else {
    const draft = model.drafts.get(target);
    if (draft?.[field] === text) draft[field] = '';
    $('draft-notice').hidden = !unboundDraft(selectedTask());
  }
  scheduleStateRefresh(0);
}

function controlErrorMessage(error, fallback) {
  const code = error?.payload?.error?.code;
  const messages = {
    agent_blocked: '该智能体正等待交互，请返回会话直接回复。',
    agent_not_ready: '该智能体尚未准备好接收任务。',
    agent_not_found: '找不到该智能体，请刷新状态后重试。',
    pane_not_found: '找不到该任务，请刷新状态后重试。',
    conversation_changed: '电脑端已切换对话，本次未发送。',
    invalid_key: '该按键不受支持。',
    empty_agent_prompt: '请输入任务内容。',
    pane_send_failed: '终端暂时无法接收输入。',
    control_in_flight: '该任务已有操作正在处理，请稍候。',
    control_capacity: '当前操作较多，请稍后重试。',
    csrf_failed: '安全校验已失效，请刷新页面后重试。',
  };
  return messages[code] || (error?.status ? statusErrorMessage(error, fallback) : error?.message || fallback);
}

async function sendAgentPrompt(event) {
  event.preventDefault();
  if (model.controlBusy) return;
  const generation = model.sessionGeneration;
  const promptOpenCount = model.promptOpenCount;
  const paneId = model.selectedPane;
  const text = $('prompt-text')?.value || '';
  clearControlError('prompt-error');
  if (!model.connected) { $('prompt-error').textContent = '当前离线，恢复连接后才能发送任务。'; return; }
  const pane = model.panes.find((item) => item.pane_id === paneId);
  if (!pane) { $('prompt-error').textContent = '请先选择可用的任务。'; return; }
  if (model.conflictTarget === taskTarget(pane)) return;
  if (!text.trim()) { $('prompt-error').textContent = '请输入任务内容。'; return; }
  const name = paneIdentity(pane);
  if (typeof window.confirm === 'function' && !window.confirm(`将任务发送到“${name}”吗？\n\n${text.slice(0, 180)}${text.length > 180 ? '…' : ''}`)) return;
  const button = $('prompt-button');
  button.disabled = true;
  button.dataset.busy = 'true';
  button.classList.add('is-loading');
  model.controlBusy = true;
  renderControlAvailability(selectedTask());
  try {
    await api('/api/control/prompt', { method: 'POST', body: JSON.stringify({ pane_id: paneId, conversation_key: pane.conversation_key, text }) });
    if (generation !== model.sessionGeneration) return;
    finishSubmission(pane, 'prompt', text);
    if (promptOpenCount === model.promptOpenCount && taskTarget(selectedTask()) === taskTarget(pane) && !$('prompt-text').value && $('new-task').open) $('new-task').close();
    showToast(`任务已发送到 ${name}`);
  } catch (error) {
    if (generation !== model.sessionGeneration || handleExpiredSession(error)) return;
    recheckMissingTask(error, pane, { sending: true });
    const message = controlErrorMessage(error, '任务发送失败');
    if (promptOpenCount === model.promptOpenCount && taskTarget(selectedTask()) === taskTarget(pane) && $('new-task').open) $('prompt-error').textContent = message;
    else showToast(`${name} 任务发送失败。${message}`);
  } finally {
    if (generation === model.sessionGeneration) {
      model.controlBusy = false;
      button.dataset.busy = 'false';
      button.classList.remove('is-loading');
      renderControlAvailability(selectedTask());
    }
  }
}

async function sendPaneInput(button) {
  if (model.controlBusy) return;
  const generation = model.sessionGeneration;
  const paneId = model.selectedPane;
  const key = button.dataset.inputKey;
  const reply = button === $('reply-button');
  const text = key ? '' : $('input-text').value;
  const keys = key ? [key] : reply ? ['enter'] : [];
  clearControlError('input-error');
  if (!model.connected) { $('input-error').textContent = '当前离线，恢复连接后才能发送输入。'; return; }
  const pane = model.panes.find((item) => item.pane_id === paneId);
  if (!pane) { $('input-error').textContent = '请先选择可用的任务。'; return; }
  if (model.conflictTarget === taskTarget(pane) || (!reply && !terminalReady(pane))) return;
  // Even a programmatic submit must never confirm a terminal prompt by accident.
  if (reply && !text.trim()) return;
  if (!text && !key) { $('input-error').textContent = '请输入文字或选择一个按键。'; return; }
  const name = paneIdentity(pane);
  if (CONFIRM_KEYS.has(key) && typeof window.confirm === 'function' && !window.confirm(`向“${name}”发送 ${key}？`)) return;
  button.classList.add('is-loading');
  model.controlBusy = true;
  renderControlAvailability(selectedTask());
  try {
    await api('/api/control/input', { method: 'POST', body: JSON.stringify({ pane_id: paneId, conversation_key: pane.conversation_key, text, keys }) });
    if (generation !== model.sessionGeneration) return;
    finishSubmission(pane, 'input', text);
    const result = reply ? '回复已发送' : key ? `已发送 ${key === 'enter' ? '回车' : key}` : '文字已输入，尚未回车';
    showToast(taskTarget(selectedTask()) === taskTarget(pane) ? result : `${name} · ${result}`);
  } catch (error) {
    if (generation !== model.sessionGeneration || handleExpiredSession(error)) return;
    recheckMissingTask(error, pane, { sending: true });
    if (taskTarget(selectedTask()) === taskTarget(pane)) $('input-error').textContent = controlErrorMessage(error, '输入发送失败');
    else showToast(`${name} 输入发送失败`);
  } finally {
    if (generation === model.sessionGeneration) {
      model.controlBusy = false;
      button.classList.remove('is-loading');
      renderControlAvailability(selectedTask());
    }
  }
}

function reloadOutputView({ paused = false } = {}) {
  clearOutput();
  model.outputPaused = paused;
  renderOutput();
  if (model.connected) void loadPaneOutput();
}

function setKeypad(open) {
  const pane = selectedTask();
  const changed = $('terminal-keys').hidden === open;
  $('terminal-keys').hidden = !open;
  if (open) $('terminal-keys').focus({ preventScroll: true });
  else if (changed) uiUpdates.resume();
  for (const id of ['input-tools-toggle', 'attention-keys']) {
    $(id).setAttribute('aria-expanded', String(open));
  }
  if (!changed || !model.connected || pane?.conversation_key === undefined) return;
  // Opening the keypad is an explicit terminal read, even after clearing the
  // preview. Closing a panel must not restart a paused reader's polling.
  if (open && (!terminalReady(pane) || model.outputPaused || model.outputLoading)) {
    reloadOutputView({ paused: model.outputPaused });
  } else if (!open && model.outputTarget && !model.outputPaused && preferConversation(pane)) {
    reloadOutputView();
  }
}

function clearDeepLink() {
  if (!model.deepLink) return;
  model.deepLink = null;
  const url = new URL(window.location.href);
  for (const key of ['view', 'pane', 'workspace', 'event', 'status', 'agent']) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

function showLinkedWorkspace() {
  const link = model.deepLink;
  if (!link?.workspace || link.targetsTask) return;
  const target = [...document.querySelectorAll('[data-focus-workspace]')]
    .find((button) => button.dataset.focusWorkspace === link.workspace);
  if (target) {
    panels.open('focus-view');
    target.scrollIntoView({ block: 'center' });
  }
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(normalized);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function enablePush() {
  if (model.pushBusy || !model.authenticated || !model.connected) return;
  const generation = model.sessionGeneration;
  const current = () => generation === model.sessionGeneration && model.authenticated;
  const button = $('push-button');
  if (window.isSecureContext === false) {
    updatePushAvailability();
    showToast('浏览器提醒需要 HTTPS。当前仍可查看任务和回复。');
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    updatePushAvailability();
    return;
  }
  model.pushBusy = true;
  updatePushAvailability();
  try {
    const permission = await Notification.requestPermission();
    if (!current()) return;
    if (permission !== 'granted') throw new Error('通知权限未开启');
    const keyData = await api('/api/push/key');
    if (!current()) return;
    if (!keyData.publicKey) throw new Error('服务尚未配置推送密钥');
    const registration = await navigator.serviceWorker.ready;
    if (!current()) return;
    const existing = await registration.pushManager.getSubscription();
    if (!current()) return;
    const subscription = existing || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(keyData.publicKey) });
    if (!current()) return;
    const registered = await api('/api/push/subscriptions', { method: 'POST', body: JSON.stringify(subscription) });
    if (!current()) return;
    model.pushSubscriptionId = registered.subscription?.id || '';
    model.pushSubscriptionEndpoint = subscription.endpoint;
    restartPushStatus();
    model.ownerDiagnostics = null;
    if ($('diagnostics-details')?.open) void loadOwnerDiagnostics({ force: true });
    button.dataset.enabled = 'true';
    showToast('手机提醒已开启');
  } catch (error) {
    if (!current() || handleExpiredSession(error)) return;
    showToast(error.message || '提醒开启失败');
  } finally {
    if (current()) {
      model.pushBusy = false;
      updatePushAvailability();
    }
  }
}

let pendingServiceWorker = null;
let reloadAfterServiceWorker = false;

function showServiceWorkerUpdate(worker) {
  if (!worker) return;
  pendingServiceWorker = worker;
  const banner = $('update-banner');
  if (banner) banner.hidden = false;
  announce('发现新版界面，可点击重新加载新版。');
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  const hadController = Boolean(navigator.serviceWorker.controller);
  const registration = await navigator.serviceWorker.register('/sw.js');
  if (registration.waiting && hadController) showServiceWorkerUpdate(registration.waiting);
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    if (!worker) return;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) showServiceWorkerUpdate(worker);
    });
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloadAfterServiceWorker) return;
    reloadAfterServiceWorker = false;
    window.location.reload();
  });
  $('update-reload')?.addEventListener('click', () => {
    if (!pendingServiceWorker) return;
    reloadAfterServiceWorker = true;
    pendingServiceWorker.postMessage({ type: 'SKIP_WAITING' });
  });
  return registration;
}

async function restoreSession() {
  const generation = model.sessionGeneration;
  model.retryStartup = false;
  if (navigator.onLine !== false) {
    try {
      await refreshState({ quiet: true });
      return;
    } catch {
      if (generation !== model.sessionGeneration) return;
    }
  }
  const cached = hasSessionMarker() ? restoreCachedState() : null;
  if (!cached) {
    model.retryStartup = navigator.onLine === false;
    return;
  }
  render(cached, { cached: true });
  setAuthenticated(true);
  setConnection(false, '暂时离线，显示上次状态。恢复网络后将自动同步。');
  announce('当前显示缓存状态，恢复网络后将自动同步。');
  showLinkedWorkspace();
  if (navigator.onLine !== false && !document.hidden) scheduleStateRefresh(5_000);
}

function scrollToLatest() {
  const scroller = $('output-scroll');
  scroller.scrollTop = scroller.scrollHeight;
}

// Browsers decide which gestures to handle before touchstart. Leave horizontal
// swipes to the drawer when the whole table or code block already fits.
function updateScrollGestures() {
  for (const region of document.querySelectorAll('#conversation-messages .md-scroll')) {
    region.classList.toggle('md-fits', region.scrollWidth <= region.clientWidth);
  }
}

function setupOutputScrolling() {
  const scroller = $('output-scroll');
  document.fonts?.addEventListener('loadingdone', updateScrollGestures);
  // A keyboard or composer resize can dispatch a scroll before ResizeObserver.
  let size;
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => {
      if (size?.width !== scroller.clientWidth) updateScrollGestures();
      size = { width: scroller.clientWidth, height: scroller.clientHeight };
      if (!model.outputPaused && size.height) scrollToLatest();
    });
    observer.observe(scroller);
  } else window.addEventListener('resize', updateScrollGestures);
  scroller.addEventListener('scroll', () => {
    if (size && (size.width !== scroller.clientWidth || size.height !== scroller.clientHeight)) return;
    if ((!model.output && !model.conversation?.messages.length) || model.outputPaused || !model.authenticated) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (distance > OUTPUT_BOTTOM_THRESHOLD) setOutputPaused(true);
  }, { passive: true });
}

function setupConnectivityListeners() {
  window.addEventListener('pagehide', () => {
    uiUpdates.setActive(false);
    invalidateOutputRequest();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && model.authenticated && !document.hidden && navigator.onLine !== false) {
      revalidateState('正在同步最新状态…');
    }
  });
  window.addEventListener('online', () => {
    restartPushStatus();
    if (!model.authenticated) {
      if (model.retryStartup) void restoreSession();
      return;
    }
    revalidateState('网络已恢复，正在同步最新状态…');
    connectStream();
  });
  window.addEventListener('offline', () => {
    restartPushStatus();
    if ($('push-delivery-status')) $('push-delivery-status').textContent = '当前设备离线，恢复网络后更新投递状态。';
    if (!model.authenticated) {
      if (model.stateRequest) {
        cancelStateRequest();
        void restoreSession();
      }
      return;
    }
    cancelStateRequest();
    setConnection(false, '当前设备离线，显示上次状态。恢复网络后将自动同步。');
    closeStream();
  });
  document.addEventListener('visibilitychange', () => {
    restartPushStatus();
    if (document.hidden) {
      uiUpdates.setActive(false);
      model.terminalVerified = false;
      invalidateOutputRequest();
      return;
    }
    if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
    if (!model.authenticated) {
      if (model.stateRequest) {
        cancelStateRequest();
        void restoreSession();
      }
      return;
    }
    revalidateState('正在同步最新状态…');
    if (!model.stream || model.stream.readyState === window.EventSource?.CLOSED) connectStream();
  });
}

async function copyOutput(code = null) {
  const target = taskTarget(selectedTask());
  if (!target || model.outputTarget !== target) return;
  const generation = model.sessionGeneration;
  const text = code ? code.textContent : model.outputPlain;
  const current = () => generation === model.sessionGeneration && target === model.outputTarget
    && target === taskTarget(selectedTask()) && (code ? $('conversation-messages')?.contains(code) : text === model.outputPlain);
  if (!current()) return;
  if (!text) { showToast('当前没有可复制的输出'); return; }
  const success = code ? '代码已复制' : '输出已复制';
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else throw new Error('clipboard unavailable');
    if (!current()) return;
    announce(success);
    showToast(success);
  } catch {
    if (!current()) return;
    const helper = document.createElement('textarea');
    helper.value = text; helper.setAttribute('readonly', ''); helper.style.position = 'fixed'; helper.style.opacity = '0';
    document.body.append(helper); helper.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    helper.remove();
    showToast(copied ? success : '无法自动复制，请长按输出文本');
  }
}

function jumpOutputLatest() {
  if (model.outputPaused) setOutputPaused(false);
  scrollToLatest();
}

const panels = setupPanels({
  onOpen(id) {
    setKeypad(false);
    if (id === 'task-drawer') {
      $('task-search').value = '';
      if (!$('other-blocked-count').hidden) model.taskFilter = 'all';
      renderTaskList();
      $('task-list').scrollTop = 0;
    }
    if (id === 'push-card') queueMicrotask(restartPushStatus);
    if (id === 'new-task') model.promptOpenCount += 1;
  },
  onClose(id) {
    if (id === 'push-card') restartPushStatus();
    if (id === 'options-panel') $('diagnostics-details').open = false;
    if (id === 'focus-view' && model.deepLink?.workspace && !model.deepLink.targetsTask) clearDeepLink();
  },
});

const uiUpdates = setupUiUpdates({
  busy: () => model.controlBusy,
  applied(stylesChanged) {
    updateSendActions();
    if (stylesChanged) {
      updateScrollGestures();
      if (!model.outputPaused) scrollToLatest();
    }
  },
});

$('login-form').addEventListener('submit', login);
$('discovery-refresh')?.addEventListener('click', discoverBridge);
$('discovery-test')?.addEventListener('click', testDiscovery);
$('discovery-urls')?.addEventListener('click', async (event) => {
  const value = event.target.closest('[data-copy-url]')?.dataset.copyUrl;
  if (!value) return;
  try { await navigator.clipboard.writeText(value); showToast('地址已复制'); }
  catch { showToast(`请手动复制：${value}`); }
});
$('reveal-token').addEventListener('click', () => {
  const input = $('token');
  const visible = input.type === 'text';
  input.type = visible ? 'password' : 'text';
  $('reveal-token').textContent = visible ? '显示' : '隐藏';
  $('reveal-token').setAttribute('aria-label', visible ? '显示令牌' : '隐藏令牌');
});
$('logout-button').addEventListener('click', logout);
$('diagnostics-details')?.addEventListener('toggle', (event) => {
  if (event.currentTarget.open) void loadOwnerDiagnostics({ force: true });
});
$('refresh-button').addEventListener('click', () => {
  $('refresh-button').classList.add('is-spinning');
  void uiUpdates.check();
  void refreshState().catch(() => {});
});
$('output-refresh').addEventListener('click', () => void loadPaneOutput());
$('copy-output').addEventListener('click', () => copyOutput());
$('recover-draft').addEventListener('click', recoverDraft);
for (const button of document.querySelectorAll('[data-output-view]')) {
  button.addEventListener('click', () => {
    panels.close();
    if (model.outputView === button.dataset.outputView) return;
    model.outputView = button.dataset.outputView;
    storageSet(OUTPUT_VIEW_KEY, model.outputView);
    reloadOutputView();
  });
}
$('output-jump-latest').addEventListener('click', jumpOutputLatest);
$('output-follow').addEventListener('click', () => {
  panels.close();
  if (model.outputPaused) jumpOutputLatest();
  else setOutputPaused(true);
});
$('clear-output').addEventListener('click', () => {
  panels.close();
  clearOutput();
  model.outputPaused = true;
  renderOutput();
  announce('已清除本页预览，电脑终端内容保持不变');
});
$('attention-dismiss').addEventListener('click', () => {
  model.reminderDismissed = true;
  clearDeepLink();
  $('attention-note').hidden = true;
  announce('提醒已收起');
});
for (const id of ['input-tools-toggle', 'attention-keys']) {
  $(id).addEventListener('click', () => setKeypad($('terminal-keys').hidden));
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('terminal-keys').hidden) {
    setKeypad(false);
    $('input-tools-toggle').focus({ preventScroll: true });
  }
});
$('task-search').addEventListener('input', renderTaskList);
document.querySelector('.task-filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  model.taskFilter = button.dataset.filter;
  renderTaskList();
});
$('task-list').addEventListener('click', (event) => {
  const paneId = event.target.closest('[data-open-pane]')?.dataset.openPane;
  if (paneId) openTask(paneId);
});
$('login-method').addEventListener('change', () => {
  const pairing = $('login-method').value === 'pair';
  $('pairing-fields').hidden = !pairing;
  $('token-fields').hidden = pairing;
  $('pairing-code').value = '';
  $('token').value = '';
  $('login-error').textContent = '';
  (pairing ? $('pairing-code') : $('token')).focus();
});
$('push-button').addEventListener('click', enablePush);
$('focus-list').addEventListener('click', (event) => { const id = event.target.closest('[data-focus-pane]')?.dataset.focusPane; if (id) void focusPane(id); });
$('workspace-list').addEventListener('click', (event) => { const id = event.target.closest('[data-focus-workspace]')?.dataset.focusWorkspace; if (id) void focusWorkspace(id); });
$('prompt-form').addEventListener('submit', sendAgentPrompt);
$('input-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void sendPaneInput($('reply-button'));
});
$('prompt-text').addEventListener('input', () => { clearControlError('prompt-error'); updateControlCounts(); });
$('input-text').addEventListener('input', () => { clearControlError('input-error'); updateControlCounts(); });
$('terminal-keys').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-input-key], #input-text-button');
  if (button && !button.disabled) void sendPaneInput(button);
});

setupTheme();
setupDrawerSwipe($('task-drawer'), panels.open);
setupOutputScrolling();
setupConnectivityListeners();
setupViewport();
renderControlAvailability();
updateControlCounts();
discoverBridge();
setAuthenticated(false);
void registerServiceWorker().catch(() => {});
void restoreSession();
