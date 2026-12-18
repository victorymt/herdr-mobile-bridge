import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { colorCode } from '../public/code-color.js';

function render(t, language, text, maxTokens) {
  const dom = new JSDOM('<pre><code></code></pre>');
  t.after(() => dom.window.close());
  const code = dom.window.document.querySelector('code');
  colorCode(code, text, language, maxTokens);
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

test('shell command separators and comment boundaries retain their original text and color', (t) => {
  const text = '# 首行\r\n  $ curl https://host/#anchor|sort && grep "$#" ;cat|echo ok\t# 注释\n'
    + 'a;b|c&d\nprintf "%s" foo#bar # 最后';
  const code = render(t, 'sh', text);
  const tokens = (kind) => [...code.querySelectorAll(`.tok-${kind}`)].map((el) => el.textContent);
  assert.deepEqual(tokens('comment'), ['# 首行', '# 注释', '# 最后']);
  assert.deepEqual(tokens('function'), ['  $ curl', 'sort', ' grep', 'cat', 'a', 'b', 'c', 'd']);
  assert.deepEqual(tokens('keyword'), ['echo', 'printf']);
  assert.deepEqual(tokens('string'), ['"$#"', '"%s"']);
});

test('a caller can reduce the span budget but cannot exceed the per-block maximum', (t) => {
  const text = 'const count = 42';
  assert.equal(render(t, 'js', text, 2).childElementCount, 2);
  assert.equal(render(t, 'json', '1 '.repeat(256), 300).childElementCount, 256);
  for (const [source, limit] of [[text, 0], [text, 1], ['1 '.repeat(257), 300]]) {
    const code = { ownerDocument: { createElement: () => assert.fail('unexpected span allocation') } };
    colorCode(code, source, 'js', limit);
    assert.equal(code.textContent, source);
  }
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
