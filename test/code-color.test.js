import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { colorCode } from '../public/code-color.js';

function render(t, language, text) {
  const dom = new JSDOM('<pre><code></code></pre>');
  t.after(() => dom.window.close());
  const code = dom.window.document.querySelector('code');
  colorCode(code, text, language);
  assert.equal(code.textContent, text);
  return code;
}

test('JS and TS color function calls and keywords while preserving embedded markup as text', (t) => {
  const text = '\tconst html = "<a href=\\"https://example.test\\">链接</a>"; // return 0\n\n'
    + '/* if (ok)\n  return false */\r\nawait render(`你好，${html} 👋`, 3.14);\n';
  for (const language of ['js', 'typescript']) {
    const code = render(t, language, text);
    assert.deepEqual([...code.querySelectorAll('.tok-keyword')].map((el) => el.textContent), ['const', 'await']);
    assert.equal(code.querySelector('.tok-function').textContent, 'render');
    assert.equal(code.querySelector('.tok-number').textContent, '3.14');
    assert.equal(code.querySelectorAll('.tok-comment').length, 2);
    assert.equal(code.querySelectorAll('.tok-string').length, 2);
    assert.equal(code.querySelector(':not(span), [href], [style]'), null);
  }
});

test('Python, JSON and shell code use their own comment and literal rules', (t) => {
  const python = render(t, 'py', "def test():\n  return '# not a comment'  # True");
  assert.equal(python.querySelector('.tok-comment').textContent, '# True');
  assert.equal(python.querySelector('.tok-function').textContent, 'test');
  const json = render(t, 'json', '{"v": 2e-3, "ready": true, "content": "<script>alert(1)</script>"}');
  assert.equal(json.querySelector('.tok-keyword').textContent, 'true');
  assert.equal(json.querySelector('.tok-number').textContent, '2e-3');
  assert.equal(json.querySelector('script'), null);
  const shell = render(t, 'bash', '$ pnpm test\nprintf "%s" "$#"  # print count');
  assert.match(shell.querySelector('.tok-function').textContent, /pnpm/);
  assert.equal(shell.querySelector('.tok-comment').textContent, '# print count');
});

test('diff metadata is separate from changed lines, including empty lines and CRLF', (t) => {
  const code = render(t, 'diff', '--- a/app.js\r\n+++ b/app.js\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n+\r\n');
  assert.equal(code.querySelectorAll('.tok-comment').length, 3);
  assert.equal(code.querySelector('.tok-delete').textContent, '-old');
  assert.deepEqual([...code.querySelectorAll('.tok-insert')].map((el) => el.textContent), ['+new', '+']);
});

test('unrecognized fence names, oversized blocks and dense tokens stay plain', (t) => {
  for (const language of ['', 'text', 'constructor', '__proto__', 'js" onclick="alert(1)']) {
    assert.equal(render(t, language, '<img src=x> const v = 8;').childElementCount, 0);
  }
  assert.equal(render(t, 'js', 'const x = "' + 'z'.repeat(8192)).childElementCount, 0);
  assert.equal(render(t, 'json', '[1,'.repeat(300)).childElementCount, 0);
  assert.equal(render(t, 'js', 'const x = 5').querySelector('.tok-keyword').textContent, 'const');
});
