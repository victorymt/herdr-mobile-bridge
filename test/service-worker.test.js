import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const SERVICE_WORKER_SOURCE = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

function loadServiceWorker() {
  const listeners = new Map();
  const shown = [];
  const waits = [];
  const network = [];
  const entries = new Map();
  let cacheName;
  let skipWaitingCalls = 0;
  const cache = {
    async addAll(paths) {
      for (const path of paths) {
        const url = new URL(path, self.location.origin);
        const file = url.pathname === '/' ? '/index.html' : url.pathname;
        assert.equal(url.origin, self.location.origin);
        assert.ok(statSync(new URL(`../public${file}`, import.meta.url)).isFile(), path);
        entries.set(url.href, path);
      }
    },
    async put(request, response) { entries.set(request.url, response); },
  };
  const clients = {
    claim: async () => {},
    matchAll: async () => [],
    openWindow: async (url) => ({ url }),
  };
  const self = {
    location: { origin: 'https://bridge.example.test' },
    addEventListener(name, listener) { listeners.set(name, listener); },
    skipWaiting: async () => { skipWaitingCalls += 1; },
    clients,
    registration: {
      showNotification: async (title, options) => { shown.push({ title, options }); },
    },
  };
  const context = {
    self,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    caches: {
      async open(name) { cacheName = name; return cache; },
      keys: async () => [],
      async match(request) { return entries.get(new URL(request.url ?? request, self.location.origin).href); },
      delete: async () => true,
    },
    async fetch(request) { network.push(request.url); throw new Error('offline'); },
  };
  vm.runInNewContext(SERVICE_WORKER_SOURCE, context, { filename: 'sw.js' });
  async function install() {
    const pending = [];
    listeners.get('install')({ waitUntil(promise) { pending.push(promise); } });
    await Promise.all(pending);
    return cacheName;
  }
  function request(path, method = 'GET') {
    let response;
    listeners.get('fetch')({
      request: { method, url: new URL(path, self.location.origin).href },
      respondWith(promise) { response = promise; },
    });
    return response;
  }
  return { listeners, shown, waits, self, install, request, network, get skipWaitingCalls() { return skipWaitingCalls; } };
}

test('service worker keeps updates waiting until explicit user approval', async () => {
  const worker = loadServiceWorker();
  await worker.install();
  assert.equal(worker.skipWaitingCalls, 0);

  worker.listeners.get('message')({ data: { type: 'SKIP_WAITING' } });
  assert.equal(worker.skipWaitingCalls, 1);
});

test('service worker push keeps only safe metadata in persisted notification data', async () => {
  const worker = loadServiceWorker();
  const push = worker.listeners.get('push');
  const event = {
    data: {
      json: () => ({
        title: 'Herdr · 需要介入',
        body: 'codex · p1 · blocked',
        url: '/?view=attention&pane=p1&status=blocked',
        view: 'attention',
        event: 'pane_agent_status_changed',
        status: 'blocked',
        pane_id: 'p1',
        workspace_id: 'w1',
        agent: 'codex',
        output: 'terminal secret must not persist',
        read: { text: 'terminal secret must not persist' },
      }),
    },
    waitUntil(promise) { worker.waits.push(promise); },
  };
  push(event);
  await Promise.all(worker.waits);

  assert.equal(worker.shown.length, 1);
  const notification = worker.shown[0];
  assert.equal(notification.options.data.url, '/?view=attention&pane=p1&status=blocked');
  assert.equal(notification.options.data.pane_id, 'p1');
  assert.equal(notification.options.data.agent, 'codex');
  assert.equal(notification.options.tag, 'herdr-p1');
  assert.equal(Object.hasOwn(notification.options.data, 'output'), false);
  assert.equal(Object.hasOwn(notification.options.data, 'read'), false);
  assert.doesNotMatch(JSON.stringify(notification.options.data), /terminal secret/);
});

test('service worker notification clicks preserve same-origin attention links and reject external targets', async () => {
  const worker = loadServiceWorker();
  const navigated = [];
  let focused = 0;
  worker.self.clients.matchAll = async () => [{
    async navigate(url) { navigated.push(url); },
    async focus() { focused += 1; },
  }];
  const click = worker.listeners.get('notificationclick');
  const waits = [];
  click({
    notification: {
      data: { url: '/?view=attention&pane=p1&event=pane_agent_detected' },
      close() {},
    },
    waitUntil(promise) { waits.push(promise); },
  });
  await Promise.all(waits);
  assert.deepEqual(navigated, ['/?view=attention&pane=p1&event=pane_agent_detected']);
  assert.equal(focused, 1);

  const rejectedWaits = [];
  click({
    notification: {
      data: { url: 'https://attacker.example.test/steal' },
      close() {},
    },
    waitUntil(promise) { rejectedWaits.push(promise); },
  });
  await Promise.all(rejectedWaits);
  assert.equal(navigated.at(-1), '/');
});

test('the installed shell serves the versioned page and all its modules offline', async (t) => {
  const worker = loadServiceWorker();
  const cacheName = await worker.install();
  assert.match(cacheName, /^herdr-mobile-v\d+$/);
  const version = cacheName.split('-v').at(-1);
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html);
  t.after(() => window.close());
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const conversation = readFileSync(new URL('../public/conversation.js', import.meta.url), 'utf8');
  const ui = JSON.parse(readFileSync(new URL('../public/ui.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  const script = window.document.querySelector('script[type="module"]').getAttribute('src');
  const styles = [...window.document.querySelectorAll('link[rel="stylesheet"]')].map((node) => node.getAttribute('href'));
  const manifestPath = window.document.querySelector('link[rel="manifest"]').getAttribute('href');
  assert.equal(ui.shell, Number(version));
  assert.equal(script, `/app.js?v=${version}`);
  assert.deepEqual(styles, [`/styles.css?v=${version}`, `/conversation.css?v=${version}`]);
  const imports = [...`${app}\n${conversation}`.matchAll(/^import .*? from ['"]\.\/([^'"]+)['"]/gm)].map((match) => `/${match[1]}`);
  assert.ok(imports.includes(`/shell.js?v=${version}`));
  assert.ok(imports.includes(`/ui-updates.js?v=${version}`));
  assert.ok(imports.includes(`/ansi.js?v=${version}`));
  assert.ok(imports.includes(`/conversation.js?v=${version}`));
  assert.ok(imports.includes(`/marked.js?v=${version}`));
  assert.ok(imports.includes(`/code-color.js?v=${version}`));
  assert.ok(imports.some((path) => path.split('?')[0] === '/deep-link.js'));
  const assets = [manifest.start_url, '/index.html', script, ...styles, manifestPath, ...imports, ...manifest.icons.map((icon) => icon.src)];
  for (const path of assets) {
    assert.equal(await worker.request(path), path, `missing offline asset ${path}`);
  }
  assert.deepEqual(worker.network, []);
});

test('UI settings and hot styles bypass both the shell cache and the offline HTML fallback', async () => {
  const worker = loadServiceWorker();
  const version = (await worker.install()).split('-v').at(-1);
  for (const path of ['/ui.json', '/ui.json?check=1', `/styles.css?v=${version}&hot=1`, `/conversation.css?hot=2&v=${version}`]) {
    assert.equal(worker.request(path), undefined, path);
  }
  assert.deepEqual(worker.network, []);
  assert.equal(await worker.request('/?hot=1'), '/index.html');
});

test('offline notification navigation gets the shell while session and control requests bypass the worker', async () => {
  const worker = loadServiceWorker();
  await worker.install();
  assert.equal(await worker.request('/?view=attention&pane=p1&status=blocked'), '/index.html');
  for (const path of ['/api/state', '/api/stream', '/api/panes/p1/output?format=ansi', '/api/panes/p1/output?view=auto', 'https://other.example.test/']) {
    assert.equal(worker.request(path), undefined, path);
  }
  assert.equal(worker.request('/api/control/input', 'POST'), undefined);
  assert.equal(worker.request('/', 'POST'), undefined);
});
