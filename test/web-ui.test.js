import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const [html, css] = await Promise.all(['index.html', 'styles.css'].map((name) =>
  readFile(new URL(`../public/${name}`, import.meta.url), 'utf8')));

function page(t) {
  const { window } = new JSDOM(html);
  t.after(() => window.close());
  const { document } = window;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  return { window, document, $: (id) => document.getElementById(id), sheet: style.sheet };
}

test('the initial document exposes pairing and keeps credentials out of native form submission', (t) => {
  const { window, $ } = page(t);
  assert.equal($('login-screen').hidden, false);
  assert.equal($('login-method').value, 'pair');
  assert.equal($('pairing-code').autocomplete, 'one-time-code');
  assert.equal($('pairing-code').maxLength, 8);
  assert.equal($('token').type, 'password');
  assert.equal($('token-fields').hidden, true);
  assert.equal($('connection-guide').open, false);
  assert.equal($('app-shell').hidden, true);
  assert.equal($('diagnostics-details').hidden, true);
  assert.equal($('diagnostics-details').open, false);
  assert.match($('diagnostics-details').textContent, /仅 owner 令牌登录可见/);
  // An interrupted offline update can leave the form without its JS handler.
  $('token').value = 'private-token';
  $('pairing-code').value = '12345678';
  const login = $('login-form');
  assert.equal(login.method, 'post');
  const fields = [...new window.FormData(login).values()];
  assert.ok(!fields.includes($('token').value));
  assert.ok(!fields.includes($('pairing-code').value));
});

test('login, discovery, drawer, and conversation controls keep touch-sized targets', (t) => {
  const { window, document, $ } = page(t);
  // Discovery rows are created at runtime. Exercise their CSS in the actual container.
  $('discovery-urls').innerHTML = '<div class="discovery-url"><a class="discovery-link" href="/">本机</a><button class="secondary-button">复制</button></div>';
  for (const control of document.querySelectorAll('button, select, input, textarea, summary, .discovery-link')) {
    const style = window.getComputedStyle(control);
    const label = control.id || control.getAttribute('aria-label') || control.textContent;
    assert.ok(Number.parseFloat(style.minHeight) >= 44, `touch height for ${label}`);
    if (control.matches('.icon-button')) assert.ok(Number.parseFloat(style.width) >= 44, `touch width for ${label}`);
  }
});

test('the task drawer and secondary actions use labelled dialogs with reachable close buttons', (t) => {
  const { document, $ } = page(t);
  assert.equal($('task-toggle').dataset.panel, 'task-drawer');
  assert.equal($('pane-context').dataset.panel, 'task-drawer');
  assert.equal($('task-search').type, 'search');
  assert.equal($('task-search').closest('dialog'), $('task-drawer'));
  assert.equal($('notification-toggle').closest('dialog'), $('options-panel'));
  assert.equal($('focus-toggle').closest('dialog'), $('options-panel'));
  const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
  assert.equal(new Set(ids).size, ids.length, 'control targets need unique IDs');
  for (const name of ['aria-controls', 'aria-describedby', 'aria-labelledby']) {
    for (const element of document.querySelectorAll(`[${name}]`)) {
      for (const id of element.getAttribute(name).split(/\s+/)) assert.ok($(id), `missing ${name} target ${id}`);
    }
  }
  for (const trigger of document.querySelectorAll('[data-panel]')) {
    const panel = $(trigger.dataset.panel);
    assert.ok(panel?.matches('dialog:not([open])'), `missing or open dialog for ${trigger.id}`);
    assert.ok($(panel.getAttribute('aria-labelledby'))?.textContent.trim(), `missing title for ${panel.id}`);
    assert.ok(panel.querySelector('button[data-close][type="button"]'), `missing close action for ${panel.id}`);
  }
  for (const button of document.querySelectorAll('button')) {
    assert.ok(button.textContent.trim() || button.getAttribute('aria-label'), `unnamed button ${button.outerHTML}`);
  }
  for (const input of document.querySelectorAll('input, textarea, select')) {
    assert.ok(input.labels.length || input.getAttribute('aria-label'), `unnamed field ${input.id}`);
  }
});

test('one scrollable output leaves the header, latest action and composer in reach', (t) => {
  const { window, document, $, sheet } = page(t);
  const output = $('output-scroll');
  assert.equal(document.querySelectorAll('.output-console').length, 1);
  assert.ok(output.contains($('output-console')));
  assert.equal(output.tabIndex, 0);
  assert.equal(window.getComputedStyle($('output-console')).whiteSpace, 'pre-wrap');
  assert.equal(window.getComputedStyle($('output-console')).overflowWrap, 'anywhere');
  for (const id of ['task-toggle', 'output-jump-latest', 'input-form']) {
    assert.ok($(id) && !output.contains($(id)), `${id} must stay outside the scroll region`);
  }
  for (const area of [output, $('task-list')]) {
    assert.equal(window.getComputedStyle(area).overflowY, 'auto');
    // jsdom exposes touch-action on stylesheet rules only. Gestures are negotiated
    // at the scroll container, so setting the property on its parent is insufficient.
    const rule = [...sheet.cssRules].find((entry) => entry.style?.getPropertyValue('touch-action') && area.matches(entry.selectorText));
    assert.equal(rule?.style.getPropertyValue('touch-action'), 'pan-y pinch-zoom', area.id);
  }
});

test('only a reply submits the composer and bare terminal keys are separate actions', (t) => {
  const { document, $ } = page(t);
  const reply = $('input-form');
  assert.equal($('input-text').form, reply);
  assert.equal($('input-text').dataset.maxBytes, '8192');
  assert.equal($('prompt-text').dataset.maxBytes, '32768');
  assert.equal($('prompt-text').form, $('prompt-form'));
  assert.deepEqual([...reply.elements].filter((element) => element.type === 'submit'), [$('reply-button')]);
  assert.equal($('reply-button').disabled, true);
  const keypad = $($('input-tools-toggle').getAttribute('aria-controls'));
  assert.equal(keypad.hidden, true);
  assert.ok(keypad.contains($('input-text-button')));
  assert.ok(keypad.querySelector('[data-input-key="enter"]'));
  for (const button of document.querySelectorAll('[data-input-key]')) {
    assert.equal(button.type, 'button');
    assert.ok(keypad.contains(button));
  }
});
