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

test('Markdown headings, quotes, lists and task states keep their structure', (t) => {
  const text = [
    '## 检查结果', '', '> 先看 *摘要*，再看 ~~旧版~~ **新版**。', '',
    '---', '', '3. 整理', '   - [x] 构建', '   - [ ] 复测', '4. 收尾',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  assert.equal(container.querySelector('h2').textContent, '检查结果');
  assert.equal(container.querySelector('blockquote p em').textContent, '摘要');
  assert.equal(container.querySelector('blockquote del').textContent, '旧版');
  assert.equal(container.querySelector('blockquote strong').textContent, '新版');
  assert.equal(container.querySelector('hr + ol').start, 3);
  assert.equal(container.querySelectorAll('ol > li').length, 2);
  const checks = [...container.querySelectorAll('ol ul li.md-task [role="img"]')];
  assert.deepEqual(checks.map((node) => node.getAttribute('aria-label')), ['已完成', '未完成']);
  assert.deepEqual(checks.map((node) => node.parentElement.textContent), ['构建', '复测']);
  assert.equal(container.querySelector('input, button'), null);
});

test('bold Chinese labels can touch punctuation and inline code without absorbing adjacent text', (t) => {
  const text = [
    '**状态：**正常，把**`app.js`**读一下，**测试（本地）**已经完成。',
    '**结果：**3 个通过，**版本：**v1.2。',
    '**保留 `**`：**原样，**[链接](https://example.org/a**b)**有效。',
    '***重点*** 与 **嵌套 *斜体* 文字**，\\*\\*原样\\*\\*。',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  assert.deepEqual([...container.querySelectorAll('strong')].map((node) => node.textContent),
    ['状态：', 'app.js', '测试（本地）', '结果：', '版本：', '保留 **：', '链接', '重点', '嵌套 斜体 文字']);
  assert.equal(container.querySelector('strong code').textContent, 'app.js');
  assert.equal(container.querySelector('strong a').href, 'https://example.org/a**b');
  assert.equal(container.querySelector('strong em').textContent, '斜体');
  assert.ok(container.textContent.endsWith('，**原样**。'));
});

test('bare URLs stop at Chinese punctuation while explicit destinations stay intact', (t) => {
  const text = '访问 https://example.org，查看 https://example.org/中文。然后打开[报告](https://example.org/一、二)（https://example.org/abc）。';
  const container = render(t, { role: 'assistant', text });
  const links = [...container.querySelectorAll('a')];
  assert.deepEqual(links.map((a) => decodeURI(a.href)),
    ['https://example.org/', 'https://example.org/中文', 'https://example.org/一、二', 'https://example.org/abc']);
  assert.equal(container.textContent, '访问 https://example.org，查看 https://example.org/中文。然后打开报告（https://example.org/abc）。');
});

test('tables keep headers, empty cells, alignment and inline styles in a keyboard-scrollable region', (t) => {
  const text = [
    '| 网络类型 | 重连前 | 恢复后 |',
    '| :--- | :---: | ---: |',
    '| `Wi-Fi` | | **48%** |',
    '| 4G \\| 5G | 76% | 81% |',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  const region = container.querySelector('.md-scroll[role="region"][aria-label="表格"]');
  assert.equal(region.tabIndex, 0);
  const headings = [...region.querySelectorAll('thead th[scope="col"]')];
  assert.deepEqual(headings.map((node) => node.dataset.align), ['left', 'center', 'right']);
  const [first, second] = region.querySelectorAll('tbody tr');
  assert.equal(first.cells[0].querySelector('code').textContent, 'Wi-Fi');
  assert.equal(first.cells[1].textContent, '');
  assert.equal(first.cells[2].querySelector('strong').textContent, '48%');
  assert.equal(second.cells[0].textContent, '4G | 5G');
  assert.equal(second.cells[2].dataset.align, 'right');
});

test('a table with extra columns keeps every original cell and does not affect the rest of the reply', (t) => {
  const table = '| 命令 | 结果 |\n| --- | --- |\n| `a | b` | 末尾不能丢失 |';
  const container = render(t, { role: 'assistant', text: `${table}\n\n**下方内容**` });
  assert.equal(container.querySelector('.md-scroll[aria-label="表格原文"]').textContent, table);
  assert.equal(container.querySelector('strong').textContent, '下方内容');
});

test('table sizing counts full-width spaces as content and ignores blank trailing rows', (t) => {
  const extra = '|功耗|状态|\n|-|-|\n　|一|二|';
  const container = render(t,
    { role: 'assistant', text: '　|功耗|状态\n-|-|-\n一|二|三' },
    { role: 'assistant', text: extra },
    { role: 'assistant', text: ['x|'.repeat(600), '-|'.repeat(600), '  '].join('\n') },
  );
  const [normal, overflow, header] = container.children;
  assert.deepEqual([...normal.querySelectorAll('td')].map((cell) => cell.textContent), ['一', '二', '三']);
  assert.equal(overflow.querySelector('pre').textContent, extra);
  assert.equal(header.querySelectorAll('th').length, 600);
  assert.equal(header.querySelector('td'), null);
});

test('pipes in long logs leave tables, task marks, strikethrough and bare links intact', (t) => {
  const log = ['x|'.repeat(21), ...Array(390).fill('INFO ok')].join('\n');
  const prose = ['a | b', '--- | ---', '1 | 2', '', '- [x] ~~旧版~~ https://example.org/'].join('\n');
  const container = render(t,
    { role: 'assistant', text: `${prose}\n\n\`\`\`text\n${log}\n\`\`\`` },
    { role: 'assistant', text: `${log}\n\n${prose}` },
  );
  for (const article of container.children) {
    assert.equal(article.querySelectorAll('table td').length, 2);
    assert.ok(article.querySelector('.md-check.done'));
    assert.equal(article.querySelector('del').textContent, '旧版');
    assert.equal(article.querySelector('a').href, 'https://example.org/');
    assert.ok(article.textContent.includes(log));
  }
});

test('only explicit web links are navigable and Markdown images never load', (t) => {
  const text = [
    '[**报告**](https://example.org/report?x=1&amp;y=2 "测试记录") 和 <http://example.org/>',
    '[相对](../report) [本地](/tmp/app.js) [文件](file:///tmp/app.js) [应用](vscode://file/path)',
    '[协议](//example.org/path) [账户](https://name:pass@example.org/) [脚本](javascript:void(0))',
    '[数据](data:text/html,test) ![图表](https://example.org/chart.png) ![](file:///tmp/pic.png)',
    'a &amp; b &lt;img&gt; `&lt;img&gt;`',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  const links = [...container.querySelectorAll('a')];
  assert.deepEqual(links.map((link) => link.href), ['https://example.org/report?x=1&y=2', 'http://example.org/']);
  assert.equal(links[0].title, '测试记录');
  assert.equal(links[0].querySelector('strong').textContent, '报告');
  for (const link of links) {
    assert.equal(link.target, '_blank');
    assert.ok(link.relList.contains('noopener') && link.relList.contains('noreferrer'));
  }
  assert.equal(container.querySelector('img, [src], [onload], script'), null);
  assert.match(container.textContent, /相对 \.\.\/report 本地 \/tmp\/app\.js 文件 应用\n协议 账户 脚本\n数据 \[图片：图表\] \[图片\]/);
  assert.ok(container.textContent.endsWith('a & b <img> &lt;img&gt;'));
});

test('local file references retain distinct paths and line numbers without repeating filenames', (t) => {
  const text = [
    '查看 [app.js](/project/public/app.js:23) 和 [`app.js`](/project/public/app.js:617)。',
    '[查看此处](./public/app.js#L1770) [src/lib.js](src/lib.js#L2-L4)',
    '[README.md](README.md) [配置](<../配置 文件.toml:5:8>) [](/project/test.js:45)',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  assert.equal(container.textContent, [
    '查看 /project/public/app.js:23 和 /project/public/app.js:617。',
    '查看此处 ./public/app.js#L1770 src/lib.js#L2-L4',
    'README.md 配置 ../配置 文件.toml:5:8 /project/test.js:45',
  ].join('\n'));
  assert.equal(container.querySelectorAll('code').length, 7);
  assert.equal(container.querySelector('code.md-file wbr').nextSibling.textContent, 'app.js:23');
  assert.equal(container.querySelector('a, [href], [src], button'), null);
});

test('equivalent local labels collapse while different line numbers and descriptive labels remain', (t) => {
  const text = [
    '[./src/main.js](/tmp/src/main.js:1) [main.js:5](/root/main.js#L5) [main.js:5](/root/main.js:5:7)',
    '[main.js:4](/root/main.js:5:7) [<https://example.org>](/tmp/a.js:2)',
    '[**<https://example.org>**](https://example.net/)',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  assert.equal(container.textContent, [
    '/tmp/src/main.js:1 /root/main.js#L5 /root/main.js:5:7',
    'main.js:4 /root/main.js:5:7 https://example.org /tmp/a.js:2',
    'https://example.org',
  ].join('\n'));
  assert.deepEqual([...container.querySelectorAll('a')].map((node) => node.href), ['https://example.net/']);
});

test('unsupported destinations stay hidden even with an empty or formatted label', (t) => {
  const text = [
    '[**仅标签**](//example.org/secret.js) [报告](https://user:secret@example.org/file.js)',
    '[](javascript:secret) [](data:text/plain,secret.js) [](vscode://file/secret.js) [](file:///secret.js)',
    '[脚本](javascript:123) [接口](/api/output?key=secret) [](https://user:secret@example.org/) [](< //example.org/secret.js>)',
  ].join('\n');
  const container = render(t, { role: 'assistant', text });
  assert.equal(container.querySelector('strong').textContent, '仅标签');
  assert.equal(container.querySelector('a, code, [href], [src], button'), null);
  assert.doesNotMatch(container.innerHTML, /secret|javascript:|data:|vscode:|file:|example\.org/);
});

test('common named entities decode once in prose while prompts and code remain literal', (t) => {
  const source = '&mdash; &hellip; &copy; &times; &nbsp; &amp;copy; &#8212; &#38;copy; &unknown; &constructor;';
  const container = render(t,
    { role: 'user', text: source },
    { role: 'assistant', text: `${source}\n\n\`${source}\`\n\n\`\`\`\n${source}\n\`\`\`\n\n&lt;img src=x&gt;` },
  );
  const [user, reply] = container.children;
  assert.equal(user.textContent, source);
  assert.equal(reply.querySelector('p').textContent, '— … © × \u00a0 &copy; — &copy; &unknown; &constructor;');
  assert.deepEqual([...reply.querySelectorAll('code')].map((node) => node.textContent), [source, source]);
  assert.equal(reply.lastChild.textContent, '<img src=x>');
  assert.equal(container.querySelector('img, [src]'), null);
});

test('native messages never interpret embedded HTML or fence metadata as markup', (t) => {
  const payload = '<img src=x onerror=alert(1)><a href="https://example.org">link</a>';
  const container = render(t,
    { role: 'user', text: payload },
    { role: 'assistant', text: `**${payload}**\n\`\`\`html" onclick="alert(1)\n${payload}\n\`\`\`` },
  );
  assert.equal(container.querySelector('img, a, script, [onclick], [onerror]'), null);
  assert.equal(container.querySelector('strong').textContent, payload);
  assert.equal(container.querySelector('pre code').textContent, payload);
  assert.equal(container.querySelector('.md-code-bar span').textContent, '代码');
});

test('code language labels and colors stay separate from the copied code', (t) => {
  const text = '```TypeScript title="demo.ts"\nconst n = 1; // **原样**\n```\n\n```diff\n+新增\n-移除\n```';
  const container = render(t, { role: 'assistant', text });
  const [ts, diff] = container.querySelectorAll('.md-code');
  assert.equal(ts.querySelector('.md-code-bar span').textContent, 'typescript');
  assert.equal(ts.querySelector('.tok-keyword').textContent, 'const');
  assert.equal(ts.querySelector('pre code').textContent, 'const n = 1; // **原样**');
  assert.equal(diff.querySelector('.tok-insert').textContent, '+新增');
  assert.equal(diff.querySelector('.tok-delete').textContent, '-移除');
});

test('a reply can exhaust highlighting without losing code, copy actions or surrounding Markdown', (t) => {
  const blocks = Array.from({ length: 9 }, (_, i) =>
    JSON.stringify(Array.from({ length: 64 }, (_, j) => ({ id: 64 * i + j, ok: true }))));
  const text = ['## 结果', ...blocks.map((source) => `\`\`\`json\n${source}\n\`\`\``), '**完成**'].join('\n\n');
  assert.ok(text.length < 16 * 1024);
  const container = render(t);
  const copies = [];
  renderConversation(container, { messages: [
    { role: 'assistant', text },
    { role: 'assistant', text: '```js\nconst answer = 42;\n```' },
  ] }, (code) => copies.push(code.textContent));
  const [first, next] = container.children;
  assert.equal(first.querySelector('h2').textContent, '结果');
  assert.equal(first.querySelector('strong').textContent, '完成');
  assert.equal(first.querySelectorAll('pre code').length, blocks.length);
  assert.ok(first.querySelector('pre code .tok-number'));
  assert.equal([...first.querySelectorAll('pre code')].at(-1).childElementCount, 0);
  assert.ok(first.querySelectorAll('pre code span').length <= 2048);
  for (const button of first.querySelectorAll('.md-code button')) button.click();
  assert.deepEqual(copies, blocks);
  assert.equal(next.querySelector('.tok-keyword').textContent, 'const');
});

test('fenced blocks preserve indentation, delimiters, empty lines and long code verbatim', (t) => {
  const code = ['\t**as written**', '', '```', '~~~', '─'.repeat(180), '````not a closing fence', ''];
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

test('only a code block at the clipped end of a reply loses one-tap copy', (t) => {
  const container = render(t);
  const nested = ['```js', 'x', '```', '', '- > ~~~~md', '  > ~~~', '  > ```'].join('\r\n');
  const copied = [];
  renderConversation(container, { messages: [
    { role: 'assistant', text: nested, truncated: true },
    { role: 'assistant', text: `${nested}\r\n  > ~~~~~ \t\r\n`, truncated: true },
    { role: 'assistant', text: '   ```sh\necho "ok"\n   ````\n\n正文…', truncated: true },
    { role: 'assistant', text: '> ```sh\n> echo "one"\n\n说明', truncated: true },
    { role: 'assistant', text: '    echo "par', truncated: true },
    { role: 'assistant', text: '```sh\necho "partial"' },
  ] }, (code) => copied.push(code.textContent));
  const articles = [...container.children];
  const buttons = (article) => [...article.querySelectorAll('.md-code button')];
  assert.deepEqual(articles.map((article) => buttons(article).length), [1, 2, 1, 1, 0, 1]);
  assert.deepEqual(articles.map((article) => article.textContent.includes('代码已截断')), [true, false, false, false, true, false]);
  assert.equal(articles[0].querySelector('blockquote pre').textContent, '~~~\n```');
  assert.equal(articles[4].querySelector('pre').textContent, 'echo "par');
  for (const button of articles.flatMap(buttons)) button.click();
  assert.deepEqual(copied, ['x', 'x', '~~~\n```', 'echo "ok"', 'echo "one"', 'echo "partial"']);
});

test('copied indented and fenced code omit one final separator and keep deliberate blank lines', (t) => {
  const container = render(t);
  const copied = [];
  const samples = ['    echo 1\n', '```sh\necho 1\n```', '~~~sh\necho 1\n\n~~~', '    echo 1\n\n    echo 2\r\n'];
  renderConversation(container, { messages: samples.map((text) => ({ role: 'assistant', text })) },
    (code) => copied.push(code.textContent));
  for (const button of container.querySelectorAll('.md-code button')) button.click();
  assert.deepEqual(copied, ['echo 1', 'echo 1', 'echo 1\n', 'echo 1\n\necho 2']);
});

test('structured rendering falls back per reply for deeply nested, dense or definition-only input', (t) => {
  const samples = ['> '.repeat(16) + '嵌套引用', '**粗体** '.repeat(800), '```js\n0\n```\n'.repeat(350), '[记录]: https://example.org/doc'];
  const container = render(t,
    ...samples.map((text) => ({ role: 'assistant', text })),
    { role: 'assistant', text: '## 下一条' },
  );
  for (const [index, text] of samples.entries()) {
    const article = container.children[index];
    assert.equal(article.textContent, text);
    assert.equal(article.querySelector('strong, blockquote, a'), null);
  }
  assert.equal(container.lastElementChild.querySelector('h2').textContent, '下一条');
});

test('very wide, sparse input cannot expand into thousands of padded cells', (t) => {
  const sparse = ['x|'.repeat(100), '---|'.repeat(100), ...Array(100).fill('a|b')].join('\n');
  const text = `## 结果\n\n${sparse}\n\n|a|b|\n|-|-|\n|1|2|\n\n- [x] **正常**`;
  const container = render(t, { role: 'assistant', text });
  assert.equal(container.querySelector('h2').textContent, '结果');
  assert.equal(container.querySelector('pre[aria-label="表格原文"]').textContent, sparse);
  assert.equal(container.querySelectorAll('table').length, 1);
  assert.equal(container.querySelectorAll('td').length, 2);
  assert.ok(container.querySelector('.md-check.done'));
  assert.equal(container.querySelector('strong').textContent, '正常');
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

test('progress uses Markdown and tool status stays literal, even if it looks like a link', (t) => {
  const tool = '[命令](https://example.org) <img src=x> **结果**';
  const messages = [
    { role: 'assistant', kind: 'progress', text: '正在 **检查** `app.js`。' },
    { role: 'assistant', kind: 'tool', status: 'failed', text: tool },
    { role: 'assistant', text: '已完成' },
  ];
  const container = render(t, ...messages);
  const [progress, status, final] = container.children;
  assert.equal(progress.getAttribute('aria-label'), 'Codex 进度');
  assert.equal(progress.querySelector('strong').textContent, '检查');
  assert.equal(progress.querySelector('code').textContent, 'app.js');
  assert.equal(status.getAttribute('aria-label'), '工具状态');
  assert.equal(status.textContent, tool);
  assert.equal(status.childElementCount, 0);
  assert.equal(final.getAttribute('aria-label'), 'Codex');
  assert.equal(final.textContent, '已完成');
});

test('updates keep still-visible code and selection attached as the window advances', (t) => {
  const code = { role: 'assistant', kind: 'progress', text: '```sh\necho hello\n```' };
  const running = { role: 'assistant', kind: 'tool', status: 'inProgress', text: '正在执行命令' };
  const container = render(t, { role: 'user', text: '检查' }, code, running, running);
  const pre = container.querySelector('pre');
  pre.scrollLeft = 80;
  const selection = container.ownerDocument.getSelection();
  selection.selectAllChildren(pre);
  const completed = { ...running, status: 'completed', text: '命令执行完成' };
  const snapshot = { messages: [{ ...code }, completed, running, { role: 'assistant', text: '完成' }] };
  renderConversation(container, snapshot);
  assert.equal(container.querySelector('pre'), pre);
  assert.equal(pre.scrollLeft, 80);
  assert.equal(selection.toString(), 'echo hello');
  assert.deepEqual([...container.children].slice(1).map((article) => article.textContent), ['命令执行完成', '正在执行命令', '完成']);
  assert.equal(container.querySelector('[data-role="user"]'), null);
});

test('a streaming reply only offers copy for complete code and restores it when the fence closes', (t) => {
  const copied = [];
  const copy = (code) => copied.push(code.textContent);
  const container = render(t);
  const text = '```sh\necho 1\n```\n\n```sh\necho 2';
  const show = (change) => renderConversation(container, { messages: [
    { role: 'assistant', streaming: true, text, ...change },
  ] }, copy);
  show();
  assert.equal(container.querySelector('article').getAttribute('aria-label'), 'Codex（生成中）');
  assert.equal(container.querySelector('.md-code-warning').textContent, '代码生成中');
  assert.equal(container.querySelectorAll('button').length, 1);
  container.querySelector('button').click();
  show({ truncated: true });
  assert.equal(container.querySelector('.md-code-warning').textContent, '代码已截断');
  show({ text: `${text}\n\`\`\`` });
  assert.equal(container.querySelectorAll('button').length, 2);
  container.querySelectorAll('button')[1].click();
  assert.deepEqual(copied, ['echo 1', 'echo 2']);
});
