import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM, VirtualConsole } from 'jsdom';

const source = await readFile(new URL('../public/shell.js', import.meta.url), 'utf8');

function page(t, html = '') {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error.message));
  const { window } = new JSDOM(`<!doctype html><meta name="theme-color"><main id="app-shell">${html}</main>`, {
    url: 'http://localhost/', runScripts: 'outside-only', virtualConsole,
  });
  t.after(() => { window.close(); assert.deepEqual(errors, []); });
  // Execute the browser functions against a fresh document, without Node globals.
  window.eval(source.replace(/^export /gm, ''));
  return window;
}

function themePage(t, { dark = false, storage } = {}) {
  const window = page(t, `
    <button data-appearance="system">System</button>
    <button data-appearance="light">Light</button>
    <button data-appearance="dark">Dark</button>`);
  const { document } = window;
  if (storage) Object.defineProperty(window, 'localStorage', { value: storage });
  const media = new window.EventTarget();
  media.matches = dark;
  window.matchMedia = () => media;
  window.setupTheme();
  return {
    change(value) { media.matches = value; media.dispatchEvent(new window.Event('change')); },
    choose(value) { document.querySelector(`[data-appearance="${value}"]`).click(); },
    check(theme, choice) {
      assert.equal(document.documentElement.dataset.theme, theme);
      const pressed = [...document.querySelectorAll('[aria-pressed="true"]')];
      assert.deepEqual(pressed.map((button) => button.dataset.appearance), [choice]);
      return document.querySelector('meta[name="theme-color"]').content;
    },
  };
}

test('system appearance follows live changes, explicit choices persist across page loads', (t) => {
  const storage = page(t).localStorage;
  const first = themePage(t, { storage });
  const lightColor = first.check('light', 'system');
  first.change(true);
  assert.notEqual(first.check('dark', 'system'), lightColor);
  first.choose('light');
  first.check('light', 'light');
  const reopened = themePage(t, { storage, dark: true });
  reopened.check('light', 'light');
  reopened.choose('dark');
  reopened.change(false);
  reopened.check('dark', 'dark');
  reopened.choose('system');
  reopened.check('light', 'system');
});

test('unavailable storage leaves appearance controls usable for the current page', (t) => {
  const denied = () => { throw new Error('storage disabled'); };
  const theme = themePage(t, { storage: { getItem: denied, setItem: denied }, dark: true });
  theme.check('dark', 'system');
  theme.choose('light');
  theme.check('light', 'light');
});

test('an unknown saved appearance falls back to system colors', (t) => {
  const storage = { getItem: () => 'unexpected' };
  themePage(t, { storage, dark: true }).check('dark', 'system');
});

function panelsPage(t) {
  const window = page(t, `
    <button data-panel="drawer">Menu</button><button data-panel="drawer">Title</button>
    <textarea></textarea>
    <dialog id="drawer"><input type="search"><button data-close>Close</button></dialog>
    <dialog id="options"><button data-close>Close</button></dialog>`);
  const { document } = window;
  // jsdom reflects dialog.open but does not implement showModal or close.
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => {
      dialog.open = false;
      window.queueMicrotask(() => dialog.dispatchEvent(new window.Event('close')));
    };
  }
  const closed = [];
  const panels = window.setupPanels({ onOpen() {}, onClose(id) { closed.push(id); } });
  const drawer = document.getElementById('drawer');
  window.setupDrawerSwipe(drawer, panels.open);
  const swipe = (target, start, end, dy = 0) => {
    target.dispatchEvent(new window.TouchEvent('touchstart', { bubbles: true, touches: [{ clientX: start, clientY: 50 }] }));
    target.dispatchEvent(new window.TouchEvent('touchend', { bubbles: true, changedTouches: [{ clientX: end, clientY: 50 + dy }] }));
  };
  return { document, drawer, panels, closed, swipe };
}

test('an edge swipe opens the drawer and a reverse swipe closes it without intercepting edits or scrolling', (t) => {
  const { document, drawer, panels, swipe } = panelsPage(t);
  swipe(document.body, 140, 300);
  swipe(document.body, 12, 24);
  swipe(document.body, 12, 105, 180);
  swipe(document.querySelector('textarea'), 12, 180);
  assert.equal(drawer.open, false);
  swipe(document.body, 12, 180);
  assert.equal(drawer.open, true);
  swipe(drawer.querySelector('input'), 200, 20);
  assert.equal(drawer.open, true);
  swipe(drawer, 200, 20);
  assert.equal(drawer.open, false);
  panels.open('options');
  const options = document.getElementById('options');
  swipe(options, 12, 180);
  assert.equal(options.open, true);
  assert.equal(drawer.open, false);
});

for (const [kind, markup, child] of [
  ['code', '<pre><code><span>const answer = 42;</span></code></pre>', 'span'],
  ['table', '<div class="md-scroll"><table><tr><td>结果</td></tr></table></div>', 'td'],
]) {
  test(`edge swipes on ${kind} only yield to content that overflows horizontally`, (t) => {
    const { document, drawer, swipe } = panelsPage(t);
    const messages = document.createElement('div');
    messages.id = 'conversation-messages';
    messages.innerHTML = markup;
    document.body.append(messages);
    const region = messages.firstElementChild;
    // Simulate the same block before and after the viewport grows to fit it.
    let width = 300;
    Object.defineProperties(region, {
      clientWidth: { get: () => width },
      scrollWidth: { value: 500 },
    });
    for (const target of [region, region.querySelector(child)]) {
      width = 300;
      swipe(target, 12, 180);
      assert.equal(drawer.open, false, 'wide content retains horizontal gestures');
      width = 500;
      swipe(target, 12, 180);
      assert.equal(drawer.open, true, 'content that fits allows the drawer to open');
      swipe(drawer, 200, 20);
      assert.equal(drawer.open, false);
    }
  });
}

test('a cancelled gesture or multiple fingers cannot leave a swipe pending', (t) => {
  const { document, drawer } = panelsPage(t);
  const touch = (name, options = {}) => document.body.dispatchEvent(
    new document.defaultView.TouchEvent(name, { bubbles: true, ...options }),
  );
  const edge = { clientX: 10, clientY: 50 };
  const middle = { clientX: 160, clientY: 50 };
  touch('touchstart', { touches: [edge] });
  touch('touchcancel');
  touch('touchend', { changedTouches: [middle] });
  assert.equal(drawer.open, false);
  touch('touchstart', { touches: [edge] });
  touch('touchstart', { touches: [edge, middle] });
  touch('touchend', { changedTouches: [middle, edge] });
  assert.equal(drawer.open, false);
});

test('panel triggers stay in sync when switching panels or reopening before a delayed close event', async (t) => {
  const { document, drawer, panels, closed } = panelsPage(t);
  const triggers = [...document.querySelectorAll('[data-panel="drawer"]')];
  const expanded = () => triggers.map((trigger) => trigger.getAttribute('aria-expanded'));
  const shell = document.getElementById('app-shell');
  shell.hidden = true;
  triggers[0].click();
  assert.equal(drawer.open, false);
  shell.hidden = false;
  triggers[1].click();
  assert.deepEqual(expanded(), ['true', 'true']);
  drawer.querySelector('[data-close]').click();
  triggers[0].click();
  await Promise.resolve();
  assert.deepEqual(closed, []);
  assert.deepEqual(expanded(), ['true', 'true']);
  panels.open('options');
  await Promise.resolve();
  assert.deepEqual(closed, ['drawer']);
  assert.deepEqual(expanded(), ['false', 'false']);
  assert.equal(document.querySelectorAll('dialog[open]').length, 1);
});

test('keyboard, zoom and page restoration update the visible height without constraining zoom', (t) => {
  const window = page(t);
  const viewport = new window.EventTarget();
  window.visualViewport = Object.assign(viewport, { height: 844, scale: 1 });
  const root = window.document.documentElement;
  const height = () => root.style.getPropertyValue('--visible-height');
  const offset = () => root.style.getPropertyValue('--viewport-top');
  window.setupViewport();
  assert.equal(height(), '844px');
  assert.equal(root.hasAttribute('data-compact'), false);
  viewport.height = 352;
  viewport.dispatchEvent(new window.Event('resize'));
  assert.equal(height(), '352px');
  assert.equal(root.hasAttribute('data-compact'), true);
  viewport.offsetTop = 180;
  viewport.dispatchEvent(new window.Event('scroll'));
  assert.equal(offset(), '180px');
  viewport.scale = 2;
  viewport.dispatchEvent(new window.Event('resize'));
  assert.equal(height(), '');
  assert.equal(offset(), '');
  assert.equal(root.hasAttribute('data-compact'), false);
  Object.assign(viewport, { height: 812, scale: 1, offsetTop: 0 });
  window.dispatchEvent(new window.Event('pageshow'));
  assert.equal(height(), '812px');
  assert.equal(offset(), '0px');
});
