import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM, VirtualConsole } from 'jsdom';
import { messageLabel, renderConversation } from '../public/conversation.js';
import { ALLOWED_INPUT_KEYS } from '../src/herdr-client.js';

const [html, app, ansi, deepLink, shell, uiUpdates, uiJson] = await Promise.all(
  ['index.html', 'app.js', 'ansi.js', 'deep-link.js', 'shell.js', 'ui-updates.js', 'ui.json'].map((name) => readFile(new URL(`../public/${name}`, import.meta.url), 'utf8')),
);
const uiConfig = JSON.parse(uiJson);
// jsdom does not load ES modules. Inject the document-independent renderer
// and run the browser-dependent modules inside the window.
const script = `
const { parseDeepLink } = (() => { ${deepLink.replace(/^export /gm, '')}; return { parseDeepLink }; })();
const { ansiToText, renderAnsi } = (() => { ${ansi.replace(/^export /gm, '')}; return { ansiToText, renderAnsi }; })();
${shell.replace(/^export /gm, '')}
${uiUpdates.replace(/^export /gm, '')}
${app.replace(/^import .*;\n/gm, '')}
`;
const LAST_TASK_KEY = 'herdr-mobile-bridge:last-task:v1';
const CACHE_KEY = 'herdr-mobile-bridge:last-state:v1';
const SESSION_KEY = 'herdr-mobile-bridge:authenticated:v1';
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function state(version = 'initial') {
  return {
    version, focused_pane_id: 'pane-a', focused_workspace_id: 'workspace',
    workspaces: [{ workspace_id: 'workspace', label: 'Demo' }],
    panes: [
      { pane_id: 'pane-a', workspace_id: 'workspace', title: 'Pane A', agent_status: 'working' },
      { pane_id: 'pane-b', workspace_id: 'workspace', title: 'Pane B', agent_status: 'done' },
    ],
  };
}

function taskState() {
  return {
    version: 'multiple-tasks', focused_pane_id: 'pane-a', focused_workspace_id: 'workspace-a',
    workspaces: [
      { workspace_id: 'workspace-a', label: 'Alpha project' },
      { workspace_id: 'workspace-b', label: 'Beta project' },
    ],
    panes: [
      { pane_id: 'pane-a', workspace_id: 'workspace-a', agent: 'codex', display_agent: 'Codex', agent_status: 'working' },
      { pane_id: 'pane-c', workspace_id: 'workspace-b', agent: 'claude', display_agent: 'Claude', agent_status: 'done' },
      { pane_id: 'pane-b', workspace_id: 'workspace-b', agent: 'codex', display_agent: 'Codex', agent_status: 'blocked' },
    ],
  };
}

function diagnosticsState() {
  return {
    ok: true,
    auth: { kind: 'session', owner: true, expires_at: null },
    service: { version: 'test', pid: 1234, uptime_seconds: 61, started_at: new Date().toISOString() },
    herdr: { version: 'test', protocol: 2 },
    bridge: { host: '127.0.0.1', port: 8787, socket_path: '/tmp/herdr.sock', socket_present: true, config_dir: '/tmp/config', state_dir: '/tmp/state', loopback: true },
    config: { lan_proxy_enabled: false, lan_proxy_allowed_cidrs: [], cookie_secure: false, allowed_origin: '', rate_limit_per_minute: 120, rate_limit_burst: 30, rate_limit_max_entries: 4096, request_body_timeout_ms: 10000 },
    network: { bridge: { host: '127.0.0.1', port: 8787 }, lan_proxy: { enabled: false, running: false, urls: [] }, request: { secure: false }, hints: { manual_forward: 'socat TCP-LISTEN:18787,bind=<LAN_IP>,reuseaddr,fork TCP:127.0.0.1:8787' } },
    runtime: { pid: 1234 },
    state: { error: null, counts: { workspaces: 1, tabs: 0, panes: 2, agents: 0, persisted_statuses: 0 }, focus: { workspace_id: 'workspace', tab_id: null, pane_id: 'pane-a' }, workspaces: [], tabs: [], panes: [], agents: [], persisted_statuses: {} },
    push: { subscription_count: 0, public_key_configured: true, status: null },
    events: { generation: 'generation-1', latest_seq: 7 },
  };
}

function assertTargetIdentity(text, paneId, snapshot) {
  const pane = snapshot.panes.find((item) => item.pane_id === paneId);
  const workspace = snapshot.workspaces.find((item) => item.workspace_id === pane.workspace_id);
  const label = pane.title || pane.terminal_title_stripped || pane.label || pane.display_agent || pane.agent;
  assert.equal(text.includes(paneId), false, `default UI must not expose internal pane ID ${paneId}: ${text}`);
  assert.ok(text.includes(label), `target must include its readable label ${label}: ${text}`);
  assert.ok(text.includes(workspace.label), `target must identify its workspace: ${text}`);
}

function page(t, { bootPending = false, signedIn = true, ownerSession = false, initialOnline = true, initialState = state(), cacheRecord = null, sessionMarker = false, url = 'http://localhost/', beforeBoot } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error.message));
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  t.after(async () => { await tick(); dom.window.close(); assert.deepEqual(errors, []); });
  const { window } = dom;
  if (cacheRecord) window.localStorage.setItem(CACHE_KEY, JSON.stringify(cacheRecord));
  if (sessionMarker) window.localStorage.setItem(SESSION_KEY, '1');
  // jsdom only implements dialog.open. Simulate native modal focus and close
  // events so these tests can exercise production panel handlers.
  window.HTMLDialogElement.prototype.showModal = function () {
    this.previousFocus = window.document.activeElement;
    this.open = true;
    this.querySelector('[autofocus]')?.focus();
  };
  window.HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.previousFocus?.focus();
    window.queueMicrotask(() => this.dispatchEvent(new window.Event('close')));
  };
  window.TextEncoder = TextEncoder;
  window.scrollTo = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.confirm = () => true;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const requests = [];
  const holds = [];
  const streams = [];
  let currentState = initialState;
  let online = initialOnline;
  let ownerSignedIn = ownerSession;
  Object.defineProperty(window.navigator, 'onLine', { get: () => online });
  class EventSource extends window.EventTarget {
    static CLOSED = 2;
    constructor(url) { super(); this.url = url; this.readyState = 1; streams.push(this); }
    close() { this.readyState = EventSource.CLOSED; }
    emit(type, data = {}) {
      const event = new window.MessageEvent(type, { data: JSON.stringify(data) });
      this[`on${type}`]?.(event);
      this.dispatchEvent(event);
    }
  }
  window.EventSource = EventSource;
  const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  function hold(path, { honorAbort = false } = {}) {
    let resolve;
    let reject;
    let started;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const received = new Promise((yes) => { started = yes; });
    const item = { path, promise, honorAbort, reject, started, resolve, respond: (body, status) => resolve(reply(body, status)) };
    item.waitForRequest = async () => {
      let timer;
      try {
        await Promise.race([received, new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error(`No request for ${path}`)), 1000);
        })]);
      } finally { clearTimeout(timer); }
    };
    holds.push(item);
    return item;
  }
  const boot = bootPending ? hold('/api/state') : null;
  window.fetch = (url, options = {}) => {
    const path = new URL(url, window.location.href).pathname;
    const request = { path, options, url: new URL(url, window.location.href) };
    requests.push(request);
    const index = holds.findIndex((item) => item.path === path);
    if (index !== -1) {
      const [item] = holds.splice(index, 1);
      item.request = request;
      item.started();
      if (item.honorAbort && options.signal) {
        const abort = () => item.reject(new window.DOMException('Request aborted', 'AbortError'));
        if (options.signal.aborted) abort();
        else options.signal.addEventListener('abort', abort, { once: true });
        const cleanup = () => options.signal.removeEventListener('abort', abort);
        void item.promise.then(cleanup, cleanup);
      }
      // Deliberately allow delivery after abort: guards must also cover a
      // response already received while its body or continuation was pending.
      return item.promise;
    }
    if (path === '/api/auth/logout') { signedIn = false; ownerSignedIn = false; }
    if (path === '/api/auth/login') { signedIn = true; ownerSignedIn = true; return Promise.resolve(reply({ ok: true, owner_access: true })); }
    if (path === '/api/auth/pair') { signedIn = true; ownerSignedIn = false; return Promise.resolve(reply({ ok: true, owner_access: false })); }
    if (path === '/api/state') return Promise.resolve(signedIn ? reply(currentState) : reply({}, 401));
    if (path === '/api/diagnostics') return Promise.resolve(ownerSignedIn ? reply(diagnosticsState()) : reply({ error: { code: 'owner_required', message: 'owner diagnostics require an owner session' } }, 403));
    if (path.endsWith('/output')) {
      const pane = currentState.panes.find((item) => item.pane_id === decodeURIComponent(path.split('/')[3]));
      return Promise.resolve(reply({ text: `Output for ${pane?.title || pane?.display_agent || 'task'}` }));
    }
    if (path === '/api/discovery') return Promise.resolve(reply({ lan_proxy: { urls: [] } }));
    if (path === '/ui.json') return Promise.resolve(reply({}, 404));
    return Promise.resolve(reply({ ok: true }));
  };
  window.messageLabel = messageLabel;
  window.renderConversation = renderConversation;
  beforeBoot?.(window);
  window.eval(script);
  const $ = (id) => window.document.getElementById(id);
  const click = (id) => $(id).click();
  const type = (id, value) => { $(id).value = value; $(id).dispatchEvent(new window.Event('input', { bubbles: true })); };
  const change = (id, value) => { $(id).value = value; $(id).dispatchEvent(new window.Event('change', { bubbles: true })); };
  const submit = (id) => $(id).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const login = () => { change('login-method', 'token'); $('token').value = 'test-token'; submit('login-form'); };
  return {
    window, $, click, type, change, submit, login, hold, requests, streams, boot,
    selectedPane: () => $('task-list').querySelector('[aria-current="true"]')?.dataset.openPane,
    selectPane(id) {
      if (!$('task-drawer').open) click('task-toggle');
      const card = [...$('task-list').querySelectorAll('[data-open-pane]')].find((item) => item.dataset.openPane === id);
      assert.ok(card, `expected ${id} in the drawer`);
      card.click();
      assert.equal($('task-drawer').open, false);
    },
    cache: () => JSON.parse(window.localStorage.getItem(CACHE_KEY) || 'null')?.data,
    setState: (value) => { currentState = value; },
    connectivity(value) { online = value; window.dispatchEvent(new window.Event(value ? 'online' : 'offline')); },
  };
}

test('startup opens one conversation, follows its output, and leaves the task list collapsed', async (t) => {
  const ui = page(t);
  await tick();
  assert.equal(ui.selectedPane(), 'pane-a');
  assert.equal(ui.$('agent-heading').textContent, 'Pane A');
  assert.equal(ui.$('output-console').textContent, 'Output for Pane A');
  assert.equal(ui.$('output-empty').hidden, true);
  assert.equal(ui.$('task-drawer').open, false);
  assert.equal(ui.$('diagnostics-details').open, false);
  assert.equal(ui.$('control-surface').parentElement, ui.$('app-shell'));
  assert.deepEqual(ui.requests.filter(({ path }) => path.endsWith('/output')).map(({ path }) => path), ['/api/panes/pane-a/output']);
});

test('owner diagnostics stay hidden for task sessions and contain internal details only after owner login', async (t) => {
  const ui = page(t, { signedIn: true });
  await tick();
  assert.equal(ui.$('diagnostics-details').hidden, true);
  assert.equal(ui.window.document.body.textContent.includes('pane-a'), false);
  assert.equal(ui.window.document.body.textContent.includes('socat'), false);

  ui.login();
  await tick();
  await tick();
  assert.equal(ui.$('diagnostics-details').hidden, false);
  assert.match(ui.$('diagnostics-output').textContent, /"pane_id": "pane-a"/);
  assert.match(ui.$('diagnostics-output').textContent, /socat TCP-LISTEN/);
  assert.match(ui.$('status-grid').textContent, /v2/);
});

test('first output load distinguishes pending, failed, and empty results', async (t) => {
  const ui = page(t, { bootPending: true });
  const failed = ui.hold('/api/panes/pane-a/output');
  ui.boot.respond(state());
  await tick();
  assert.equal(ui.$('empty-title').textContent, '正在读取…');
  assert.equal(ui.$('output-refresh').disabled, true);
  failed.respond({}, 503);
  await tick();
  assert.match(ui.$('output-error').textContent, /桥接服务暂时不可用/);
  assert.equal(ui.$('copy-output').disabled, true);
  const empty = ui.hold('/api/panes/pane-a/output');
  ui.click('output-refresh');
  empty.respond({ text: '' });
  await tick();
  assert.equal(ui.$('empty-title').textContent, '暂无输出');
  assert.equal(ui.$('output-console').textContent, '');
  assert.equal(ui.$('output-error').textContent, '');
});

test('the conversation requests recent unwrapped ANSI output and copies only plain text', async (t) => {
  let copied;
  const ui = page(t, { bootPending: true, beforeBoot(window) {
    window.navigator.clipboard = { writeText: async (text) => { copied = text; } };
  } });
  const output = ui.hold('/api/panes/pane-a/output');
  ui.boot.respond(state());
  await tick();
  assert.deepEqual(Object.fromEntries(output.request.url.searchParams), {
    lines: '80', source: 'recent_unwrapped', format: 'ansi', strip_ansi: '0',
  });
  output.respond({ output: '\x1b[1;32m通过\x1b[0m <test>' });
  await tick();
  assert.equal(ui.$('output-console').querySelector('.ansi-segment').textContent, '通过');
  assert.equal(ui.$('output-console').querySelector('test'), null);
  ui.click('copy-output');
  await tick();
  assert.equal(copied, '通过 <test>');
  assert.equal(JSON.stringify(ui.cache()).includes('通过'), false);
});

for (const change of ['task', 'session']) {
  test(`delayed clipboard denial cannot copy stale output after changing ${change}`, async (t) => {
    let deny;
    let copied = false;
    const ui = page(t, { beforeBoot(window) {
      window.navigator.clipboard = { writeText: () => new Promise((resolve, reject) => { deny = reject; }) };
      window.document.execCommand = () => { copied = true; return true; };
    } });
    await tick();
    ui.click('copy-output');
    if (change === 'session') {
      ui.click('logout-button');
      await tick();
      ui.login();
    } else ui.selectPane('pane-b');
    await tick();
    deny(new Error('permission denied'));
    await tick();
    assert.equal(copied, false);
    assert.equal(ui.$('toast').hidden, true);
  });
}

test('selecting a task updates its summary and disambiguates same-named agents without changing computer focus', async (t) => {
  const snapshot = taskState();
  const ui = page(t, { initialState: snapshot });
  await tick();
  assert.equal(ui.selectedPane(), 'pane-b', 'an initial selection should prioritize blocked work');
  for (const pane of snapshot.panes) {
    const card = ui.$('task-list').querySelector(`[data-open-pane="${pane.pane_id}"]`);
    assertTargetIdentity(card.textContent, pane.pane_id, snapshot);
    const focusItem = ui.window.document.querySelector(`[data-focus-pane="${pane.pane_id}"]`).closest('.focus-item');
    assertTargetIdentity(focusItem.textContent, pane.pane_id, snapshot);
  }
  ui.selectPane('pane-a');
  await tick();
  assertTargetIdentity(`${ui.$('agent-heading').textContent} ${ui.$('agent-detail').textContent}`, 'pane-a', snapshot);
  ui.selectPane('pane-b');
  await tick();
  assert.equal(ui.$('metric-state').textContent, '需要介入');
  assertTargetIdentity(`${ui.$('agent-heading').textContent} ${ui.$('agent-detail').textContent}`, 'pane-b', snapshot);
  assert.ok(ui.$('agent-detail').textContent.includes('需要介入'));
  for (const id of ['output-target-label', 'control-target-name']) {
    assertTargetIdentity(ui.$(id).textContent, 'pane-b', snapshot);
  }
  assertTargetIdentity(ui.$('desktop-focus').textContent, 'pane-a', snapshot);
  assert.equal(ui.$('metric-focus').textContent, 'Codex', 'the separately labelled computer display still describes actual focus');
  assert.equal(ui.window.document.querySelector('[data-focus-pane="pane-a"]').disabled, true);
  assert.equal(ui.window.document.querySelector('[data-focus-pane="pane-b"]').disabled, false);
  assert.equal(ui.requests.some((request) => request.path.startsWith('/api/focus/')), false);
  ui.selectPane('pane-a');
  ui.setState({ ...snapshot, focused_pane_id: 'pane-c', focused_workspace_id: 'workspace-b' });
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.selectedPane(), 'pane-a', 'a refresh must retain the selected task despite blocked work and changed computer focus');
  assertTargetIdentity(`${ui.$('agent-heading').textContent} ${ui.$('agent-detail').textContent}`, 'pane-a', snapshot);
  assertTargetIdentity(ui.$('desktop-focus').textContent, 'pane-c', snapshot);
});

test('drawer task cards prioritize blocked work and open the correct pane without focusing the computer', async (t) => {
  const snapshot = taskState();
  const ui = page(t, { initialState: snapshot });
  await tick();
  ui.click('pane-context');
  const cards = [...ui.$('task-list').querySelectorAll('[data-open-pane]')];
  assert.equal(cards.length, snapshot.panes.length);
  assert.equal(cards[0].dataset.openPane, 'pane-b');
  for (const card of cards) assertTargetIdentity(card.textContent, card.dataset.openPane, snapshot);
  cards[0].click();
  await tick();
  assert.equal(ui.$('task-drawer').open, false);
  assert.equal(ui.$('attention-note').hidden, false);
  assert.equal(ui.selectedPane(), 'pane-b');
  assert.equal(ui.$('agent-heading').textContent, 'Codex');
  assert.match(ui.$('agent-detail').textContent, /Beta project/);
  assert.equal(ui.requests.filter((request) => request.path.endsWith('/output')).at(-1).path, '/api/panes/pane-b/output');
  for (const paneId of ['pane-a', 'pane-c']) {
    ui.selectPane(paneId);
    await tick();
    assert.equal(ui.$('attention-note').hidden, true);
    assert.equal(ui.selectedPane(), paneId);
    assert.equal(ui.requests.filter((request) => request.path.endsWith('/output')).at(-1).path, `/api/panes/${paneId}/output`);
  }
  assert.equal(ui.requests.some((request) => request.path.startsWith('/api/focus/')), false);
});

test('drawer filters count all tasks and never switch the reply target or show an unrelated preview', async (t) => {
  const ui = page(t, { initialState: taskState() });
  await tick();
  const filter = (name) => ui.window.document.querySelector(`[data-filter="${name}"]`);
  const visible = () => [...ui.$('task-list').querySelectorAll('[data-open-pane]')].map((item) => item.dataset.openPane);
  ui.click('task-toggle');
  const original = ui.$('output-console').firstChild;
  assert.equal(filter('all').querySelector('b').textContent, '3');
  assert.equal(filter('blocked').querySelector('b').textContent, '1');
  const before = ui.requests.length;
  filter('working').querySelector('b').click();
  assert.deepEqual(visible(), ['pane-a']);
  assert.equal(filter('working').getAttribute('aria-pressed'), 'true');
  assert.equal(filter('all').getAttribute('aria-pressed'), 'false');
  assertTargetIdentity(ui.$('control-target-name').textContent, 'pane-b', taskState());
  assert.equal(ui.$('output-console').firstChild, original);
  filter('all').click();
  ui.type('task-search', ' BeTA ');
  assert.deepEqual(visible(), ['pane-b', 'pane-c']);
  ui.type('task-search', 'no results');
  assert.deepEqual(visible(), []);
  assert.match(ui.$('task-list').textContent, /未找到/);
  ui.type('task-search', 'codex');
  filter('blocked').click();
  assert.deepEqual(visible(), ['pane-b']);
  ui.type('task-search', '');
  assert.equal(ui.requests.length, before);
  const next = taskState();
  next.panes[2].agent_status = 'done';
  ui.setState(next);
  ui.click('refresh-button');
  await tick();
  assert.equal(filter('blocked').querySelector('b').textContent, '0');
  assert.equal(filter('done').querySelector('b').textContent, '2');
  assert.deepEqual(visible(), []);
  assert.match(ui.$('task-list').textContent, /暂无这类任务/);
  filter('all').click();
  assert.equal(visible().length, 3);
});

test('unnamed task numbering stays consistent after sorting, filtering and opening output', async (t) => {
  const snapshot = state();
  for (const pane of snapshot.panes) delete pane.title;
  snapshot.panes[1].agent_status = 'working';
  snapshot.panes[0].agent_status = 'done';
  const ui = page(t, { initialState: snapshot });
  await tick();
  ui.click('task-toggle');
  ui.window.document.querySelector('[data-filter="working"]').click();
  const card = ui.$('task-list').querySelector('button');
  assert.match(card.textContent, /任务 2/);
  card.querySelector('svg').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  await tick();
  assert.equal(ui.$('task-drawer').open, false);
  assert.equal(ui.$('agent-heading').textContent, '任务 2');
  assert.equal(ui.selectedPane(), 'pane-b');
  ui.click('task-toggle');
  assert.equal(ui.$('task-drawer').open, true);
  assert.equal(ui.$('task-list').querySelectorAll('button').length, 1);
});

test('the task badge reveals blocked work outside the selected pane and clears stale filters', async (t) => {
  const ui = page(t, { initialState: taskState() });
  await tick();
  const badge = ui.$('other-blocked-count');
  assert.equal(badge.hidden, true);
  ui.click('task-toggle');
  ui.window.document.querySelector('[data-filter="working"]').click();
  ui.$('task-list').querySelector('button').click();
  await tick();
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '1');
  ui.connectivity(false);
  assert.equal(badge.hidden, true);
  ui.connectivity(true);
  await tick();
  assert.equal(badge.hidden, false);
  badge.click();
  assert.equal(ui.$('task-drawer').open, true);
  assert.equal(ui.$('task-list').querySelector('button').dataset.openPane, 'pane-b');
  assert.equal(ui.selectedPane(), 'pane-a');
  ui.$('task-list').querySelector('button').click();
  await tick();
  assert.equal(badge.hidden, true);
});

test('opening a pane on the computer preserves the mobile task and its output', async (t) => {
  const snapshot = taskState();
  const ui = page(t, { initialState: snapshot });
  await tick();
  ui.selectPane('pane-b');
  await tick();
  const output = ui.$('output-console').textContent;
  assert.equal(output, 'Output for Codex');
  ui.click('output-tools-toggle');
  ui.click('focus-toggle');
  assert.equal(ui.$('focus-view').open, true);
  const pending = ui.hold('/api/focus/pane');
  ui.window.document.querySelector('[data-focus-pane="pane-c"]').click();
  assert.deepEqual(JSON.parse(pending.request.options.body), { pane_id: 'pane-c' });
  ui.setState({ ...snapshot, focused_pane_id: 'pane-c', focused_workspace_id: 'workspace-b' });
  pending.respond({ ok: true });
  await tick();
  assert.equal(ui.selectedPane(), 'pane-b');
  assertTargetIdentity(ui.$('control-target-name').textContent, 'pane-b', snapshot);
  assertTargetIdentity(ui.$('desktop-focus').textContent, 'pane-c', snapshot);
  assert.equal(ui.$('output-console').textContent, output);
  assert.equal(ui.requests.some((request) => request.path === '/api/panes/pane-c/output'), false);
});

for (const [trigger, panel] of [['task-toggle', 'task-drawer'], ['new-task-toggle', 'new-task']]) {
  test(`a pending output reply cannot pull the user out of ${panel}`, async (t) => {
    const ui = page(t);
    await tick();
    const pending = ui.hold('/api/panes/pane-a/output');
    ui.click('output-refresh');
    ui.click(trigger);
    assert.equal(ui.$(panel).open, true);
    const focus = ui.window.document.activeElement;
    pending.respond({ text: 'Progress in the background' });
    await tick();
    assert.equal(ui.$(panel).open, true);
    assert.equal(ui.$(trigger).getAttribute('aria-expanded'), 'true');
    assert.equal(ui.window.document.activeElement, focus);
    assert.equal(ui.$('output-console').textContent, 'Progress in the background');
  });
}

for (const status of ['blocked', 'done']) {
  test(`${status} attention opens the correct conversation with advanced actions collapsed`, async (t) => {
    const snapshot = taskState();
    snapshot.panes.find((pane) => pane.pane_id === 'pane-b').agent_status = status;
    const ui = page(t, { initialState: snapshot, url: `http://localhost/?view=attention&pane=pane-b&workspace=workspace-b&status=${status}` });
    await tick();
    const follows = ui.window.Node.DOCUMENT_POSITION_FOLLOWING;
    assert.equal(ui.selectedPane(), 'pane-b');
    assert.equal(ui.$('attention-note').hidden, false);
    assert.equal(ui.$('attention-keys').hidden, status !== 'blocked');
    assert.ok(ui.$('output-console').compareDocumentPosition(ui.$('input-form')) & follows);
    assert.equal(ui.$('prompt-form').closest('dialog').open, false);
    assert.equal(ui.$('terminal-keys').hidden, true);
    assert.equal(ui.$('reply-button').disabled, true);
    assert.equal(ui.$('input-text').disabled, false);
    assert.deepEqual(ui.requests.filter(({ path }) => path.endsWith('/output')).map(({ path }) => path), ['/api/panes/pane-b/output']);
    ui.click('attention-dismiss');
    assert.equal(ui.$('attention-note').hidden, true);
    assert.equal(ui.selectedPane(), 'pane-b');
    assert.equal(ui.window.location.search, '');
  });
}

test('terminal tools share the screen one at a time and closing them preserves drafts', async (t) => {
  const ui = page(t, { initialState: taskState() });
  await tick();
  for (const pane of ['pane-a', 'pane-b']) {
    ui.selectPane(pane);
    await tick();
    assert.equal(ui.$('output-tools-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(ui.$('input-tools-toggle').getAttribute('aria-expanded'), 'false');
    ui.type('input-text', '草稿');
    ui.click(pane === 'pane-b' ? 'attention-keys' : 'input-tools-toggle');
    assert.equal(ui.$('terminal-keys').hidden, false);
    assert.equal(ui.$('input-tools-toggle').getAttribute('aria-expanded'), 'true');
    ui.click('output-tools-toggle');
    assert.equal(ui.$('input-tools-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(ui.$('terminal-keys').hidden, true);
    assert.equal(ui.$('options-panel').open, true);
    assert.equal(ui.$('input-text').value, '草稿');
    ui.$('options-panel').querySelector('[data-close]').click();
    assert.equal(ui.$('options-panel').open, false);
  }
  assert.equal(ui.requests.some(({ path }) => path.startsWith('/api/control/')), false);
});

test('console reflow keeps following output until the reader scrolls back', async (t) => {
  let resize;
  const ui = page(t, { beforeBoot(window) {
    window.ResizeObserver = class {
      constructor(callback) { resize = callback; }
      observe() {}
    };
  } });
  await tick();
  const target = ui.$('output-scroll');
  const jump = ui.$('output-jump-latest');
  let height = 700;
  Object.defineProperties(target, {
    scrollHeight: { value: 1200 },
    clientHeight: { get: () => height },
  });
  resize([{ target }]);
  target.scrollTop = 500;
  height = 350;
  target.dispatchEvent(new ui.window.Event('scroll'));
  resize([{ target }]);
  assert.equal(jump.hidden, true);
  assert.equal(target.scrollTop, target.scrollHeight);
  target.scrollTop = 200;
  target.dispatchEvent(new ui.window.Event('scroll'));
  assert.equal(jump.hidden, false);
  height = 600;
  resize([{ target }]);
  assert.equal(target.scrollTop, 200);
});

test('reply and Enter sends the selected pane, text, and enter key through the existing input API', async (t) => {
  const ui = page(t, { initialState: taskState() });
  await tick();
  ui.selectPane('pane-b');
  await tick();
  ui.type('input-text', 'yes，继续');
  ui.click('reply-button');
  await tick();
  const inputs = ui.requests.filter((request) => request.path === '/api/control/input');
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(inputs[0].options.body), { pane_id: 'pane-b', text: 'yes，继续', keys: ['enter'] });
  assert.equal(ui.$('attention-note').hidden, false);
  assert.equal(ui.$('input-text').value, '');
  assert.equal(ui.$('reply-button').disabled, true);
  assert.equal(ui.requests.some((request) => request.path === '/api/control/prompt' || request.path.startsWith('/api/focus/')), false);
});

test('blank replies never send Enter, while the explicit key preserves the current draft', async (t) => {
  const ui = page(t, { url: 'http://localhost/?pane=pane-a' });
  await tick();
  const inputs = () => ui.requests.filter(({ path }) => path === '/api/control/input')
    .map(({ options }) => JSON.parse(options.body));
  for (const text of ['', '  \n　']) {
    ui.type('input-text', text);
    assert.equal(ui.$('reply-button').disabled, true);
    ui.click('reply-button');
    ui.submit('input-form');
  }
  assert.deepEqual(inputs(), []);
  ui.type('input-text', '保留草稿');
  ui.click('input-tools-toggle');
  ui.window.document.querySelector('[data-input-key="enter"]').click();
  await tick();
  assert.deepEqual(inputs(), [{ pane_id: 'pane-a', text: '', keys: ['enter'] }]);
  assert.equal(ui.$('input-text').value, '保留草稿');
  ui.click('input-text-button');
  await tick();
  assert.deepEqual(inputs()[1], { pane_id: 'pane-a', text: '保留草稿', keys: [] });
  assert.equal(ui.$('input-text').value, '');
  assert.equal(ui.$('reply-button').disabled, true);
});

// Capture longer timers without slowing down DOM boot or the test runner.
function timedPage(t, options = {}) {
  const timers = new Map();
  const ui = page(t, { ...options, beforeBoot(window) {
    options.beforeBoot?.(window);
    const set = window.setTimeout;
    const clear = window.clearTimeout;
    window.setTimeout = (fn, delay, ...args) => {
      if (delay < 80 || !delay) return set(fn, delay, ...args);
      const id = Symbol();
      timers.set(id, { delay, fn: () => fn(...args) });
      return id;
    };
    // Like a browser, ignore cancellation of timers that already fired.
    window.clearTimeout = (id) => { if (typeof id === 'symbol') timers.delete(id); else clear(id); };
  } });
  return {
    ...ui,
    hasDelay: (ms) => [...timers.values()].some(({ delay }) => delay === ms),
    fire(ms) {
      for (const [id, item] of [...timers]) {
        if (item.delay === ms && timers.delete(id)) item.fn();
      }
    },
  };
}

const codexPath = '/api/panes/pane-a/output';
const outputViewKey = 'herdr-mobile-bridge:output-view';

function codexState(key = 'thread-a', status = 'working') {
  const snapshot = state();
  Object.assign(snapshot.panes[0], { agent: 'codex', conversation_key: key, agent_status: status });
  return snapshot;
}

function codexOutput(text = '**完成** `check`', status = 'active') {
  return { pane_id: 'pane-a', conversation: { status, messages: [
    { role: 'user', text: '先检查' }, { role: 'assistant', text, truncated: true },
  ] } };
}

async function codexPage(t, options = {}) {
  const snapshot = codexState();
  const ui = timedPage(t, { initialState: snapshot, bootPending: true, ...options });
  const output = ui.hold(codexPath);
  ui.boot.respond(snapshot);
  await output.waitForRequest();
  assert.equal(output.request.options.headers['X-Conversation-Key'], 'thread-a');
  assert.equal(output.request.url.searchParams.get('view'), 'auto');
  assert.ok(!output.request.url.href.includes('thread-a'));
  output.respond(codexOutput());
  await tick();
  return ui;
}

test('a new Codex chat starts in the message view, supports raw terminal and follows its first turn', async (t) => {
  const snapshot = codexState('thread-a', 'idle');
  const ui = timedPage(t, { initialState: snapshot, bootPending: true });
  const output = ui.hold(codexPath);
  ui.boot.respond(snapshot);
  await output.waitForRequest();
  const empty = { pane_id: 'pane-a', conversation: { status: 'idle', messages: [] } };
  output.respond(empty);
  await tick();
  assert.equal(ui.$('output-empty').hidden, false);
  assert.equal(ui.$('empty-title').textContent, '新对话');
  assert.match(ui.$('output-status').textContent, /Codex 消息/);
  assert.equal(ui.$('output-console').hidden, true);
  assert.equal(ui.$('copy-output').disabled, true);
  assert.equal(ui.$('conversation-progress').hidden, true);
  ui.type('input-text', '第一条消息');
  const switchView = (mode) => {
    ui.click('output-tools-toggle');
    ui.window.document.querySelector(`[data-output-view="${mode}"]`).click();
  };
  switchView('terminal');
  await tick();
  assert.match(ui.$('output-status').textContent, /原始终端/);
  assert.equal(ui.$('output-console').textContent, 'Output for Pane A');
  const back = ui.hold(codexPath);
  switchView('auto');
  back.respond(empty);
  await tick();
  assert.equal(ui.$('input-text').value, '第一条消息');
  assert.equal(ui.$('output-console').textContent, '');
  ui.click('reply-button');
  await tick();
  const first = ui.hold(codexPath);
  ui.fire(420);
  assert.equal(first.request.url.searchParams.get('view'), 'auto');
  first.respond(codexOutput('开始执行'));
  await tick();
  assert.equal(ui.$('output-empty').hidden, true);
  assert.equal(ui.$('conversation-messages').hidden, false);
  assert.match(ui.$('conversation-messages').textContent, /开始执行/);
  assert.equal(ui.$('conversation-progress').hidden, false);
});

test('Codex messages preserve formatting, selection and clipboard text without caching keys or messages', async (t) => {
  let copied;
  const ui = await codexPage(t, { beforeBoot(window) {
    window.navigator.clipboard = { writeText: async (text) => { copied = text; } };
  } });
  const messages = ui.$('conversation-messages');
  const article = messages.lastElementChild;
  assert.equal(messages.hidden, false);
  assert.equal(ui.$('output-console').hidden, true);
  assert.equal(ui.$('conversation-progress').hidden, false);
  assert.match(ui.$('output-status').textContent, /Codex 消息/);
  assert.equal(article.querySelector('strong').textContent, '完成');
  ui.click('copy-output');
  await tick();
  assert.equal(copied, '你\n先检查\n\nCodex\n**完成** `check`\n（消息已截断）');
  const next = ui.hold(codexPath);
  ui.fire(3000);
  next.respond(codexOutput(undefined, 'idle'));
  await tick();
  assert.equal(messages.lastElementChild, article, 'unchanged messages must keep their DOM nodes');
  assert.equal(ui.$('conversation-progress').hidden, true);
  assert.equal(ui.hasDelay(10000), true);
  assert.doesNotMatch(JSON.stringify(ui.window.localStorage), /conversation_key|thread-a|先检查|完成/);
  const late = ui.hold(codexPath);
  ui.fire(10000);
  ui.click('logout-button');
  late.respond(codexOutput('迟到的回复'));
  await tick();
  assert.equal(messages.childNodes.length, 0);
  assert.equal(ui.$('copy-output').disabled, true);
  assert.equal(ui.cache(), undefined);
});

test('live progress and tool updates preserve selected content and remain distinct on copy', async (t) => {
  let copied;
  const ui = await codexPage(t, { beforeBoot(window) {
    window.navigator.clipboard = { writeText: async (text) => { copied = text; } };
  } });
  const messages = ui.$('conversation-messages');
  const progress = { role: 'assistant', kind: 'progress', text: '正在 **检查**。' };
  const tool = { role: 'assistant', kind: 'tool', status: 'inProgress', text: '正在执行命令' };
  async function update(...items) {
    const next = ui.hold(codexPath);
    ui.fire(3000);
    const snapshot = codexOutput();
    snapshot.conversation.messages.splice(1, 1, ...items);
    next.respond(snapshot);
    await tick();
  }
  await update(progress, tool);
  const strong = messages.querySelector('strong');
  assert.equal(strong.textContent, '检查');
  assert.equal(messages.lastElementChild.textContent, '正在执行命令');
  const announcer = ui.$('output-status-announcer');
  assert.equal(announcer.textContent, '已加载 3 条 Codex 消息');
  ui.click('copy-output');
  await tick();
  assert.equal(copied, '你\n先检查\n\nCodex 进度\n正在 **检查**。\n\n工具状态\n正在执行命令');
  const completed = { ...tool, status: 'completed', text: '命令执行完成' };
  await update(progress, completed);
  assert.equal(announcer.textContent, '输出已复制');
  assert.equal(messages.querySelector('strong'), strong);
  assert.equal(messages.lastElementChild.textContent, '命令执行完成');
  await update(progress, completed, { role: 'assistant', text: '已完成' });
  assert.equal(messages.querySelector('strong'), strong);
  assert.equal(messages.lastElementChild.textContent, '已完成');
  assert.equal(announcer.textContent, '已加载 4 条 Codex 消息');
  assert.doesNotMatch(JSON.stringify(ui.window.localStorage), /命令执行|正在 \*\*检查/);
});

const livePath = `${codexPath}/live`;
const liveFrame = (text) => `${JSON.stringify({ pane_id: 'pane-a', conversation: { status: 'active', messages: [
  { role: 'user', text: '先检查' }, { role: 'assistant', kind: 'progress', streaming: true, text },
] } })}\n`;

async function livePage(t) {
  const snapshot = codexState();
  const ui = timedPage(t, { initialState: snapshot, bootPending: true, beforeBoot(window) {
    Object.assign(window, { TextDecoder, ReadableStream });
  } });
  const output = ui.hold(codexPath);
  const live = ui.hold(livePath);
  ui.boot.respond(snapshot);
  await output.waitForRequest();
  output.respond({ ...codexOutput('原有消息'), live: true });
  await live.waitForRequest();
  const { signal } = live.request.options;
  function start() {
    let stream;
    const body = new ReadableStream({ start(controller) { stream = controller; } });
    live.resolve(new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } }));
    return {
      send: (chunk) => stream.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk),
      close: () => stream.close(),
    };
  }
  return { ...ui, signal, live, start, messages: ui.$('conversation-messages') };
}

function keypadKeys(ui) {
  return [...ui.$('terminal-keys').querySelectorAll('[data-input-key]')].map((button) => button.dataset.inputKey);
}

async function pollUi(ui, config, status = 200) {
  const manifest = ui.hold('/ui.json');
  ui.fire(30_000);
  await manifest.waitForRequest();
  manifest.respond({ shell: uiConfig.shell, styles: 0, ...config }, status);
  await tick();
}

function stagedStyles(ui) {
  return [...ui.window.document.querySelectorAll('link[rel="stylesheet"][media="not all"]')];
}

function finishStyle(ui, link, result = 'load') {
  // jsdom does not fetch link resources. Model load, empty CSS and network errors.
  Object.defineProperty(link, 'sheet', { value: { cssRules: result === 'empty' ? [] : [{}] } });
  link.dispatchEvent(new ui.window.Event(result === 'error' ? 'error' : 'load'));
}

test('the published UI configuration works at startup with the built-in keypad as fallback', async (t) => {
  const ui = timedPage(t, { bootPending: true });
  assert.ok(keypadKeys(ui).includes('shift+tab'));
  assert.ok(Number.isSafeInteger(uiConfig.styles) && uiConfig.styles >= 0);
  assert.ok(uiConfig.keys.length && uiConfig.keys.every((key) => ALLOWED_INPUT_KEYS.includes(key)));
  assert.equal(new Set(uiConfig.keys).size, uiConfig.keys.length);
  const initial = ui.hold('/ui.json');
  assert.equal(ui.requests.some(({ path }) => path === '/ui.json'), false);
  ui.boot.respond(state());
  await initial.waitForRequest();
  assert.equal(initial.request.options.cache, 'no-store');
  assert.equal(initial.request.options.credentials, 'omit');
  assert.equal(initial.request.options.redirect, 'error');
  initial.respond(uiConfig);
  await tick();
  const styles = stagedStyles(ui);
  assert.equal(styles.length, uiConfig.styles ? 2 : 0);
  for (const link of styles) finishStyle(ui, link);
  await tick();
  assert.deepEqual(keypadKeys(ui), uiConfig.keys);
});

test('keypad checks preserve the live selection and both drafts, and only expose supported keys', async (t) => {
  const ui = await livePage(t);
  const live = ui.start();
  const original = keypadKeys(ui);
  const reply = ui.$('input-text');
  ui.type('prompt-text', '新任务草稿');
  ui.type('input-text', '保留草稿');
  reply.focus();
  reply.setSelectionRange(1, 3);
  for (const bad of [
    { keys: [] }, { keys: ['ctrl+q'] }, { keys: ['tab', 'tab'] }, { keys: ['TAB'] },
    { keys: ['tab'], shell: uiConfig.shell + 1 }, { keys: ['tab'], styles: -1 },
    { keys: ['tab'], styles: '/other.css' }, { keys: [{ key: 'tab', label: 'Enter' }] },
  ]) {
    await pollUi(ui, bad);
    assert.deepEqual(keypadKeys(ui), original);
    assert.equal(stagedStyles(ui).length, 0);
  }
  await pollUi(ui, { keys: ALLOWED_INPUT_KEYS });
  assert.deepEqual(keypadKeys(ui), ALLOWED_INPUT_KEYS);
  assert.equal(ui.$('terminal-keys').querySelector('[data-input-key="ctrl+z"]').disabled, true);
  const keys = ['ctrl+d', 'ctrl+z', 'shift+tab', 'enter'];
  await pollUi(ui, { keys });
  assert.deepEqual(keypadKeys(ui), keys);
  assert.equal(ui.selectedPane(), 'pane-a');
  assert.equal(ui.window.document.activeElement, reply);
  assert.deepEqual([reply.selectionStart, reply.selectionEnd], [1, 3]);
  assert.equal(ui.$('prompt-text').value, '新任务草稿');
  assert.equal(reply.value, '保留草稿');
  assert.equal(ui.signal.aborted, false);
  assert.equal(ui.streams.length, 1);
  assert.equal(ui.streams[0].readyState, 1);
  live.send(liveFrame('仍在生成'));
  await tick();
  assert.match(ui.messages.textContent, /仍在生成/);
  const posts = () => ui.requests.filter(({ path }) => path.startsWith('/api/control/'));
  const raw = ui.hold(codexPath);
  ui.click('input-tools-toggle');
  const button = (key) => ui.$('terminal-keys').querySelector(`[data-input-key="${key}"]`);
  assert.equal(button('shift+tab').disabled, true);
  raw.respond({ text: '已核对终端' });
  await tick();
  const prompts = [];
  ui.window.confirm = (text) => { prompts.push(text); return false; };
  for (const key of ['ctrl+d', 'ctrl+z']) {
    assert.ok(button(key).classList.contains('danger-key'));
    button(key).click();
    assert.ok(prompts.at(-1).includes(key));
  }
  assert.equal(posts().length, 0);
  button('shift+tab').click();
  await tick();
  assert.equal(posts().length, 1);
  assert.deepEqual(JSON.parse(posts()[0].options.body), {
    pane_id: 'pane-a', conversation_key: 'thread-a', keys: ['shift+tab'], text: '',
  });
  assert.equal(reply.value, '保留草稿');
});

test('a keypad update waits for the panel to close and for any pending send to finish', async (t) => {
  const ui = timedPage(t);
  await tick();
  const original = keypadKeys(ui);
  const pending = ui.hold('/ui.json');
  ui.fire(30_000);
  ui.click('input-tools-toggle');
  pending.respond({ shell: uiConfig.shell, styles: 0, keys: ['tab'] });
  await tick();
  assert.deepEqual(keypadKeys(ui), original);
  const send = ui.hold('/api/control/input');
  ui.$('terminal-keys').querySelector('[data-input-key="tab"]').click();
  const next = ui.hold('/ui.json');
  ui.click('input-tools-toggle');
  ui.fire(30_000);
  assert.equal(next.request, undefined);
  send.respond({ ok: true });
  await next.waitForRequest();
  next.respond({ shell: uiConfig.shell, styles: 0, keys: ['ctrl+a', 'tab'] });
  await tick();
  assert.deepEqual(keypadKeys(ui), ['ctrl+a', 'tab']);
  assert.equal(ui.requests.filter(({ path }) => path === '/api/control/input').length, 1);
});

test('style and key changes are atomic, retryable and do not interrupt live output', async (t) => {
  const ui = await livePage(t);
  const live = ui.start();
  const original = keypadKeys(ui);
  const sheets = () => [...ui.window.document.querySelectorAll('link[rel="stylesheet"]')];
  const current = sheets();
  const change = { styles: 1, keys: ['ctrl+a', 'shift+tab'] };
  const attempts = new Set();
  for (const failure of ['error', 'empty', 'timeout']) {
    await pollUi(ui, change);
    const [first, second] = stagedStyles(ui);
    attempts.add(second.href);
    assert.equal(first.previousElementSibling, current[0]);
    assert.equal(second.previousElementSibling, current[1]);
    finishStyle(ui, first);
    await tick();
    assert.equal(first.media, 'not all');
    assert.deepEqual(keypadKeys(ui), original);
    if (failure === 'timeout') ui.fire(8000);
    else finishStyle(ui, second, failure);
    await tick();
    assert.deepEqual(sheets(), current);
    assert.deepEqual(keypadKeys(ui), original);
  }
  await pollUi(ui, change);
  const ready = stagedStyles(ui);
  assert.equal(ready.length, 2);
  attempts.add(ready[1].href);
  assert.equal(attempts.size, 4, 'each retry must bypass cached failed responses');
  for (const [i, link] of ready.entries()) {
    const url = new URL(link.href);
    assert.equal(url.pathname, new URL(current[i].href).pathname);
    assert.equal(url.searchParams.get('hot'), '1');
    finishStyle(ui, link);
  }
  await tick();
  assert.deepEqual(sheets(), ready);
  assert.ok(ready.every((link) => !link.hasAttribute('media')));
  assert.deepEqual(keypadKeys(ui), change.keys);
  await pollUi(ui, change);
  await pollUi(ui, { styles: 0, keys: original });
  assert.equal(stagedStyles(ui).length, 0);
  assert.deepEqual(keypadKeys(ui), change.keys);
  assert.equal(ui.signal.aborted, false);
  assert.equal(ui.streams.length, 1);
  live.send(liveFrame('新样式仍在生成'));
  await tick();
  assert.match(ui.messages.textContent, /新样式仍在生成/);
  assert.equal(ui.requests.some(({ options }) => options.method === 'POST'), false);
});

test('UI checks stop when hidden or offline and late responses cannot reach a new session', async (t) => {
  const ui = timedPage(t);
  await tick();
  const original = keypadKeys(ui);
  const hidden = ui.hold('/ui.json');
  ui.fire(30_000);
  ui.click('refresh-button');
  assert.equal(ui.requests.filter(({ path }) => path === '/ui.json').length, 2);
  Object.defineProperty(ui.window.document, 'hidden', { value: true, configurable: true });
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  assert.equal(hidden.request.options.signal.aborted, true);
  hidden.respond({ shell: uiConfig.shell, styles: 0, keys: ['left'] });
  await tick();
  assert.equal(ui.hasDelay(30_000), false);
  assert.deepEqual(keypadKeys(ui), original);
  Object.defineProperty(ui.window.document, 'hidden', { value: false });
  ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  await tick();
  await pollUi(ui, { keys: ['tab'], styles: 2 });
  assert.equal(stagedStyles(ui).length, 2);
  ui.connectivity(false);
  await tick();
  assert.equal(stagedStyles(ui).length, 0);
  assert.equal(ui.hasDelay(30_000), false);
  const delayed = ui.hold('/ui.json');
  ui.connectivity(true);
  await delayed.waitForRequest();
  ui.click('logout-button');
  await tick();
  assert.equal(delayed.request.options.signal.aborted, true);
  assert.equal(ui.hasDelay(30_000), false);
  ui.login();
  await tick();
  delayed.respond({ shell: uiConfig.shell, styles: 0, keys: ['ctrl+d'] });
  await tick();
  assert.deepEqual(keypadKeys(ui), original);
  const manual = ui.hold('/ui.json');
  ui.click('refresh-button');
  manual.respond({ shell: uiConfig.shell, styles: 0, keys: ['escape'] });
  await tick();
  assert.deepEqual(keypadKeys(ui), ['escape']);
});

test('a live read handles split UTF-8, heartbeats and batched snapshots until the final ordinary read', async (t) => {
  const ui = await livePage(t);
  const { url, options } = ui.live.request;
  assert.equal(url.search, '');
  assert.equal(options.credentials, 'include');
  assert.equal(options.headers.Accept, 'application/x-ndjson');
  assert.equal(options.headers['X-Conversation-Key'], 'thread-a');
  assert.equal(ui.hasDelay(3000), false);
  assert.equal(ui.$('output-refresh').disabled, false);
  const { send, close } = ui.start();
  const frame = new TextEncoder().encode(liveFrame('检查 **中文🙂**'));
  const split = frame.indexOf(0xf0) + 1;
  send(frame.slice(0, split));
  await tick();
  assert.match(ui.messages.textContent, /原有消息/);
  send(frame.slice(split));
  await tick();
  assert.equal(ui.messages.querySelector('strong').textContent, '中文🙂');
  assert.equal(ui.$('conversation-progress').hidden, false);
  ui.streams.at(-1).emit('pane_output_changed', { context: { pane_id: 'pane-a' } });
  ui.fire(280);
  ui.fire(420);
  await tick();
  assert.equal(ui.signal.aborted, false);
  assert.equal(ui.requests.filter(({ path }) => path === codexPath).length, 1);
  send(`\n${liveFrame('中间')}\r\n${liveFrame('新的结果')}\n`);
  await tick();
  assert.match(ui.messages.textContent, /新的结果/);
  assert.doesNotMatch(ui.messages.textContent, /中间|中文|原有/);
  assert.doesNotMatch(JSON.stringify(ui.window.localStorage), /新的结果|thread-a/);
  const final = ui.hold(codexPath);
  close();
  await final.waitForRequest();
  final.respond(codexOutput('最终回复', 'idle'));
  await tick();
  assert.match(ui.messages.textContent, /最终回复/);
  assert.equal(ui.$('conversation-progress').hidden, true);
  assert.equal(ui.hasDelay(10000), true);
});

test('a short stream ending immediately cannot cause a reconnect loop while the turn stays active', async (t) => {
  const ui = await livePage(t);
  const { send, close } = ui.start();
  const next = ui.hold(codexPath);
  send(liveFrame('继续生成'));
  close();
  await next.waitForRequest();
  next.respond({ ...codexOutput('仍在运行'), live: true });
  await tick();
  assert.equal(ui.requests.filter(({ path }) => path === livePath).length, 1);
  assert.equal(ui.hasDelay(3000), true);
});

for (const [name, fail] of [
  ['no stream', (ui) => ui.live.respond({}, 204)],
  ['proxy failure', (ui) => ui.live.respond({}, 502)],
  ['no frames', (ui) => { const stream = ui.start(); stream.send('\n'); stream.close(); }],
  ['headers timeout', (ui) => ui.fire(10000)],
  ['heartbeat timeout', async (ui) => { ui.start().send('\n'); await tick(); ui.fire(10000); }],
  ['malformed line', (ui) => ui.start().send('{bad}\n')],
  ['oversize line', (ui) => ui.start().send('a'.repeat(512 * 1024 + 1))],
  ['wrong pane', (ui) => ui.start().send(liveFrame('无关').replace('pane-a', 'pane-b'))],
]) {
  test(`a live read with ${name} keeps the last snapshot and resumes polling`, async (t) => {
    const ui = await livePage(t);
    await fail(ui);
    await tick();
    assert.equal(ui.signal.aborted, true);
    assert.equal(ui.hasDelay(10000), false);
    assert.equal(ui.hasDelay(3000), true);
    assert.match(ui.messages.textContent, /原有消息/);
    assert.equal(ui.requests.filter(({ path }) => path === codexPath).length, 1);
    const retry = ui.hold(codexPath);
    ui.fire(3000);
    retry.respond(codexOutput('继续轮询'));
    await tick();
    assert.match(ui.messages.textContent, /继续轮询/);
  });
}

for (const [name, stop] of [
  ['pausing', (ui) => ui.click('output-follow')],
  ['clearing', (ui) => ui.click('clear-output')],
  ['manual refresh', (ui) => ui.click('output-refresh')],
  ['the keypad', (ui) => ui.click('input-tools-toggle')],
  ['another pane', (ui) => ui.selectPane('pane-b')],
  ['going offline', (ui) => ui.connectivity(false)],
  ['the background', (ui) => {
    Object.defineProperty(ui.window.document, 'hidden', { value: true });
    ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange'));
  }],
  ['page exit', (ui) => ui.window.dispatchEvent(new ui.window.Event('pagehide'))],
  ['logout', (ui) => ui.click('logout-button')],
]) {
  test(`${name} cancels live output and rejects queued frames`, async (t) => {
    const ui = await livePage(t);
    const { send } = ui.start();
    send(liveFrame('当前进度'));
    await tick();
    assert.match(ui.messages.textContent, /当前进度/);
    send(liveFrame('过期进度'));
    stop(ui);
    await tick();
    assert.equal(ui.signal.aborted, true);
    assert.doesNotMatch(ui.messages.textContent, /过期进度/);
  });
}

test('an expired live session clears the page, but a late failure from a previous thread is ignored', async (t) => {
  const ui = await livePage(t);
  const next = ui.hold(codexPath);
  const current = ui.hold(livePath);
  ui.setState(codexState('thread-b'));
  ui.click('refresh-button');
  await next.waitForRequest();
  assert.equal(ui.signal.aborted, true);
  next.respond({ ...codexOutput('第二个对话'), live: true });
  await current.waitForRequest();
  assert.equal(current.request.options.headers['X-Conversation-Key'], 'thread-b');
  ui.live.respond({}, 401);
  await tick();
  assert.match(ui.messages.textContent, /第二个对话/);
  current.respond({}, 401);
  await tick();
  assert.equal(ui.messages.textContent, '');
  assert.equal(ui.$('login-screen').hidden, false);
  assert.equal(ui.hasDelay(3000), false);
});

test('a 409 on opening the live stream clears stale messages and rechecks the reply target', async (t) => {
  const ui = await livePage(t);
  const stateRead = ui.hold('/api/state');
  ui.live.respond({ error: { code: 'conversation_changed' } }, 409);
  await stateRead.waitForRequest();
  assert.equal(ui.messages.textContent, '');
  assert.equal(ui.$('reply-button').disabled, true);
  const next = ui.hold(codexPath);
  stateRead.respond(codexState('thread-b'));
  await next.waitForRequest();
  assert.equal(next.request.options.headers['X-Conversation-Key'], 'thread-b');
  next.respond(codexOutput('新内容'));
  await tick();
  assert.match(ui.messages.textContent, /新内容/);
});

test('Markdown touch actions track available width after rendering, rotation and font changes', async (t) => {
  let resize;
  const ui = await codexPage(t, { beforeBoot(window) {
    window.ResizeObserver = class {
      constructor(callback) { resize = callback; }
      observe() {}
    };
    window.document.fonts = new window.EventTarget();
  } });
  const next = ui.hold(codexPath);
  ui.fire(3000);
  next.respond(codexOutput('|键|值|\n|-|-|\n|A|1|\n\n```js\nconst value = 1;\n```'));
  await tick();
  const regions = [...ui.$('conversation-messages').querySelectorAll('.md-scroll')];
  const fits = () => regions.map((region) => region.classList.contains('md-fits'));
  assert.deepEqual(fits(), [true, true]);
  let width = 320;
  let codeWidth = 420;
  Object.defineProperty(ui.$('output-scroll'), 'clientWidth', { get: () => width });
  for (const region of regions) {
    Object.defineProperties(region, {
      clientWidth: { get: () => width },
      scrollWidth: { get: () => Math.max(width, region.matches('pre') ? codeWidth : 220) },
    });
  }
  resize();
  assert.deepEqual(fits(), [true, false]);
  width = 640;
  resize();
  assert.deepEqual(fits(), [true, true]);
  codeWidth = 660;
  ui.window.document.fonts.dispatchEvent(new ui.window.Event('loadingdone'));
  assert.deepEqual(fits(), [true, false]);
});

test('the progress indicator is visible before a new code block is measured for swipes', async (t) => {
  const ui = await codexPage(t);
  const progress = ui.$('conversation-progress');
  const idle = ui.hold(codexPath);
  ui.fire(3000);
  idle.respond(codexOutput('空闲', 'idle'));
  await tick();
  assert.equal(progress.hidden, true);
  // A non-overlay scrollbar can take up some width when progress reappears.
  Object.defineProperties(ui.window.HTMLPreElement.prototype, {
    clientWidth: { get: () => progress.hidden ? 352 : 342 },
    scrollWidth: { get: () => 347 },
  });
  const active = ui.hold(codexPath);
  ui.fire(10000);
  active.respond(codexOutput('```sh\necho "重新运行"\n```'));
  await tick();
  assert.equal(progress.hidden, false);
  assert.equal(ui.$('conversation-messages').querySelector('pre').classList.contains('md-fits'), false);
});

test('copying a highlighted block and copying the full Markdown transcript are independent', async (t) => {
  const copied = [];
  const ui = await codexPage(t, { beforeBoot(window) {
    window.navigator.clipboard = { writeText: async (text) => { copied.push(text); } };
  } });
  const js = 'const html = "<em>标签</em>";\n\n  render(html);';
  const shell = 'echo "你好"';
  const markdown = ['## 使用方式', '', '```js', js, '```', '', '```sh', shell, '```', '```', '```'].join('\n');
  const next = ui.hold(codexPath);
  ui.fire(3000);
  next.respond(codexOutput(markdown));
  await tick();
  const messages = ui.$('conversation-messages');
  const buttons = messages.querySelectorAll('button[aria-label="复制代码"]');
  assert.equal(buttons.length, 2, 'empty code blocks do not offer a copy action');
  assert.equal(messages.querySelector('pre .tok-keyword').textContent, 'const');
  ui.type('input-text', '未发送草稿');
  buttons[0].click();
  await tick();
  assert.equal(ui.$('output-status-announcer').textContent, '代码已复制');
  buttons[1].click();
  await tick();
  ui.click('copy-output');
  await tick();
  assert.deepEqual(copied, [js, shell, `你\n先检查\n\nCodex\n${markdown}\n（消息已截断）`]);
  assert.equal(ui.$('input-text').value, '未发送草稿');
  assert.doesNotMatch(JSON.stringify(ui.window.localStorage), /使用方式|标签|未发送草稿/);
});

test('the legacy copy path works on HTTP and discards a pending copy when its code is replaced', async (t) => {
  const copied = [];
  const ui = await codexPage(t, { beforeBoot(window) {
    window.document.execCommand = (command) => {
      assert.equal(command, 'copy');
      copied.push(window.document.querySelector('body > textarea').value);
      return true;
    };
  } });
  const codeButton = () => ui.$('conversation-messages').querySelector('.md-code-bar button');
  const next = ui.hold(codexPath);
  ui.fire(3000);
  next.respond(codexOutput('```sh\n  echo "测试"\n```'));
  await tick();
  const old = codeButton();
  old.click();
  await tick();
  assert.deepEqual(copied, ['  echo "测试"']);
  assert.equal(ui.window.document.querySelector('body > textarea'), null);
  let deny;
  let attempts = 0;
  ui.window.navigator.clipboard = { writeText: () => new Promise((resolve, reject) => {
    attempts++;
    deny = reject;
  }) };
  old.click();
  const replacement = ui.hold(codexPath);
  ui.fire(3000);
  replacement.respond(codexOutput('```sh\necho "替换"\n```'));
  await tick();
  assert.notEqual(codeButton(), old);
  deny(new Error('denied'));
  await tick();
  old.click();
  assert.equal(attempts, 1, 'a detached code block must not request clipboard access');
  assert.deepEqual(copied, ['  echo "测试"']);
  const current = codeButton();
  ui.selectPane('pane-b');
  await tick();
  current.click();
  assert.equal(attempts, 1);
});

test('a clipped command is labelled beside its language and remains in the raw transcript only for copying', async (t) => {
  const copied = [];
  const ui = await codexPage(t, { beforeBoot(window) {
    window.navigator.clipboard = { writeText: async (text) => { copied.push(text); } };
  } });
  const markdown = ['```sh', 'echo "完成"', '```', '', '[app.js](/project/app.js:23)', '', '```sh', 'echo "测试命令'].join('\n');
  const output = ui.hold(codexPath);
  ui.fire(3000);
  output.respond(codexOutput(markdown));
  await tick();
  const messages = ui.$('conversation-messages');
  const [complete, partial] = messages.querySelectorAll('.md-code');
  assert.equal(partial.querySelector('button'), null);
  assert.match(partial.querySelector('.md-code-bar').textContent, /代码已截断/);
  assert.equal(partial.querySelector('code').textContent, 'echo "测试命令');
  assert.equal(messages.querySelector('small').textContent, '消息已截断');
  complete.querySelector('button').click();
  await tick();
  ui.click('copy-output');
  await tick();
  assert.deepEqual(copied, ['echo "完成"', `你\n先检查\n\nCodex\n${markdown}\n（消息已截断）`]);
});

test('a pending code copy stops quietly when the entire message container is removed', async (t) => {
  let finish;
  let fallback = false;
  const ui = await codexPage(t, { beforeBoot(window) {
    window.navigator.clipboard = { writeText: () => new Promise((resolve) => { finish = resolve; }) };
    window.document.execCommand = () => { fallback = true; };
  } });
  const output = ui.hold(codexPath);
  ui.fire(3000);
  output.respond(codexOutput('```sh\necho "测试"\n```'));
  await tick();
  const messages = ui.$('conversation-messages');
  messages.querySelector('.md-code button').click();
  messages.remove();
  finish();
  await tick();
  assert.equal(fallback, false);
  assert.notEqual(ui.$('output-status-announcer').textContent, '代码已复制');
});

test('raw mode survives reload, isolates late auto responses and accepts a terminal fallback in auto mode', async (t) => {
  const ui = await codexPage(t);
  ui.type('input-text', '草稿');
  const late = ui.hold(codexPath);
  ui.fire(3000);
  const choose = (mode) => {
    ui.click('output-tools-toggle');
    ui.window.document.querySelector(`[data-output-view="${mode}"]`).click();
    assert.equal(ui.$('options-panel').open, false);
  };
  choose('terminal');
  await tick();
  assert.equal(ui.window.localStorage.getItem(outputViewKey), 'terminal');
  assert.equal(late.request.options.signal.aborted, true);
  late.respond(codexOutput('旧消息'));
  await tick();
  assert.equal(ui.$('conversation-messages').textContent, '');
  assert.equal(ui.$('output-console').textContent, 'Output for Pane A');
  const saved = timedPage(t, { initialState: codexState(), beforeBoot(window) {
    window.localStorage.setItem(outputViewKey, 'terminal');
  } });
  await tick();
  const raw = saved.requests.find(({ path }) => path === codexPath);
  assert.equal(raw.url.searchParams.has('view'), false);
  assert.equal(raw.options.headers['X-Conversation-Key'], 'thread-a');
  const fallback = ui.hold(codexPath);
  choose('auto');
  assert.equal(fallback.request.url.searchParams.get('view'), 'auto');
  fallback.respond({ output: '\x1b[32m请确认\x1b[0m' });
  await tick();
  assert.match(ui.$('output-status').textContent, /终端（消息暂不可用）/);
  assert.equal(ui.$('output-console').textContent, '请确认');
  assert.equal(ui.$('conversation-messages').hidden, true);
  assert.equal(ui.$('input-text').value, '草稿');
});

test('the keypad waits for the actual terminal, preserves the draft, and restores auto when closed', async (t) => {
  const ui = await codexPage(t);
  const enter = ui.$('terminal-keys').querySelector('[data-input-key="enter"]');
  ui.type('input-text', '不要附带');
  const raw = ui.hold(codexPath);
  ui.click('input-tools-toggle');
  assert.equal(raw.request.url.searchParams.has('view'), false);
  assert.equal(enter.disabled, true);
  assert.equal(ui.$('input-text-button').disabled, true);
  enter.dispatchEvent(new ui.window.Event('click', { bubbles: true }));
  raw.respond({}, 503);
  await tick();
  assert.equal(enter.disabled, true);
  assert.equal(ui.$('conversation-messages').textContent, '');
  assert.ok(!ui.requests.some(({ path }) => path.includes('/control/')));
  ui.click('output-refresh');
  await tick();
  assert.equal(enter.disabled, false);
  assert.match(ui.$('output-status').textContent, /终端（按键操作）/);
  enter.click();
  await tick();
  const control = ui.requests.find(({ path }) => path === '/api/control/input');
  assert.deepEqual(JSON.parse(control.options.body), { pane_id: 'pane-a', conversation_key: 'thread-a', keys: ['enter'], text: '' });
  const resumed = ui.hold(codexPath);
  ui.click('input-tools-toggle');
  assert.equal(resumed.request.url.searchParams.get('view'), 'auto');
  resumed.respond(codexOutput());
  await tick();
  assert.equal(ui.$('conversation-messages').hidden, false);
  assert.equal(ui.$('input-text').value, '不要附带');
  assert.equal(ui.window.localStorage.getItem(outputViewKey), null);
});

test('opening keys after clearing a preview reads the terminal once without silently resuming polling', async (t) => {
  const ui = await codexPage(t);
  ui.click('output-tools-toggle');
  ui.click('clear-output');
  const raw = ui.hold(codexPath);
  ui.click('input-tools-toggle');
  assert.equal(raw.request.url.searchParams.has('view'), false);
  assert.equal(ui.$('terminal-keys').querySelector('[data-input-key="enter"]').disabled, true);
  raw.respond({ text: '确认操作' });
  await tick();
  ui.click('output-tools-toggle');
  await tick();
  assert.equal(ui.$('output-console').textContent, '确认操作');
  assert.equal(ui.$('output-jump-latest').hidden, false);
  assert.equal(ui.hasDelay(3000), false);
  assert.equal(ui.requests.filter(({ path }) => path === codexPath).length, 2);
});

for (const key of ['thread-a', null]) {
  test(`a ${key ? 'marked' : 'plain'} Codex terminal cannot accept keys on stale output during reconnect or retry`, async (t) => {
    const ui = timedPage(t, { initialState: codexState(key) });
    await tick();
    ui.click('input-tools-toggle');
    const enter = ui.$('terminal-keys').querySelector('[data-input-key="enter"]');
    assert.equal(enter.disabled, false);
    ui.connectivity(false);
    const reconnect = ui.hold(codexPath);
    ui.connectivity(true);
    await reconnect.waitForRequest();
    assert.equal(ui.$('output-console').textContent, 'Output for Pane A');
    assert.equal(enter.disabled, true);
    reconnect.respond({}, 503);
    await tick();
    assert.equal(enter.disabled, true);
    const fresh = ui.hold(codexPath);
    ui.click('output-refresh');
    assert.equal(enter.disabled, true);
    enter.dispatchEvent(new ui.window.Event('click', { bubbles: true }));
    assert.equal(ui.requests.some(({ path }) => path.includes('/control/')), false);
    fresh.respond({ text: '新终端' });
    await tick();
    assert.equal(ui.$('output-console').textContent, '新终端');
    assert.equal(enter.disabled, false);
  });
}

test('blocked status wins over an in-flight transcript and silent unblocking resumes native reads', async (t) => {
  let now = Date.now();
  const ui = await codexPage(t, { beforeBoot(window) { window.Date.now = () => now; } });
  const late = ui.hold(codexPath);
  ui.fire(3000);
  ui.setState(codexState('thread-a', 'blocked'));
  const terminal = ui.hold(codexPath);
  ui.click('refresh-button');
  await terminal.waitForRequest();
  assert.equal(terminal.request.url.searchParams.has('view'), false);
  assert.equal(late.request.options.signal.aborted, true);
  terminal.respond({ text: '请按回车' });
  late.respond(codexOutput('不该覆盖选项'));
  await tick();
  assert.equal(ui.$('output-console').textContent, '请按回车');
  assert.match(ui.$('output-status').textContent, /终端（等待交互）/);
  assert.equal(ui.$('conversation-messages').hidden, true);
  assert.equal(ui.$('attention-note').hidden, false);
  now += 16_000;
  ui.setState(codexState());
  ui.fire(3000);
  await tick();
  const resumed = ui.hold(codexPath);
  ui.fire(280);
  await resumed.waitForRequest();
  assert.equal(resumed.request.url.searchParams.get('view'), 'auto');
  resumed.respond(codexOutput('已继续'));
  await tick();
  assert.match(ui.$('conversation-messages').textContent, /已继续/);
  assert.equal(ui.$('attention-note').hidden, true);
});

test('a different Codex thread in the same pane isolates drafts, late replies and clipboard fallback', async (t) => {
  let deny;
  let copied = false;
  const ui = await codexPage(t, { beforeBoot(window) {
    window.navigator.clipboard = { writeText: () => new Promise((resolve, reject) => { deny = reject; }) };
    window.document.execCommand = () => { copied = true; return true; };
  } });
  ui.type('input-text', '给原对话');
  ui.click('copy-output');
  const late = ui.hold(codexPath);
  ui.fire(3000);
  ui.click('new-task-toggle');
  ui.type('prompt-text', '留在原对话的新任务');
  const next = ui.hold(codexPath);
  ui.setState(codexState('thread-b'));
  ui.click('refresh-button');
  await next.waitForRequest();
  assert.equal(next.request.options.headers['X-Conversation-Key'], 'thread-b');
  assert.equal(ui.$('new-task').open, false);
  assert.equal(ui.$('prompt-text').value, '');
  assert.equal(ui.$('input-text').value, '');
  assert.equal(ui.$('draft-notice').hidden, true);
  assert.equal(ui.$('copy-output').disabled, true);
  assert.equal(ui.$('conversation-messages').textContent, '');
  ui.type('input-text', '给新对话');
  next.respond(codexOutput('新回复'));
  await tick();
  late.respond(codexOutput('旧回复'));
  deny(new Error('denied'));
  await tick();
  assert.equal(copied, false);
  assert.match(ui.$('conversation-messages').textContent, /新回复/);
  assert.doesNotMatch(ui.$('conversation-messages').textContent, /旧回复/);
  ui.setState(codexState());
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.$('input-text').value, '给原对话');
  assert.equal(ui.$('prompt-text').value, '留在原对话的新任务');
  assert.doesNotMatch(JSON.stringify(ui.window.localStorage), /thread-|给原对话|给新对话/);
});

for (const field of ['input', 'prompt']) {
  test(`a stale ${field} reports the failed send and waits for a new conversation before accepting input`, async (t) => {
    const ui = await codexPage(t);
    if (field === 'prompt') ui.click('new-task-toggle');
    ui.type(`${field}-text`, '仅发到 A');
    const send = ui.hold(`/api/control/${field}`);
    const snapshot = ui.hold('/api/state');
    ui.submit(`${field}-form`);
    assert.equal(JSON.parse(send.request.options.body).conversation_key, 'thread-a');
    send.respond({ error: { code: 'conversation_changed' } }, 409);
    await snapshot.waitForRequest();
    assert.equal(ui.$('conversation-messages').textContent, '');
    assert.equal(ui.$('copy-output').disabled, true);
    assert.equal(ui.$('new-task').open, false);
    assert.equal(ui.$('reply-button').disabled, true);
    assert.equal(ui.$('prompt-button').disabled, true);
    ui.submit(`${field}-form`);
    snapshot.respond(codexState('thread-b'));
    await tick();
    assert.equal(ui.$('toast').hidden, false);
    assert.equal(ui.$('toast').closest('dialog'), null);
    assert.match(ui.$('toast').textContent, /未发送/);
    assert.equal(ui.$(`${field}-text`).value, '');
    assert.equal(ui.requests.filter(({ path }) => path.includes('/control/')).length, 1);
    ui.setState(codexState());
    ui.click('refresh-button');
    await tick();
    assert.equal(ui.$(`${field}-text`).value, '仅发到 A');
  });
}

test('a conflicting read with an unchanged state blocks sending until a fresh read succeeds', async (t) => {
  const ui = await codexPage(t);
  ui.type('input-text', '先核对');
  const stale = ui.hold(codexPath);
  const snapshot = ui.hold('/api/state');
  ui.fire(3000);
  stale.respond({ error: { code: 'conversation_changed' } }, 409);
  await snapshot.waitForRequest();
  snapshot.respond(codexState());
  await tick();
  assert.equal(ui.$('reply-button').disabled, true);
  assert.equal(ui.$('conversation-messages').textContent, '');
  assert.equal(ui.hasDelay(1500), true);
  ui.submit('input-form');
  assert.equal(ui.requests.some(({ path }) => path.includes('/control/')), false);
  const fresh = ui.hold(codexPath);
  ui.fire(1500);
  fresh.respond(codexOutput('新数据'));
  await tick();
  assert.equal(ui.$('reply-button').disabled, false);
  assert.equal(ui.$('input-text').value, '先核对');
  assert.match(ui.$('conversation-messages').textContent, /新数据/);
});

test('an unmarked Codex pane sends an explicit null guard and only recovers drafts by choice', async (t) => {
  const ui = timedPage(t, { initialState: codexState(null) });
  await tick();
  const output = ui.requests.find(({ path }) => path === codexPath);
  assert.equal(output.options.headers['X-Conversation-Key'], undefined);
  assert.equal(output.url.searchParams.has('view'), false);
  assert.match(ui.$('output-status').textContent, /终端（未识别对话）/);
  ui.type('input-text', '原终端草稿');
  const send = ui.hold('/api/control/input');
  const snapshot = ui.hold('/api/state');
  ui.click('reply-button');
  assert.equal(JSON.parse(send.request.options.body).conversation_key, null);
  send.respond({ error: { code: 'conversation_changed' } }, 409);
  await snapshot.waitForRequest();
  snapshot.respond(codexState());
  await tick();
  assert.equal(ui.$('input-text').value, '');
  assert.equal(ui.$('draft-notice').hidden, false);
  ui.type('input-text', '新草稿');
  ui.click('recover-draft');
  assert.equal(ui.$('input-text').value, '新草稿');
  ui.type('input-text', '');
  ui.click('recover-draft');
  assert.equal(ui.$('input-text').value, '原终端草稿');
  assert.equal(ui.$('draft-notice').hidden, true);
  assert.equal(ui.requests.filter(({ path }) => path.includes('/control/')).length, 1);
});

test('cached drafts require confirmation when an identified thread appears and never move to another pane', async (t) => {
  const cached = codexState();
  delete cached.panes[0].conversation_key;
  const ui = timedPage(t, {
    initialOnline: false, initialState: codexState(), sessionMarker: true,
    cacheRecord: { saved_at: new Date().toISOString(), data: cached },
  });
  await tick();
  ui.type('input-text', '离线回复');
  ui.type('prompt-text', '离线新任务');
  ui.connectivity(true);
  await tick();
  assert.equal(ui.$('input-text').value, '');
  assert.equal(ui.$('prompt-text').value, '');
  assert.equal(ui.$('reply-button').disabled, true);
  assert.equal(ui.$('draft-notice').hidden, false);
  ui.selectPane('pane-b');
  assert.equal(ui.$('draft-notice').hidden, true);
  ui.selectPane('pane-a');
  let preview;
  ui.window.confirm = (message) => { preview = message; return false; };
  ui.click('recover-draft');
  assert.match(preview, /Pane A/);
  assert.match(preview, /离线回复/);
  assert.match(preview, /离线新任务/);
  assert.equal(ui.$('input-text').value, '');
  ui.window.confirm = () => true;
  ui.click('recover-draft');
  assert.equal(ui.$('input-text').value, '离线回复');
  assert.equal(ui.$('prompt-text').value, '离线新任务');
  assert.equal(ui.$('draft-notice').hidden, true);
  assert.equal(ui.requests.some(({ options }) => options.method === 'POST'), false);
  assert.doesNotMatch(JSON.stringify(ui.window.localStorage), /离线回复|离线新任务|thread-a/);
});

test('a cached Codex draft stays out of a replacement shell with the same pane ID', async (t) => {
  const cached = state();
  cached.panes[0].agent = 'codex';
  const ui = timedPage(t, {
    initialOnline: false, initialState: state(), sessionMarker: true,
    cacheRecord: { saved_at: new Date().toISOString(), data: cached },
  });
  await tick();
  ui.type('input-text', '离线时写给 Codex');
  ui.connectivity(true);
  await tick();
  assert.equal(ui.$('input-text').value, '');
  assert.equal(ui.$('reply-button').disabled, true);
  assert.equal(ui.$('draft-notice').hidden, false);
  ui.submit('input-form');
  assert.equal(ui.requests.some(({ path }) => path.includes('/control/')), false);
  ui.click('logout-button');
  await tick();
  assert.equal(ui.$('draft-notice').hidden, true);
  ui.login();
  await tick();
  assert.equal(ui.$('draft-notice').hidden, true);
});

test('output follows a running task without events, preserves text during slow reads and backs off on failure', async (t) => {
  const ui = timedPage(t);
  await tick();
  assert.equal(ui.hasDelay(3000), true);
  const output = ui.$('output-console');
  const first = output.firstChild;
  const status = ui.$('output-status');
  const slow = ui.hold('/api/panes/pane-a/output');
  ui.fire(3000);
  assert.ok(slow.request);
  assert.equal(output.firstChild, first);
  assert.equal(ui.hasDelay(3000), false);
  slow.respond({}, 503);
  await tick();
  assert.match(status.textContent, /更新失败/);
  assert.equal(output.firstChild, first);
  const retry = ui.hold('/api/panes/pane-a/output');
  ui.fire(15000);
  retry.respond({ text: '新的进度' });
  await tick();
  assert.equal(output.textContent, '新的进度');
  assert.match(status.textContent, /更新于/);
  assert.equal(JSON.stringify(ui.cache()).includes('新的进度'), false);
  ui.selectPane('pane-b');
  await tick();
  assert.equal(ui.hasDelay(3000), false);
  assert.equal(ui.hasDelay(10000), true);
  ui.click('output-tools-toggle');
  ui.click('output-follow');
  assert.equal(ui.hasDelay(10000), false);
});

test('scroll, pause, clear and backgrounding suspend output until the user resumes', async (t) => {
  const ui = timedPage(t);
  await tick();
  const follow = ui.$('output-follow');
  const scroll = ui.$('output-scroll');
  const output = ui.$('output-console');
  const first = output.textContent;
  const pending = ui.hold('/api/panes/pane-a/output');
  ui.fire(3000);
  Object.defineProperty(scroll, 'scrollHeight', { value: 500 });
  scroll.dispatchEvent(new ui.window.Event('scroll'));
  assert.equal(pending.request.options.signal.aborted, true);
  pending.respond({ text: 'discard me' });
  await tick();
  assert.equal(output.textContent, first);
  assert.equal(follow.textContent, '恢复更新');
  assert.equal(ui.hasDelay(3000), false);
  ui.click('output-jump-latest');
  await tick();
  assert.equal(ui.hasDelay(3000), true);
  ui.click('output-tools-toggle');
  follow.click();
  assert.equal(ui.hasDelay(3000), false);
  ui.click('output-tools-toggle');
  follow.click();
  await tick();
  const { document } = ui.window;
  const visibility = (hidden) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
    document.dispatchEvent(new ui.window.Event('visibilitychange'));
  };
  visibility(true);
  assert.equal(ui.hasDelay(3000), false);
  visibility(false);
  await tick();
  assert.equal(ui.hasDelay(3000), true);
  ui.click('output-tools-toggle');
  ui.click('clear-output');
  const reads = () => ui.requests.filter((req) => req.path.endsWith('/output')).length;
  const count = reads();
  ui.streams.at(-1).emit('pane_agent_status_changed', { context: { pane_id: 'pane-a' } });
  ui.fire(420);
  assert.equal(reads(), count);
  assert.equal(ui.hasDelay(3000), false);
  assert.ok(!output.textContent.includes(first));
});

test('output reconnect waits for state and an expired background read clears the page', async (t) => {
  const ui = timedPage(t);
  await tick();
  ui.connectivity(false);
  assert.equal(ui.hasDelay(3000), false);
  const stateRead = ui.hold('/api/state');
  const outputRead = ui.hold('/api/panes/pane-a/output');
  ui.connectivity(true);
  await tick();
  assert.equal(outputRead.request, undefined);
  stateRead.respond(state());
  await tick();
  await tick();
  assert.ok(outputRead.request);
  outputRead.respond({}, 401);
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.hasDelay(15000), false);
});

test('terminal keys leave drafts untouched and a reply refreshes the same output panel', async (t) => {
  const ui = timedPage(t);
  await tick();
  ui.type('input-text', '继续');
  ui.click('input-tools-toggle');
  ui.window.document.querySelector('[data-input-key="up"]').click();
  await tick();
  const body = () => JSON.parse(ui.requests.filter((req) => req.path === '/api/control/input').at(-1).options.body);
  assert.deepEqual(body(), { pane_id: 'pane-a', text: '', keys: ['up'] });
  assert.equal(ui.$('input-text').value, '继续');
  ui.click('reply-button');
  await tick();
  assert.deepEqual(body(), { pane_id: 'pane-a', text: '继续', keys: ['enter'] });
  assert.equal(ui.$('input-text').value, '');
  const next = ui.hold('/api/panes/pane-a/output');
  ui.fire(420);
  next.respond({ text: '已继续' });
  await tick();
  assert.equal(ui.$('output-console').textContent, '已继续');
  assert.equal(ui.$('output-console').hidden, false);
});

for (const field of ['input', 'prompt']) {
  test(`${field} drafts stay with their pane across navigation and delayed submissions`, async (t) => {
    const ui = page(t);
    await tick();
    const editor = ui.$(`${field}-text`);
    editor.value = '草稿 A';
    ui.selectPane('pane-b');
    assert.equal(editor.value, '');
    editor.value = '草稿 B';
    ui.selectPane('pane-a');
    assert.equal(editor.value, '草稿 A');
    const pending = ui.hold(`/api/control/${field}`);
    ui.submit(`${field}-form`);
    editor.value = '下一条指令';
    ui.selectPane('pane-b');
    pending.respond({ ok: true });
    await tick();
    assert.equal(editor.value, '草稿 B');
    ui.selectPane('pane-a');
    assert.equal(editor.value, '下一条指令');
    assert.ok(!JSON.stringify(ui.window.localStorage).includes('草稿'));
    ui.click('logout-button');
    await tick();
    ui.login();
    await tick();
    ui.selectPane('pane-b');
    assert.equal(editor.value, '');
  });
}

test('a closed selected task cannot silently redirect a draft to the next task', async (t) => {
  const ui = page(t);
  await tick();
  ui.$('input-text').value = '只给 A';
  ui.setState({ ...state(), focused_pane_id: 'pane-b', panes: state().panes.slice(1) });
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.selectedPane(), undefined);
  assert.equal(ui.$('empty-title').textContent, '任务已不可用');
  assert.equal(ui.$('input-text').value, '只给 A');
  assert.equal(ui.$('input-text').disabled, true);
  assert.equal(ui.$('output-console').textContent, '');
  assert.equal(ui.$('input-text-button').disabled, true);
  ui.submit('input-form');
  assert.ok(!ui.requests.some((req) => req.path === '/api/control/input'));
  ui.selectPane('pane-b');
  assert.equal(ui.$('input-text').value, '');
});

for (const field of ['input', 'prompt']) {
  test(`a missing ${field} target blocks further sends while its existence is rechecked`, async (t) => {
    const ui = page(t);
    await tick();
    if (field === 'prompt') ui.click('new-task-toggle');
    ui.type(`${field}-text`, '只给 A');
    const pending = ui.hold(`/api/control/${field}`);
    const snapshot = ui.hold('/api/state');
    ui.submit(`${field}-form`);
    pending.respond({ error: { code: 'pane_not_found' } }, field === 'input' ? 404 : 409);
    await snapshot.waitForRequest();
    assert.equal(ui.$('reply-button').disabled, true);
    assert.equal(ui.$('prompt-button').disabled, true);
    ui.submit(`${field}-form`);
    snapshot.respond({ ...state(), panes: state().panes.slice(1) });
    await tick();
    assert.equal(ui.selectedPane(), undefined);
    assert.equal(ui.$(`${field}-text`).value, '只给 A');
    assert.equal(ui.$(`${field}-text`).disabled, true);
    if (field === 'prompt') assert.match(ui.$('prompt-status').textContent, /已关闭/);
    assert.equal(ui.requests.filter((req) => req.path.startsWith('/api/control/')).length, 1);
  });
}

test('a failed send from the previous task cannot take the current task offline', async (t) => {
  const ui = page(t);
  await tick();
  ui.type('input-text', '给 A');
  const previous = ui.hold('/api/control/input');
  ui.click('reply-button');
  ui.selectPane('pane-b');
  ui.type('input-text', '给 B');
  previous.respond({}, 404);
  await tick();
  assert.equal(ui.$('reply-button').disabled, false);
  assert.equal(ui.$('input-error').textContent, '');
  assert.equal(ui.$('input-text').value, '给 B');
  assert.match(ui.$('toast').textContent, /Pane A/);
  assert.equal(ui.requests.filter((req) => req.path === '/api/state').length, 1);
});

test('offline startup restores marked cached state without extending its lifetime', async (t) => {
  const cacheRecord = { saved_at: new Date(Date.now() - 60_000).toISOString(), data: state('offline-cache') };
  const ui = page(t, { initialOnline: false, cacheRecord, sessionMarker: true });
  await tick();
  assert.equal(ui.$('app-shell').hidden, false);
  assert.equal(ui.$('connection-label').textContent, '离线');
  assert.equal(ui.$('prompt-button').disabled, true);
  assert.equal(ui.selectedPane(), 'pane-a');
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem(CACHE_KEY)), cacheRecord);
  assert.equal(ui.requests.some((request) => request.path === '/api/state'), false);
  assert.equal(ui.streams.length, 0);
  ui.setState(state('after-offline-start'));
  ui.connectivity(true);
  await tick();
  assert.equal(ui.cache()?.version, 'after-offline-start');
  assert.equal(ui.$('prompt-button').disabled, false);
});

test('offline startup does not expose a cached snapshot without a session marker', async (t) => {
  const ui = page(t, { initialOnline: false, cacheRecord: { saved_at: new Date().toISOString(), data: state('unmarked-cache') } });
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.$('login-screen').hidden, false);
  assert.equal(ui.streams.length, 0);
});

test('a current startup 401 clears the cached snapshot and session marker', async (t) => {
  const ui = page(t, { signedIn: false, cacheRecord: { saved_at: new Date().toISOString(), data: state('expired-cache') }, sessionMarker: true });
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.window.localStorage.getItem(SESSION_KEY), null);
  assert.equal(ui.streams.length, 0);
});

test('a temporary startup failure preserves the cache, then retries and starts the live session', async (t) => {
  const cacheRecord = { saved_at: new Date(Date.now() - 60_000).toISOString(), data: state('fallback-cache') };
  const ui = timedPage(t, { bootPending: true, cacheRecord, sessionMarker: true, ownerSession: true });
  ui.boot.respond({}, 503);
  await tick();
  assert.equal(ui.$('app-shell').hidden, false);
  assert.equal(ui.$('connection-label').textContent, '离线');
  assert.equal(ui.$('prompt-button').disabled, true);
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem(CACHE_KEY)), cacheRecord);
  assert.equal(ui.streams.length, 0);
  assert.equal(ui.$('diagnostics-details').hidden, true);
  ui.fire(5000);
  await tick();
  assert.equal(ui.cache().version, 'initial');
  assert.equal(ui.$('prompt-button').disabled, false);
  assert.equal(ui.$('diagnostics-details').hidden, false);
  assert.equal(ui.$('output-console').textContent, 'Output for Pane A');
  assert.equal(ui.streams.length, 1);
  assert.equal(ui.hasDelay(5000), false);
});

for (const source of ['drawer', 'notification']) {
  test(`a cached ${source} selection becomes the remembered task after a live snapshot`, async (t) => {
    const ui = page(t, {
      initialOnline: false, sessionMarker: true,
      cacheRecord: { saved_at: new Date().toISOString(), data: state('cached') },
      url: source === 'drawer' ? 'http://localhost/' : 'http://localhost/?view=attention&pane=pane-b',
      beforeBoot(window) { window.localStorage.setItem(LAST_TASK_KEY, 'pane-a'); },
    });
    await tick();
    if (source === 'drawer') ui.selectPane('pane-b');
    assert.equal(ui.selectedPane(), 'pane-b');
    assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-a');
    ui.connectivity(true);
    await tick();
    assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-b');
    assert.equal(ui.$('output-console').textContent, 'Output for Pane B');
  });
}

test('a startup response received after going offline cannot mark cached state connected', async (t) => {
  const cacheRecord = { saved_at: new Date().toISOString(), data: state('before-disconnect') };
  const ui = page(t, { bootPending: true, cacheRecord, sessionMarker: true });
  ui.connectivity(false);
  ui.boot.respond(state('received-offline'));
  await tick();
  assert.equal(ui.$('app-shell').hidden, false);
  assert.equal(ui.$('connection-label').textContent, '离线');
  assert.equal(ui.$('prompt-button').disabled, true);
  assert.equal(ui.cache()?.version, 'before-disconnect');
  assert.equal(ui.streams.length, 0);
});

for (const marked of [true, false]) {
  test(`a network change during startup invalidates the original probe (cache ${marked})`, async (t) => {
    const ui = page(t, { bootPending: true, sessionMarker: marked,
      cacheRecord: { saved_at: new Date().toISOString(), data: state('cached') } });
    const fresh = ui.hold('/api/state');
    ui.connectivity(false);
    assert.equal(ui.boot.request.options.signal.aborted, true);
    assert.equal(ui.$('app-shell').hidden, !marked);
    ui.connectivity(true);
    ui.boot.respond(state('stale'));
    await fresh.waitForRequest();
    assert.equal(ui.$('prompt-button').disabled, true);
    assert.equal(ui.cache().version, 'cached');
    assert.equal(ui.requests.some(({ path }) => path.endsWith('/output')), false);
    fresh.respond(state('fresh'));
    await tick();
    assert.equal(ui.cache().version, 'fresh');
    assert.equal(ui.$('prompt-button').disabled, false);
    assert.equal(ui.streams.length, 1);
  });
}

test('returning to the foreground revalidates the task before accepting input or reading output', async (t) => {
  const ui = page(t);
  await tick();
  ui.type('input-text', '继续');
  const stale = ui.hold('/api/state');
  ui.click('refresh-button');
  const fresh = ui.hold('/api/state');
  const { document } = ui.window;
  for (const hidden of [true, false]) {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
    document.dispatchEvent(new ui.window.Event('visibilitychange'));
  }
  assert.equal(stale.request.options.signal.aborted, true);
  assert.equal(ui.$('reply-button').disabled, true);
  stale.respond(state('stale'));
  await tick();
  assert.equal(ui.cache().version, 'initial');
  assert.equal(ui.requests.filter(({ path }) => path.endsWith('/output')).length, 1);
  fresh.respond({ ...state('fresh'), panes: state().panes.slice(1) });
  await tick();
  assert.equal(ui.$('reply-button').disabled, true);
  assert.equal(ui.$('input-text').value, '继续');
  assert.equal(ui.$('empty-title').textContent, '任务已不可用');
});

test('logout discards late state and SSE events without restoring cleared cache or scheduling reads', async (t) => {
  const ui = page(t);
  await tick();
  const oldStream = ui.streams.at(-1);
  const pending = ui.hold('/api/state');
  ui.click('refresh-button');
  ui.click('refresh-button');
  ui.click('logout-button');
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  const count = ui.requests.filter((r) => r.path === '/api/state').length;
  pending.respond(state('stale'));
  oldStream.emit('ready', { context: { generation: 'old-generation' } });
  oldStream.emit('pane_agent_status_changed', { context: { pane_id: 'pane-a', agent_status: 'done' } });
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.$('connection-label').textContent, '离线');
  assert.equal(ui.window.localStorage.getItem(SESSION_KEY), null);
  assert.equal(ui.requests.filter((r) => r.path === '/api/state').length, count);
  assert.equal(pending.request.options.signal.aborted, true);
});

for (const status of [200, 401]) {
  test(`a late ${status} response from the old session cannot affect a new login`, async (t) => {
    const ui = page(t);
    await tick();
    const pending = ui.hold('/api/state');
    ui.click('refresh-button');
    ui.click('logout-button');
    await tick();
    ui.setState(state('new-session'));
    ui.login();
    await tick();
    assert.equal(ui.cache()?.version, 'new-session', 'login must start its own state request');
    pending.respond(state('old-session'), status);
    await tick();
    assert.equal(ui.$('app-shell').hidden, false);
    assert.equal(ui.cache().version, 'new-session');
    assert.equal(ui.$('connection-label').textContent, '已连接');
    assert.equal(ui.window.localStorage.getItem(SESSION_KEY), '1');
  });
}

test('a pending startup probe cannot undo a login or reopen the shell after logout', async (t) => {
  const ui = page(t, { bootPending: true, signedIn: false });
  ui.setState(state('login-state'));
  ui.login();
  await tick();
  assert.equal(ui.cache()?.version, 'login-state');
  ui.click('logout-button');
  await tick();
  ui.boot.respond(state('startup-state'));
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.streams.every((stream) => stream.readyState === 2), true);
});

test('logout immediately hides state and waits for cookie revocation before enabling login', async (t) => {
  const ui = page(t);
  await tick();
  const logout = ui.hold('/api/auth/logout');
  ui.click('logout-button');
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.$('login-button').disabled, true);
  ui.login();
  assert.equal(ui.requests.some((r) => r.path === '/api/auth/login'), false);
  logout.respond({ ok: true });
  await tick();
  assert.equal(ui.$('login-button').disabled, false);
});

test('logout timeout releases the login form while keeping local state cleared', async (t) => {
  const ui = page(t);
  await tick();
  const setTimeout = ui.window.setTimeout.bind(ui.window);
  t.mock.method(ui.window, 'setTimeout', (callback, delay, ...args) => setTimeout(callback, delay === 10_000 ? 0 : delay, ...args));
  const logout = ui.hold('/api/auth/logout', { honorAbort: true });
  ui.click('logout-button');
  assert.equal(ui.$('login-button').disabled, true);
  await tick();
  assert.equal(logout.request.options.signal.aborted, true);
  assert.equal(ui.$('login-button').disabled, false);
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.window.localStorage.getItem(SESSION_KEY), null);
  ui.login();
  await tick();
  assert.equal(ui.$('app-shell').hidden, false);
});

test('logout during login state loading cannot be reversed by its continuation', async (t) => {
  const ui = page(t, { signedIn: false });
  await tick();
  const pending = ui.hold('/api/state');
  ui.login();
  await tick();
  ui.click('logout-button');
  await tick();
  pending.respond(state('cancelled-login'));
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.cache(), undefined);
  assert.equal(ui.streams.length, 0);
});

test('notification login interrupted by offline state loading restores its target after reconnect', async (t) => {
  const ui = page(t, { signedIn: false, url: 'http://localhost/?view=attention&pane=pane-b' });
  await tick();
  const pending = ui.hold('/api/state');
  ui.login();
  await tick();
  ui.connectivity(false);
  pending.respond(state('discarded-login-state'));
  await tick();
  assert.equal(ui.$('prompt-button').disabled, true);
  ui.connectivity(true);
  await tick();
  assert.equal(ui.$('attention-note').hidden, false);
  assert.equal(ui.selectedPane(), 'pane-b');
  assert.equal(ui.$('prompt-button').disabled, false);
});

test('offline invalidates pending reads and online resynchronizes before enabling control', async (t) => {
  const ui = page(t);
  await tick();
  const pending = ui.hold('/api/state');
  ui.click('refresh-button');
  ui.connectivity(false);
  pending.respond(state('late-online-state'));
  await tick();
  assert.equal(ui.$('connection-label').textContent, '离线');
  assert.equal(ui.$('prompt-button').disabled, true);
  assert.equal(ui.cache().version, 'initial');
  ui.setState(state('reconnected'));
  ui.connectivity(true);
  await tick();
  assert.equal(ui.cache().version, 'reconnected');
  assert.equal(ui.$('prompt-button').disabled, false);
});

test('SSE readiness after reconnect cannot enable controls before the fresh snapshot', async (t) => {
  const ui = page(t);
  await tick();
  ui.connectivity(false);
  const pending = ui.hold('/api/state');
  ui.connectivity(true);
  await tick();
  ui.streams.at(-1).emit('open');
  ui.streams.at(-1).emit('ready', { context: { generation: 'new-server' } });
  assert.equal(ui.$('prompt-button').disabled, true);
  pending.respond(state('fresh-after-ready'));
  await tick();
  assert.equal(ui.$('prompt-button').disabled, false);
});

test('a stalled reconnect times out and retries without submitting the pending draft', async (t) => {
  const ui = timedPage(t);
  await tick();
  ui.type('input-text', '等网络恢复再发');
  ui.connectivity(false);
  const stalled = ui.hold('/api/state', { honorAbort: true });
  ui.connectivity(true);
  await stalled.waitForRequest();
  ui.fire(10000);
  await tick();
  assert.equal(stalled.request.options.signal.aborted, true);
  assert.equal(ui.$('reply-button').disabled, true);
  assert.equal(ui.hasDelay(5000), true);
  ui.fire(5000);
  await tick();
  assert.equal(ui.$('reply-button').disabled, false);
  assert.equal(ui.$('input-text').value, '等网络恢复再发');
  assert.equal(ui.requests.some(({ options }) => options.method === 'POST'), false);
});

for (const event of ['error', 'resync_required']) {
  test(`SSE ${event} supersedes pending reads and keeps replies disabled until resynchronized`, async (t) => {
    const ui = timedPage(t);
    await tick();
    ui.type('input-text', '继续');
    const stale = ui.hold('/api/state');
    ui.click('refresh-button');
    const fresh = ui.hold('/api/state');
    ui.streams.at(-1).emit(event, { context: { reason: 'replay_gap', generation: 'replacement' } });
    assert.equal(stale.request.options.signal.aborted, true);
    assert.equal(ui.$('reply-button').disabled, true);
    stale.respond(state('late'));
    await fresh.waitForRequest();
    if (event === 'resync_required') {
      ui.fire(80);
      assert.equal(ui.streams.at(-1).url, '/api/stream?generation=replacement&reset=1');
    }
    assert.equal(ui.cache().version, 'initial');
    assert.equal(ui.$('reply-button').disabled, true);
    fresh.respond(state('fresh'));
    await tick();
    assert.equal(ui.cache().version, 'fresh');
    assert.equal(ui.$('reply-button').disabled, false);
    assert.equal(ui.$('input-text').value, '继续');
  });
}

test('a missing output rechecks the task and backs off if the state still lists it', async (t) => {
  const ui = timedPage(t);
  await tick();
  ui.type('input-text', '待确认');
  const missing = ui.hold('/api/panes/pane-a/output');
  const snapshot = ui.hold('/api/state');
  ui.fire(3000);
  missing.respond({}, 404);
  await snapshot.waitForRequest();
  assert.equal(ui.$('reply-button').disabled, true);
  snapshot.respond(state());
  await tick();
  assert.equal(ui.hasDelay(15000), true);
  assert.equal(ui.requests.filter((item) => item.path.endsWith('/output')).length, 2);
  ui.fire(15000);
  await tick();
  assert.equal(ui.$('output-error').textContent, '');
  assert.equal(ui.hasDelay(3000), true);
});

test('an expired current login reports an error and permits another attempt', async (t) => {
  const ui = page(t, { signedIn: false });
  await tick();
  const pending = ui.hold('/api/state');
  ui.login();
  await tick();
  pending.respond({}, 401);
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.notEqual(ui.$('login-error').textContent, '');
  assert.equal(ui.$('login-button').disabled, false);
});

for (const request of ['input', 'prompt', 'diagnostics']) {
  test(`an expired ${request} response clears private state even while output is paused`, async (t) => {
    const ui = page(t, { ownerSession: true });
    await tick();
    ui.click('output-tools-toggle');
    ui.click('output-follow');
    assert.equal(ui.$('output-jump-latest').hidden, false);
    ui.type('input-text', '私密草稿');
    const pending = ui.hold(request === 'diagnostics' ? '/api/diagnostics' : `/api/control/${request}`);
    if (request === 'diagnostics') {
      ui.click('output-tools-toggle');
      ui.$('diagnostics-details').open = true;
    } else if (request === 'prompt') {
      ui.click('new-task-toggle');
      ui.type('prompt-text', '私密任务');
      ui.click('prompt-button');
    } else ui.click('reply-button');
    await pending.waitForRequest();
    pending.respond({}, 401);
    await tick();
    assert.equal(ui.$('app-shell').hidden, true);
    assert.equal(ui.window.document.querySelector('dialog[open]'), null);
    assert.match(ui.$('login-error').textContent, /过期/);
    assert.equal(ui.cache(), undefined);
    assert.equal(ui.$('diagnostics-output').textContent, '');
    assert.equal(ui.$('input-text').value, '');
    assert.equal(ui.$('prompt-text').value, '');
    assert.equal(ui.$('output-console').textContent, '');
  });
}

function mockNotifications(window, requestPermission, subscription = null) {
  const registration = Object.assign(new window.EventTarget(), {
    pushManager: { getSubscription: async () => subscription },
  });
  window.navigator.serviceWorker = Object.assign(new window.EventTarget(), {
    getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration),
  });
  window.PushManager = class {};
  window.Notification = { requestPermission };
  window.crypto.subtle = { digest: async () => new Uint8Array(32).buffer };
}

test('a notification permission prompt cannot finish setup in a different login', async (t) => {
  let grant;
  const ui = page(t, { beforeBoot(window) {
    mockNotifications(window, () => new Promise((resolve) => { grant = resolve; }));
  } });
  await tick();
  ui.click('output-tools-toggle');
  ui.click('notification-toggle');
  ui.click('push-button');
  assert.equal(typeof grant, 'function');
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.$('push-button').disabled, true);
  ui.$('push-card').close();
  ui.click('output-tools-toggle');
  ui.click('logout-button');
  await tick();
  ui.login();
  await tick();
  grant('granted');
  await tick();
  assert.equal(ui.requests.some(({ path }) => path.startsWith('/api/push/')), false);
  assert.equal(ui.$('push-button').disabled, false);
  assert.equal(ui.$('push-delivery-status'), null);
  assert.equal(ui.$('toast').hidden, true);
});

test('an expired push status clears the active login and stops polling', async (t) => {
  const ui = timedPage(t, { beforeBoot(window) {
    mockNotifications(window, async () => 'granted', { endpoint: 'https://example.test/fixture' });
  } });
  await tick();
  const pending = ui.hold('/api/push/status');
  ui.click('output-tools-toggle');
  ui.click('notification-toggle');
  await pending.waitForRequest();
  pending.respond({}, 401);
  await tick();
  assert.equal(ui.$('app-shell').hidden, true);
  assert.equal(ui.$('push-delivery-status'), null);
  // The single request's AbortSignal also uses a five-second timer in jsdom.
  ui.fire(5000);
  await tick();
  assert.equal(ui.requests.filter(({ path }) => path === '/api/push/status').length, 1);
  assert.equal(ui.hasDelay(5000), false);
});

test('a failed manual refresh shows feedback without an unhandled rejection and can recover', async (t) => {
  const ui = page(t);
  await tick();
  const pending = ui.hold('/api/state');
  ui.click('refresh-button');
  pending.respond({}, 503);
  await tick();
  assert.equal(ui.$('connection-label').textContent, '离线');
  assert.equal(ui.$('refresh-button').classList.contains('is-spinning'), false);
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.$('connection-label').textContent, '已连接');
});

for (const action of ['prompt', 'input', 'focus']) {
  test(`a late ${action} result cannot change a later session's form or selected pane`, async (t) => {
    const ui = page(t);
    await tick();
    const path = action === 'focus' ? '/api/focus/pane' : `/api/control/${action}`;
    const pending = ui.hold(path);
    if (action === 'focus') ui.window.document.querySelector('[data-focus-pane="pane-b"]').click();
    else {
      ui.$(`${action}-text`).value = 'old task';
      ui.submit(`${action}-form`);
    }
    ui.click('logout-button');
    await tick();
    ui.login();
    await tick();
    ui.$('prompt-text').value = 'new task';
    ui.$('input-text').value = 'new input';
    const count = ui.requests.filter((r) => r.path === '/api/state').length;
    pending.respond({ ok: true });
    await tick();
    assert.equal(ui.$('prompt-text').value, 'new task');
    assert.equal(ui.$('input-text').value, 'new input');
    assert.equal(ui.selectedPane(), 'pane-a');
    assert.equal(ui.requests.filter((r) => r.path === '/api/state').length, count);
  });
}

test('rapid pane changes retain the latest output even when replies arrive in reverse order', async (t) => {
  const ui = page(t);
  await tick();
  const first = ui.hold('/api/panes/pane-a/output');
  const second = ui.hold('/api/panes/pane-b/output');
  ui.click('output-refresh');
  ui.selectPane('pane-b');
  assert.equal(first.request.options.signal.aborted, true);
  second.respond({ text: 'Output B' });
  await tick();
  first.respond({ text: 'Output A' });
  await tick();
  assert.equal(ui.selectedPane(), 'pane-b');
  assert.ok(ui.window.document.body.textContent.includes('Output B'));
  assert.ok(!ui.window.document.body.textContent.includes('Output A'));
});

for (const view of ['output', 'attention']) {
  test(`${view} refresh is enabled again after output succeeds or fails`, async (t) => {
    const ui = page(t, { url: view === 'attention' ? 'http://localhost/?view=attention&pane=pane-a' : 'http://localhost/' });
    await tick();
    const button = 'output-refresh';
    const pending = ui.hold('/api/panes/pane-a/output');
    ui.click(button);
    assert.equal(ui.$(button).disabled, true);
    pending.respond({ text: 'Latest output' });
    await tick();
    assert.equal(ui.$(button).disabled, false);
    const failed = ui.hold('/api/panes/pane-a/output');
    ui.click(button);
    assert.equal(ui.$(button).disabled, true);
    failed.respond({}, 503);
    await tick();
    assert.equal(ui.$(button).disabled, false);
  });
}

for (const action of ['close', 'clear']) {
  test(`${action} discards output already in flight`, async (t) => {
    const ui = page(t);
    await tick();
    const pending = ui.hold('/api/panes/pane-a/output');
    ui.click('output-refresh');
    if (action === 'close') {
      ui.setState({ ...state(), panes: state().panes.slice(1) });
      ui.click('task-toggle');
      ui.click('refresh-button');
      await tick();
    } else {
      ui.click('output-tools-toggle');
      ui.click('clear-output');
    }
    assert.equal(pending.request.options.signal.aborted, true);
    pending.respond({ text: 'Output that was cleared' });
    await tick();
    assert.equal(ui.$('output-console').textContent, '');
    assert.equal(ui.$('copy-output').disabled, true);
    assert.ok(!ui.window.document.body.textContent.includes('Output that was cleared'));
  });
}

test('notification options, keypad and drawer buttons update focus and ARIA state', async (t) => {
  const ui = page(t);
  await tick();
  ui.$('output-tools-toggle').focus();
  ui.click('output-tools-toggle');
  ui.click('notification-toggle');
  await tick();
  assert.equal(ui.$('options-panel').open, false);
  assert.equal(ui.$('push-card').open, true);
  assert.equal(ui.$('notification-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.window.document.activeElement, ui.$('push-card').querySelector('[data-close]'));
  ui.$('push-card').querySelector('[data-close]').click();
  await tick();
  assert.equal(ui.$('notification-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(ui.window.document.activeElement, ui.$('output-tools-toggle'));
  ui.click('input-tools-toggle');
  assert.equal(ui.window.document.activeElement, ui.$('terminal-keys'));
  assert.equal(ui.$('attention-keys').getAttribute('aria-expanded'), 'true');
  ui.window.document.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(ui.$('terminal-keys').hidden, true);
  assert.equal(ui.window.document.activeElement, ui.$('input-tools-toggle'));
  ui.click('pane-context');
  assert.equal(ui.$('task-drawer').open, true);
  assert.equal(ui.$('task-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.$('pane-context').getAttribute('aria-expanded'), 'true');
});

for (const [saved, marked, expected] of [
  ['pane-c', true, 'pane-c'], ['closed', true, 'pane-b'], ['pane-c', false, 'pane-b'],
]) {
  test(`home restores only an available, marked task (saved ${saved}, marked ${marked})`, async (t) => {
    const ui = page(t, { initialState: taskState(), sessionMarker: marked, beforeBoot(window) {
      window.localStorage.setItem(LAST_TASK_KEY, saved);
    } });
    await tick();
    assert.equal(ui.selectedPane(), expected);
    assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), expected);
    assert.deepEqual(ui.requests.filter(({ path }) => path.endsWith('/output')).map(({ path }) => path), [`/api/panes/${expected}/output`]);
    ui.selectPane('pane-a');
    assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-a');
    ui.click('output-tools-toggle');
    ui.click('logout-button');
    assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), null);
  });
}

test('background snapshots preserve the last choice from another tab and keyboard focus in the drawer', async (t) => {
  const snapshot = state();
  snapshot.panes[0].title = 'Notes <notes> & "quotes"';
  const ui = page(t, { initialState: snapshot });
  await tick();
  ui.window.localStorage.setItem(LAST_TASK_KEY, 'pane-b');
  ui.click('task-toggle');
  const card = ui.$('task-list').querySelector('[data-open-pane="pane-a"]');
  assert.equal(card.querySelector('notes'), null);
  card.focus();
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.window.document.activeElement, card);
  assert.equal(ui.selectedPane(), 'pane-a');
  assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-b');
  snapshot.panes[0].agent_status = 'blocked';
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.window.document.activeElement.dataset.openPane, 'pane-a');
  assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-b');
});

test('a notification wins over the last task, while a drawer choice removes only link metadata', async (t) => {
  const ui = page(t, { initialState: taskState(), sessionMarker: true,
    url: 'http://localhost/?view=attention&pane=pane-a&event=updated&agent=Old&status=done&workspace=workspace-b&lang=zh#here',
    beforeBoot(window) { window.localStorage.setItem(LAST_TASK_KEY, 'pane-c'); },
  });
  await tick();
  assert.equal(ui.selectedPane(), 'pane-a');
  assert.equal(ui.$('agent-heading').textContent, 'Codex');
  assert.match(ui.$('attention-detail').textContent, /运行中/);
  assert.doesNotMatch(ui.$('agent-detail').textContent, /已完成|Beta/);
  assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-a');
  ui.type('input-text', '给原任务的回复');
  ui.selectPane('pane-c');
  assert.equal(ui.window.location.search, '?lang=zh');
  assert.equal(ui.window.location.hash, '#here');
  assert.equal(ui.selectedPane(), 'pane-c');
  assert.equal(ui.$('attention-note').hidden, true);
  assert.equal(ui.$('input-text').value, '');
  ui.selectPane('pane-a');
  assert.equal(ui.$('input-text').value, '给原任务的回复');
  assert.equal(ui.requests.some(({ path }) => path.startsWith('/api/focus/')), false);
});

for (const query of ['view=attention', 'view=attention&pane=missing', 'view=output&pane=missing', 'pane=missing', 'pane=bad%00id']) {
  test(`an unavailable target in ${query} never falls back to another task`, async (t) => {
    const ui = page(t, { initialState: taskState(), url: `http://localhost/?${query}`, sessionMarker: true,
      beforeBoot(window) { window.localStorage.setItem(LAST_TASK_KEY, 'pane-a'); },
    });
    await tick();
    assert.equal(ui.$('empty-title').textContent, '任务已不可用');
    assert.equal(ui.selectedPane(), undefined);
    assert.equal(ui.$('new-task-toggle').disabled, true);
    assert.equal(ui.$('input-text').disabled, true);
    assert.equal(ui.$('input-tools-toggle').disabled, true);
    assert.equal(ui.$('reply-button').disabled, true);
    assert.equal(ui.window.localStorage.getItem(LAST_TASK_KEY), 'pane-a');
    ui.submit('input-form');
    ui.submit('prompt-form');
    ui.click('refresh-button');
    await tick();
    assert.equal(ui.requests.some(({ path }) => path.endsWith('/output') || path.startsWith('/api/control/')), false);
    ui.click('empty-switch');
    ui.selectPane('pane-c');
    await tick();
    assert.equal(ui.selectedPane(), 'pane-c');
    assert.equal(ui.$('input-text').disabled, false);
    assert.equal(ui.$('output-console').textContent, 'Output for Claude');
  });
}

test('the first task arriving in an empty session can be opened directly without reloading', async (t) => {
  const ui = page(t, { initialState: { panes: [], workspaces: [] } });
  await tick();
  assert.equal(ui.$('empty-title').textContent, '暂无任务');
  assert.equal(ui.$('input-text').disabled, true);
  assert.equal(ui.$('output-actions').hidden, true);
  ui.click('empty-switch');
  assert.match(ui.$('task-list').textContent, /暂无任务/);
  ui.setState(state());
  ui.click('refresh-button');
  await tick();
  await tick();
  assert.equal(ui.$('task-drawer').open, true);
  assert.equal(ui.selectedPane(), 'pane-a');
  assert.equal(ui.$('output-console').textContent, 'Output for Pane A');
  assert.equal(ui.$('input-text').disabled, false);
});

test('a dismissed warning stays hidden until a new intervention is needed', async (t) => {
  const ui = page(t, { initialState: taskState() });
  await tick();
  ui.click('attention-dismiss');
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.$('attention-note').hidden, true);
  const active = taskState();
  active.panes[2].agent_status = 'working';
  ui.setState(active);
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.$('attention-note').hidden, true);
  ui.setState(taskState());
  ui.click('refresh-button');
  await tick();
  assert.equal(ui.$('attention-note').hidden, false);
});

test('workspace links open computer display without sending focus commands or changing the reply target', async (t) => {
  const ui = page(t, { initialState: taskState(), url: 'http://localhost/?view=focus&workspace=workspace-b' });
  await tick();
  assert.equal(ui.$('focus-view').open, true);
  assert.equal(ui.requests.some(({ path }) => path.includes('/focus/')), false);
  const button = ui.$('workspace-list').querySelector('[data-focus-workspace="workspace-b"]');
  assert.match(button.closest('.focus-item').textContent, /2 个任务/);
  button.click();
  await tick();
  const request = ui.requests.find(({ path }) => path === '/api/focus/workspace');
  assert.deepEqual(JSON.parse(request.options.body), { workspace_id: 'workspace-b' });
  assert.equal(ui.selectedPane(), 'pane-b');
  ui.$('focus-view').close();
  await tick();
  assert.equal(ui.window.location.search, '');
});

test('new tasks and interrupts confirm the full target and leave the reply draft alone', async (t) => {
  const snapshot = taskState();
  const ui = page(t, { initialState: snapshot });
  await tick();
  ui.selectPane('pane-a');
  const confirmations = [];
  let accept = false;
  ui.window.confirm = (message) => { confirmations.push(message); return accept; };
  const posts = () => ui.requests.filter(({ path }) => path.startsWith('/api/control/'));
  ui.type('input-text', '稍后再回');
  ui.click('input-tools-toggle');
  const interrupt = ui.$('terminal-keys').querySelector('[data-input-key="ctrl+c"]');
  interrupt.click();
  assertTargetIdentity(confirmations[0], 'pane-a', snapshot);
  assert.equal(posts().length, 0);
  accept = true;
  interrupt.click();
  await tick();
  assert.deepEqual(JSON.parse(posts()[0].options.body), { pane_id: 'pane-a', text: '', keys: ['ctrl+c'] });
  ui.click('new-task-toggle');
  assert.equal(ui.$('terminal-keys').hidden, true);
  assert.equal(ui.window.document.activeElement, ui.$('prompt-text'));
  ui.type('prompt-text', '执行测试');
  accept = false;
  ui.click('prompt-button');
  assertTargetIdentity(confirmations.at(-1), 'pane-a', snapshot);
  assert.match(confirmations.at(-1), /执行测试/);
  assert.equal(ui.$('prompt-text').value, '执行测试');
  assert.equal(ui.$('new-task').open, true);
  assert.equal(posts().length, 1);
  accept = true;
  ui.click('prompt-button');
  await tick();
  assert.equal(posts().length, 2);
  assert.equal(posts().at(-1).path, '/api/control/prompt');
  assert.deepEqual(JSON.parse(posts().at(-1).options.body), { pane_id: 'pane-a', text: '执行测试' });
  assert.equal(ui.$('new-task').open, false);
  assert.equal(ui.$('prompt-text').value, '');
  assert.equal(ui.$('input-text').value, '稍后再回');
});

test('a delayed prompt failure remains visible after closing and a delayed success leaves a reopened editor open', async (t) => {
  const ui = page(t);
  await tick();
  ui.click('new-task-toggle');
  ui.type('prompt-text', '稍后返回');
  const failed = ui.hold('/api/control/prompt');
  ui.click('prompt-button');
  ui.$('new-task').close();
  failed.respond({}, 503);
  await tick();
  assert.equal(ui.$('toast').hidden, false);
  assert.match(ui.$('toast').textContent, /Pane A.*发送失败/);
  ui.click('new-task-toggle');
  assert.equal(ui.$('prompt-text').value, '稍后返回');
  const success = ui.hold('/api/control/prompt');
  ui.click('prompt-button');
  ui.$('new-task').close();
  ui.click('new-task-toggle');
  success.respond({ ok: true });
  await tick();
  assert.equal(ui.$('new-task').open, true);
  assert.equal(ui.$('prompt-text').value, '');
});

test('an offline snapshot only allows drafting, even when an editor or keypad was open', async (t) => {
  const ui = page(t);
  await tick();
  ui.type('input-text', '保存我的选择');
  ui.click('input-tools-toggle');
  ui.connectivity(false);
  assert.equal(ui.$('input-text').disabled, false);
  for (const key of ui.$('terminal-keys').querySelectorAll('button')) assert.equal(key.disabled, true);
  assert.equal(ui.$('reply-button').disabled, true);
  ui.submit('input-form');
  ui.click('new-task-toggle');
  ui.type('prompt-text', '暂存任务');
  assert.match(ui.$('prompt-status').textContent, /离线/);
  assert.equal(ui.$('prompt-button').disabled, true);
  ui.submit('prompt-form');
  ui.$('new-task').close();
  ui.click('output-tools-toggle');
  ui.click('focus-toggle');
  for (const button of ui.$('focus-view').querySelectorAll('[data-focus-pane], [data-focus-workspace]')) assert.equal(button.disabled, true);
  assert.equal(ui.requests.some(({ options }) => options.method === 'POST'), false);
  ui.connectivity(true);
  await tick();
  assert.equal(ui.$('input-text').value, '保存我的选择');
  assert.equal(ui.$('prompt-text').value, '暂存任务');
  assert.equal(ui.$('prompt-status').textContent, '');
  assert.equal(ui.$('reply-button').disabled, false);
  assert.equal(ui.requests.some(({ options }) => options.method === 'POST'), false);
});

test('long pastes respect each UTF-8 byte limit without splitting an emoji', async (t) => {
  const ui = page(t);
  await tick();
  for (const [field, limit] of [['input', 8192], ['prompt', 32768]]) {
    const id = `${field}-text`;
    const prefix = '测'.repeat(Math.floor((limit - 2) / 3));
    ui.type(id, `${prefix}😀${'续'.repeat(20000)}`);
    const actual = ui.$(id).value;
    assert.equal(actual, Buffer.byteLength(prefix) + 4 <= limit ? `${prefix}😀` : prefix);
    assert.ok(Buffer.byteLength(actual) <= limit);
    assert.equal(ui.$(`${field}-count`).hidden, false);
    assert.match(ui.$(`${field}-error`).textContent, /已截断/);
    ui.selectPane('pane-b');
    assert.equal(ui.$(`${field}-error`).textContent, '');
    ui.selectPane('pane-a');
    assert.match(ui.$(`${field}-error`).textContent, /已截断/);
    ui.type(id, '😀'.repeat(limit / 4 + 1));
    assert.equal(Buffer.byteLength(ui.$(id).value), limit);
    assert.ok(ui.$(id).value.endsWith('😀'));
    ui.type(id, '短消息');
    assert.equal(ui.$(`${field}-error`).textContent, '');
  }
});
