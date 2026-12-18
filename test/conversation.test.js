import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { renderConversation } from '../public/conversation.js';

function render(t, ...messages) {
  const dom = new JSDOM('<div id="conversation-messages"></div>');
  t.after(() => dom.window.close());
  const container = dom.window.document.getElementById('conversation-messages');
  renderConversation(container, { messages, status: 'idle' });
  return container;
}

test('native replies keep chronological order, literal user input and accessible speaker labels', (t) => {
  const prompt = '请保留 **原文**\n和 `标记`。';
  const container = render(t,
    { role: 'user', text: prompt },
    { role: 'assistant', text: '已检查 **`app.js` 的布局**。\n正常。\n\n运行 `node --test`。' },
  );
  const [user, assistant] = container.children;
  assert.equal(user.getAttribute('aria-label'), '你');
  assert.equal(user.childElementCount, 0);
  assert.equal(user.textContent, prompt);
  assert.equal(assistant.getAttribute('aria-label'), 'Codex');
  assert.equal(assistant.querySelectorAll('p').length, 2);
  assert.equal(assistant.firstChild.textContent, '已检查 app.js 的布局。\n正常。');
  assert.equal(assistant.querySelector('strong code').textContent, 'app.js');
  assert.equal(assistant.lastChild.querySelector('code').textContent, 'node --test');
});

test('native messages never create markup, images or links from untrusted text', (t) => {
  const payload = '<img src=x onerror=alert(1)><a href="https://example.org">link</a>';
  const container = render(t,
    { role: 'user', text: payload },
    { role: 'assistant', text: `**${payload}**\n\`\`\`html" onclick="alert(1)\n${payload}\n\`\`\`` },
  );
  assert.equal(container.querySelector('img, a, script, [onclick], [onerror]'), null);
  assert.equal(container.querySelector('strong').textContent, payload);
  assert.equal(container.querySelector('pre code').textContent, payload);
});

test('fenced blocks preserve indentation, delimiters, empty lines and long code verbatim', (t) => {
  const code = ['\t**as written**', '', '```', '~~~', '─'.repeat(180), '````not a closing fence'];
  const text = ['说明', '````markdown', ...code, '`````', '中间', '~~~js', 'let x = `原文`;', '~~~', '结束'].join('\r\n');
  const container = render(t, { role: 'assistant', text });
  const [first, second] = container.querySelectorAll('pre');
  assert.equal(first.tabIndex, 0);
  assert.equal(first.textContent, code.join('\n'));
  assert.equal(first.querySelector('strong'), null);
  assert.equal(second.textContent, 'let x = `原文`;');
  assert.deepEqual([...container.querySelectorAll('p')].map((p) => p.textContent), ['说明', '中间', '结束']);
});

test('partially received fenced code stays readable and truncation is separate from code', (t) => {
  const container = render(t,
    { role: 'assistant', text: '```js\nconst n = 1;\n  next()', truncated: true },
    { role: 'assistant', text: '下一条 **独立消息**' },
  );
  assert.equal(container.querySelector('pre').textContent, 'const n = 1;\n  next()');
  assert.equal(container.querySelector('small').textContent, '消息已截断');
  assert.equal(container.querySelector('strong').textContent, '独立消息');
});

test('a new snapshot drops stale messages and ignores unexpected roles and empty text', (t) => {
  const container = render(t, { role: 'user', text: '旧对话' });
  renderConversation(container, { messages: [
    { role: 'system', text: 'internal' },
    { role: 'assistant', text: '\n  ' },
    { role: 'assistant', text: '`未完成 **' },
  ] });
  assert.equal(container.children.length, 1);
  assert.equal(container.textContent, '`未完成 **');
  renderConversation(container, { messages: [] });
  assert.equal(container.childNodes.length, 0);
});
